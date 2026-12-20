// Claude Code worker: runs the local `claude` CLI in print mode on the user's own Claude login (Pro / Max / Team, or an
// ANTHROPIC_API_KEY the CLI picks up). It emits the same events and returns the same result shape as codex.mjs
// runCodex(), so the broker, inspector and dashboard treat it like any other worker. Zero dependencies.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IS_WIN, IS_MAC, which, killTree, treeOpts } from './platform.mjs';

/** Model names the CLI accepts. The short aliases always mean the newest model of that family. */
export const CLAUDE_MODELS = [
  { id: 'opus', note: 'newest Opus: deep work, reviews, plans' },
  { id: 'sonnet', note: 'newest Sonnet: everyday coding' },
  { id: 'haiku', note: 'newest Haiku: fast and cheap' },
  { id: 'claude-fable-5-2', note: 'Fable 5.2, when your plan has it' },
  { id: 'claude-opus-5-5', note: 'Opus 5.5, pinned' },
  { id: 'claude-sonnet-5-5', note: 'Sonnet 5.5, pinned' },
  { id: 'claude-haiku-5-5', note: 'Haiku 5.5, pinned' },
];

export function findClaude() {
  if (process.env.WINGMAN_CLAUDE && fs.existsSync(process.env.WINGMAN_CLAUDE)) return process.env.WINGMAN_CLAUDE;
  const h = os.homedir();
  const cands = [which('claude'), path.join(h, '.local', 'bin', IS_WIN ? 'claude.exe' : 'claude'), path.join(h, '.claude', 'local', IS_WIN ? 'claude.exe' : 'claude')];
  if (IS_WIN && process.env.APPDATA) cands.push(path.join(process.env.APPDATA, 'npm', 'claude.cmd'));
  if (IS_MAC) cands.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude');
  if (!IS_WIN) cands.push(path.join(h, '.npm-global', 'bin', 'claude'), '/usr/local/bin/claude');
  const p = cands.find((c) => c && fs.existsSync(c));
  if (!p) throw new Error('Claude Code CLI not found. Install it from claude.com/claude-code, run `claude` once to sign in, or set WINGMAN_CLAUDE.');
  return p;
}
/** npm installs on Windows give a .cmd shim, which spawn() can't run without a shell: run its cli.js with this Node. */
function launch(exe, args) {
  if (/\.(mjs|cjs|js)$/i.test(exe)) return [process.execPath, [exe, ...args]];
  if (IS_WIN && /\.(cmd|bat)$/i.test(exe)) {
    const js = path.join(path.dirname(exe), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    if (fs.existsSync(js)) return [process.execPath, [js, ...args]];
  }
  return [exe, args];
}
export function hasClaude() { try { findClaude(); return true; } catch { return false; } }

// Sign-in state, from `claude auth status` (JSON). Checked in the background so callers never wait on it.
let auth = { checked: 0, loggedIn: null, method: null, busy: null };
/** Re-reads the sign-in state. Returns a promise that settles when the check is done (never rejects). */
export function refreshClaudeAuth() {
  if (auth.busy) return auth.busy;
  if (!hasClaude()) return Promise.resolve();
  const [file, a] = launch(findClaude(), ['auth', 'status']);
  auth.busy = new Promise((resolve) => {
    execFile(file, a, { windowsHide: true, timeout: 20e3, env: workerEnv() }, (err, out) => {
      auth.busy = null; auth.checked = Date.now();
      try { const j = JSON.parse(String(out).slice(String(out).indexOf('{'))); auth.loggedIn = !!j.loggedIn; auth.method = j.authMethod || null; }
      catch { if (err) auth.loggedIn = null; }
      resolve();
    });
  });
  return auth.busy;
}
/** ms since the last finished sign-in check (Infinity if never). */
export const claudeAuthAge = () => (auth.checked ? Date.now() - auth.checked : Infinity);
/** { installed, loggedIn: true|false|null (unknown yet), method } */
export function claudeState() {
  const installed = hasClaude();
  if (installed && Date.now() - auth.checked > 5 * 60e3) refreshClaudeAuth();
  return { installed, loggedIn: installed ? auth.loggedIn : false, method: auth.method };
}
/** Why a claude: ref can't run now, or null when it can. */
export function claudeNotReady() {
  const s = claudeState();
  if (!s.installed) return 'Claude Code CLI not found';
  if (s.loggedIn === false) return 'Claude Code is not signed in (run: claude auth login)';
  return null;
}

// Worker runs must not inherit the parent Claude Code session's markers (a broker started from inside a Claude chat).
function workerEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || /^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION|IDE)/.test(k)) delete env[k];
  env.WINGMAN_WORKER = '1';
  return env;
}

