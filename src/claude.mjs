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

// Two separate Claude engines:
//   cli  'claude:'     the Claude Code CLI you installed yourself (claude.com/claude-code)
//   app  'claudeapp:'  the Claude Code built into the Claude desktop app (Windows, macOS, Linux). The app keeps it in
//                      <app data>/claude-code/<version>/<build>/ and updates it itself, so it is always the newest.
// Both read the same ~/.claude folder, so one sign-in (claude auth login) covers both.
export const CLAUDE_SOURCES = {
  cli: { provider: 'claude', label: 'Claude Code CLI', short: 'Claude Code' },
  app: { provider: 'claudeapp', label: 'Claude app', short: 'Claude app' },
};
export const sourceOf = (provider) => (provider === 'claudeapp' ? 'app' : 'cli');
export const isClaudeProvider = (provider) => provider === 'claude' || provider === 'claudeapp';
const BIN = IS_WIN ? 'claude.exe' : 'claude';

function findCli() {
  if (process.env.WINGMAN_CLAUDE && fs.existsSync(process.env.WINGMAN_CLAUDE)) return process.env.WINGMAN_CLAUDE;
  const h = os.homedir();
  const cands = [which('claude'), path.join(h, '.local', 'bin', BIN), path.join(h, '.claude', 'local', BIN)];
  if (IS_WIN && process.env.APPDATA) cands.push(path.join(process.env.APPDATA, 'npm', 'claude.cmd'));
  if (IS_MAC) cands.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude');
  if (!IS_WIN) cands.push(path.join(h, '.npm-global', 'bin', 'claude'), '/usr/local/bin/claude');
  // never mistake the desktop app's own copy (reached through PATH on some setups) for the CLI
  return cands.find((c) => c && fs.existsSync(c) && !isAppCopy(c)) || null;
}
const isAppCopy = (p) => /[\\/]claude-code[\\/]\d[\w.-]*[\\/][0-9a-f]{6,}[\\/]claude(\.exe)?$/i.test(p);
const kids = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)); } catch { return []; } };
/** Where the Claude desktop app keeps its data on this OS (every place an install type can use). */
export function claudeAppDataDirs() {
  const h = os.homedir(), out = [];
  if (process.env.WINGMAN_CLAUDE_APP_DATA) out.push(process.env.WINGMAN_CLAUDE_APP_DATA);
  if (IS_WIN) {
    const la = process.env.LOCALAPPDATA || path.join(h, 'AppData', 'Local'), ra = process.env.APPDATA || path.join(h, 'AppData', 'Roaming');
    out.push(...kids(path.join(la, 'Claude-Data')).filter((d) => /claude_/i.test(path.basename(d))), path.join(ra, 'Claude'));
    for (const pkg of kids(path.join(la, 'Packages')).filter((d) => /^Claude_/i.test(path.basename(d)))) {
      out.push(path.join(pkg, 'LocalCache', 'Roaming', 'Claude'), ...kids(path.join(pkg, 'LocalCache', 'Local', 'Claude-Data')));
    }
  } else if (IS_MAC) out.push(path.join(h, 'Library', 'Application Support', 'Claude'));
  else out.push(path.join(process.env.XDG_CONFIG_HOME || path.join(h, '.config'), 'Claude'), path.join(h, '.config', 'claude'));
  return out.filter((d) => fs.existsSync(d));
}
const verKey = (v) => String(v).split(/[.-]/).map((x) => x.padStart(6, '0')).join('.');
/** { exe, version, dataDir } of the newest Claude Code the desktop app has downloaded, or null. */
export function findClaudeApp() {
  if (process.env.WINGMAN_CLAUDE_APP && fs.existsSync(process.env.WINGMAN_CLAUDE_APP)) return { exe: process.env.WINGMAN_CLAUDE_APP, version: null, dataDir: null };
  let best = null;
  for (const dataDir of claudeAppDataDirs()) {
    for (const vdir of kids(path.join(dataDir, 'claude-code')).filter((d) => /^\d+\.\d+/.test(path.basename(d)))) {
      for (const bdir of kids(vdir)) {
        const exe = path.join(bdir, BIN);
        if (!fs.existsSync(exe)) continue;
        const version = path.basename(vdir), key = verKey(version) + ':' + fs.statSync(exe).mtimeMs;
        if (!best || key > best.key) best = { exe, version, dataDir, key };
      }
    }
  }
  return best && { exe: best.exe, version: best.version, dataDir: best.dataDir };
}
export const claudeAppInstalled = () => claudeAppDataDirs().length > 0 || !!findClaudeApp();