// Knowledge tools (web search and fetch, skills, to-do lists) in every job, like a normal Claude Code chat.
const READ_TOOLS = ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch', 'Skill', 'TodoWrite'];
const WRITE_TOOLS = [...READ_TOOLS, 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash'];
const short = (v, n = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
function toolLine(name, i = {}) {
  if (name === 'Bash') return short(i.command, 300);
  if (/^(Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return `${name} ${short(i.file_path || i.notebook_path)}`;
  if (name === 'Grep' || name === 'Glob') return `${name} ${short(i.pattern)}${i.path ? ' in ' + short(i.path, 80) : ''}`;
  return `${name} ${short(JSON.stringify(i), 160)}`;
}

/** Same contract as runCodex(): opts { prompt, model, sandbox, cwd, addDirs, schemaFile, resumeThread, outFile, timeoutMs, onStart, onEvent, persist } */
export function runClaude(opts) {
  const started = Date.now();
  const write = opts.sandbox === 'workspace-write';
  const res = { exitCode: null, threadId: opts.resumeThread || null, final: '', usage: null, items: [], errors: [], stderr: '', timedOut: false, cancelled: false, ms: 0, pid: null, bridge: 'claude' };
  let exe; try { exe = findClaude(); } catch (e) { res.errors.push(e.message); res.exitCode = -1; return Promise.resolve(res); }
  const tools = write ? WRITE_TOOLS : READ_TOOLS;
  // Your own Claude setup loads as usual (CLAUDE.md, skills, plugins, settings). --strict-mcp-config with no config:
  // your MCP connectors (mail, accounts, publishing…) stay out, because workers never act outside the job folder.
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--model', opts.model || 'sonnet',
    '--strict-mcp-config', '--setting-sources', 'user,project,local', '--tools', tools.join(','),
    '--permission-mode', write ? 'acceptEdits' : 'default'];
  // headless runs cannot answer a permission prompt: pre-allow the knowledge tools (and Bash in write jobs)
  args.push('--allowedTools', ['WebSearch', 'WebFetch', 'Skill', 'TodoWrite', ...(write ? ['Bash'] : [])].join(','));
  for (const d of opts.addDirs || []) args.push('--add-dir', d);
  if (opts.schemaFile) try { args.push('--json-schema', fs.readFileSync(opts.schemaFile, 'utf8')); } catch { /* no schema */ }
  if (opts.resumeThread) args.push('--resume', opts.resumeThread);
  if (opts.persist === false) args.push('--no-session-persistence');

  const [file, argv] = launch(exe, args);
  const child = spawn(file, argv, { cwd: opts.cwd, env: workerEnv(), ...treeOpts(), stdio: ['pipe', 'pipe', 'pipe'] });
  res.pid = child.pid;
  const emit = (evt) => { if (opts.onEvent) try { opts.onEvent(evt); } catch { /* ignore */ } };
  opts.onStart?.({ pid: child.pid, bridge: 'claude', cancel: () => { res.cancelled = true; killTree(child.pid); } });
  child.stdin.on('error', () => {});
  child.stdin.end(opts.prompt);

  const pending = new Map();   // tool_use id -> started item
  const digest = (j) => {
    if (j.type === 'system' && j.subtype === 'init') { res.threadId = j.session_id || res.threadId; emit({ type: 'thread.started', thread_id: res.threadId }); return; }
    if (j.type === 'assistant') {
      for (const c of j.message?.content || []) {
        if (c.type === 'text' && c.text?.trim()) emit({ type: 'item.completed', item: { type: 'reasoning', text: short(c.text, 400) } });
        if (c.type === 'thinking' && c.thinking) emit({ type: 'item.completed', item: { type: 'reasoning', text: short(c.thinking, 400) } });
        if (c.type === 'tool_use') {
          const item = /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(c.name)
            ? { type: 'file_change', changes: [{ kind: c.name === 'Write' ? 'add' : 'update', path: c.input?.file_path || c.input?.notebook_path || '?' }], status: 'completed' }
            : c.name === 'TodoWrite' ? { type: 'todo_list', items: (c.input?.todos || []).map((t) => ({ text: t.content, completed: t.status === 'completed' })) }
              : { type: 'command_execution', command: toolLine(c.name, c.input) };
          pending.set(c.id, item);
          if (item.type === 'command_execution') emit({ type: 'item.started', item });
        }
      }
      return;
    }
    if (j.type === 'user') {
      for (const c of j.message?.content || []) {
        if (c.type !== 'tool_result') continue;
        const item = pending.get(c.tool_use_id); if (!item) continue;
        pending.delete(c.tool_use_id);
        if (item.type === 'command_execution') item.exit_code = c.is_error ? 1 : 0;
        res.items.push(item); emit({ type: 'item.completed', item });
      }
      return;
    }
    if (j.type === 'result') {
      const u = j.usage || {};
      const cached = u.cache_read_input_tokens || 0;
      res.usage = { input_tokens: (u.input_tokens || 0) + cached + (u.cache_creation_input_tokens || 0), cached_input_tokens: cached, output_tokens: u.output_tokens || 0, cost: typeof j.total_cost_usd === 'number' ? j.total_cost_usd : undefined };
      res.threadId = j.session_id || res.threadId;
      const text = typeof j.structured_output === 'object' && j.structured_output ? JSON.stringify(j.structured_output) : String(j.result || '').trim();
      if (j.is_error || j.subtype !== 'success' || /^(Failed to authenticate|Invalid API key|Not logged in)/i.test(text)) {
        res.errors.push(short(text || j.subtype || 'Claude Code reported an error', 600));
        if (/authenticate|logged in|API key/i.test(text)) { auth.loggedIn = false; auth.checked = Date.now(); }
      } else {
        res.final = text;
        const item = { type: 'agent_message', text }; res.items.push(item); emit({ type: 'item.completed', item });
      }
      emit({ type: 'turn.completed', usage: res.usage });
    }
  };

  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      digest(j);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => { if (res.stderr.length < 20000) res.stderr += c; });
  const timer = setTimeout(() => { res.timedOut = true; killTree(child.pid); }, opts.timeoutMs || 15 * 60e3);
  return new Promise((resolve) => {
    child.on('close', (code) => {
      clearTimeout(timer);
      res.exitCode = res.errors.length && code === 0 ? 1 : code; res.ms = Date.now() - started;
      if (opts.outFile && res.final) try { fs.writeFileSync(opts.outFile, res.final); } catch { /* ignore */ }
      resolve(res);
    });
    child.on('error', (e) => { clearTimeout(timer); res.errors.push(String(e)); res.exitCode = -1; resolve(res); });
  });
}