export function findClaude(source = 'cli') {
  if (source === 'app') {
    const a = findClaudeApp();
    if (!a) throw new Error(claudeAppInstalled() ? 'The Claude app has not downloaded its Claude Code yet: open the Code tab in the Claude app once.' : 'Claude desktop app not found. Install it from claude.com/download.');
    return a.exe;
  }
  const p = findCli();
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
export function hasClaude(source = 'cli') { try { findClaude(source); return true; } catch { return false; } }

// Sign-in state per engine, from `claude auth status` (JSON). Checked in the background so callers never wait on it.
const auths = { cli: { checked: 0, loggedIn: null, method: null, busy: null }, app: { checked: 0, loggedIn: null, method: null, busy: null } };
/** Re-reads the sign-in state. Returns a promise that settles when the check is done (never rejects). */
export function refreshClaudeAuth(source = 'cli') {
  const auth = auths[source];
  if (auth.busy) return auth.busy;
  if (!hasClaude(source)) return Promise.resolve();
  const [file, a] = launch(findClaude(source), ['auth', 'status']);
  auth.busy = new Promise((resolve) => {
    const done = (err, out) => {
      auth.busy = null; auth.checked = Date.now();
      try { const j = JSON.parse(String(out).slice(String(out).indexOf('{'))); auth.loggedIn = !!j.loggedIn; auth.method = j.authMethod || null; }
      catch { if (err) auth.loggedIn = null; }
      resolve();
    };
    // a damaged or half-downloaded program throws right away: report "unknown", never crash the broker
    try { execFile(file, a, { windowsHide: true, timeout: 20e3, env: workerEnv() }, done); } catch (e) { done(e, ''); }
  });
  return auth.busy;
}
export const refreshAllClaudeAuth = () => Promise.all(Object.keys(auths).map(refreshClaudeAuth));
/** ms since the last finished sign-in check (Infinity if never). */
export const claudeAuthAge = (source = 'cli') => (auths[source].checked ? Date.now() - auths[source].checked : Infinity);
/** A saved sign-in exists on disk (only whether the file is there; it is never opened). Signed out + saved = expired. */
const savedLogin = () => { const d = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'); try { return fs.existsSync(path.join(d, '.credentials.json')); } catch { return false; } };
/** { installed, loggedIn: true|false|null (unknown yet), expired, method, path, version, appFound } */
export function claudeState(source = 'cli') {
  const auth = auths[source];
  let exe = null, version = null;
  if (source === 'app') { const a = findClaudeApp(); exe = a?.exe || null; version = a?.version || null; } else exe = findCli();
  const installed = !!exe;
  if (installed && Date.now() - auth.checked > 5 * 60e3) refreshClaudeAuth(source);
  const loggedIn = installed ? auth.loggedIn : false;
  return { installed, loggedIn, expired: installed && loggedIn === false && savedLogin(), method: auth.method, path: exe, version, ...(source === 'app' ? { appFound: claudeAppInstalled() } : {}) };
}
/** Why a claude: / claudeapp: ref can't run now, or null when it can. */
export function claudeNotReady(source = 'cli') {
  const s = claudeState(source);
  if (source === 'app') {
    if (!s.installed) return s.appFound ? 'the Claude app has not downloaded Claude Code yet (open its Code tab once)' : 'Claude desktop app not found';
    if (s.loggedIn === false) return s.expired ? 'the saved Claude sign-in for workers has expired (wingman claude login)' : 'Claude workers need one sign-in (wingman claude login). Your Claude app keeps its own login to itself';
    return null;
  }
  if (!s.installed) return 'Claude Code CLI not found';
  if (s.loggedIn === false) return s.expired ? 'the saved Claude sign-in for workers has expired (wingman claude login)' : 'Claude workers need one sign-in (wingman claude login)';
  return null;
}
/** Opens a terminal window that runs `claude auth login` with the chosen engine. Returns { ok, command, how }. */
export function openClaudeLogin(source = 'cli') {
  const exe = findClaude(source);
  const command = `"${exe}" auth login`;
  const done = (how) => { setTimeout(() => refreshClaudeAuth(source), 30e3); return { ok: true, command, how }; };
  const detached = { detached: true, stdio: 'ignore' };
  try {
    if (IS_WIN) { spawn('cmd.exe', ['/c', 'start', 'Claude sign-in', 'cmd', '/k', exe, 'auth', 'login'], { ...detached, windowsHide: false }).unref(); return done('a new terminal window'); }
    if (IS_MAC) { spawn('osascript', ['-e', `tell application "Terminal" to do script "'${exe.replace(/'/g, "'\\''")}' auth login"`, '-e', 'tell application "Terminal" to activate'], detached).unref(); return done('Terminal'); }
    for (const [t, pre] of [['x-terminal-emulator', ['-e']], ['gnome-terminal', ['--']], ['konsole', ['-e']], ['xfce4-terminal', ['-x']], ['xterm', ['-e']]]) {
      if (which(t)) { spawn(t, [...pre, exe, 'auth', 'login'], detached).unref(); return done(t); }
    }
  } catch { /* fall through */ }
  return { ok: false, command, how: null };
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

/** Same contract as runCodex(): opts { source: 'cli'|'app', prompt, model, sandbox, cwd, addDirs, schemaFile, resumeThread, outFile, timeoutMs, onStart, onEvent, persist } */
export function runClaude(opts) {
  const started = Date.now();
  const write = opts.sandbox === 'workspace-write';
  const source = opts.source === 'app' ? 'app' : 'cli', bridge = CLAUDE_SOURCES[source].provider;
  const res = { exitCode: null, threadId: opts.resumeThread || null, final: '', usage: null, items: [], errors: [], stderr: '', timedOut: false, cancelled: false, ms: 0, pid: null, bridge };
  let exe; try { exe = findClaude(source); } catch (e) { res.errors.push(e.message); res.exitCode = -1; return Promise.resolve(res); }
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
  let child;
  try { child = spawn(file, argv, { cwd: opts.cwd, env: workerEnv(), ...treeOpts(), stdio: ['pipe', 'pipe', 'pipe'] }); }
  catch (e) { res.errors.push(`could not start ${exe}: ${e.code || e.message}`); res.exitCode = -1; return Promise.resolve(res); }
  res.pid = child.pid;
  const emit = (evt) => { if (opts.onEvent) try { opts.onEvent(evt); } catch { /* ignore */ } };
  opts.onStart?.({ pid: child.pid, bridge, cancel: () => { res.cancelled = true; killTree(child.pid); } });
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
        if (/authenticate|logged in|API key/i.test(text)) { auths[source].loggedIn = false; auths[source].checked = Date.now(); }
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
