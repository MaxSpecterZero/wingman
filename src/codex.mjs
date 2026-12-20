// Runs one Codex turn (`codex exec --json`, or `exec resume`) and streams parsed events. Works on Windows, macOS and Linux.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { envWithNode } from './config.mjs';
import { IS_WIN, IS_MAC, which, killTree as kill, treeOpts, openUrl, isRunning } from './platform.mjs';

let codexPath = null;
/** Windows only: the Codex/ChatGPT MSIX package (its folder changes with every update, so resolve it fresh). */
function appxPackage(prop) {
  if (!IS_WIN) return '';
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `(Get-AppxPackage OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).${prop}`],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }).trim();
  } catch { return ''; }
}
/** Where the codex CLI is: $WINGMAN_CODEX, then PATH (npm i -g @openai/codex, brew), then the desktop app's bundled copy. */
export function findCodex() {
  if (process.env.WINGMAN_CODEX && fs.existsSync(process.env.WINGMAN_CODEX)) return process.env.WINGMAN_CODEX;
  if (codexPath && fs.existsSync(codexPath)) return codexPath;
  const cands = [which('codex')];
  if (IS_WIN) { const loc = appxPackage('InstallLocation'); if (loc) cands.push(path.join(loc, 'app', 'resources', 'codex.exe')); }
  if (IS_MAC) cands.push('/Applications/Codex.app/Contents/Resources/codex', '/Applications/ChatGPT.app/Contents/Resources/codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex');
  if (!IS_WIN) cands.push(path.join(os.homedir(), '.local', 'bin', 'codex'), path.join(os.homedir(), '.npm-global', 'bin', 'codex'));
  const p = cands.find((c) => c && fs.existsSync(c));
  if (!p) throw new Error('Codex CLI not found. Install it (npm i -g @openai/codex) and run `codex login`, or set WINGMAN_CODEX. API providers work without it.');
  codexPath = p;
  return p;
}
/** Is the Codex CLI available at all? (API-only setups don't need it) */
export function hasCodex() { try { findCodex(); return true; } catch { return false; } }

/** Is the ChatGPT/Codex desktop app open right now? */
export function isAppOpen() {
  if (IS_WIN) {
    try {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "@(Get-Process ChatGPT -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*OpenAI.Codex*' }).Count"], { encoding: 'utf8', windowsHide: true, timeout: 8000 }).trim();
      return Number(out) > 0;
    } catch { return false; }
  }
  return IS_MAC ? isRunning('Codex.app|ChatGPT.app') : false;
}
/** Open a worker's thread in the Codex app (starts the app if it is closed). */
export function openThreadInApp(threadId) {
  if (!/^[\w-]{8,}$/.test(String(threadId || ''))) throw new Error('bad thread id');
  openUrl(`codex://threads/${threadId}`);
}
/** Start (or bring up) the Codex desktop app. */
export function openApp() {
  if (IS_WIN) {
    const pfn = appxPackage('PackageFamilyName');
    if (!pfn) throw new Error('ChatGPT (Codex) app is not installed');
    spawn('explorer.exe', [`shell:AppsFolder\\${pfn}!App`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return;
  }
  if (IS_MAC) { spawn('open', ['-a', 'Codex'], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); return; }
  throw new Error('There is no Codex desktop app on Linux: worker threads are in ~/.codex/sessions');
}
let bridgeCache = null;
/** What the bridge looks like right now, for the app and for Claude. Cached for 60 s. */
export function bridgeInfo(force = false) {
  if (bridgeCache && !force && Date.now() - bridgeCache.at < 60e3) return { ...bridgeCache, appOpen: isAppOpen() };
  const info = { at: Date.now(), engine: null, version: null, login: null, error: null };
  try {
    const exe = findCodex();
    info.engine = exe;
    info.version = execFileSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
    const ls = spawnSync(exe, ['login', 'status'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    info.login = (`${ls.stdout || ''}\n${ls.stderr || ''}`).trim().split('\n')[0] || null;
  } catch (e) { info.error = String(e.message || e).split('\n')[0].slice(0, 200); }
  bridgeCache = info;
  return { ...info, appOpen: isAppOpen() };
}

export const killTree = kill;

// ---------------- the bridge ----------------
// Route "app" (default): Wingman starts a private, locked-down Codex app-server for the job (the same engine the
// ChatGPT/Codex Windows app runs behind its window) and drives it with `codex exec --remote`. Threads made this way
// are saved like the app's own chats, so every worker job shows up in the ChatGPT app's sidebar
// (open one directly with codex://threads/<id>). The app itself does not have to be open.
// Route "exec": plain `codex exec` (threads are tagged "exec" and the app hides them). Used for canary exams and
// as the automatic fallback when the app-server cannot start.

// Workers think, search and use their skills exactly as in your own Codex chats. Only features that act OUTSIDE the
// job folder stay off: driving your browser or desktop, your connected apps and plugins, and offers to install tools.
export const LOCKED_FEATURES = ['plugins', 'apps', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access', 'computer_use', 'in_app_browser', 'tool_suggest'];

/** 'auto' (or nothing) = the effort your own Codex uses: model_reasoning_effort in config.toml, else the model's default. */
export function resolveEffort(effort) {
  if (effort && effort !== 'auto') return effort;
  try { return fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8').match(/^model_reasoning_effort\s*=\s*"(\w+)"/m)?.[1] || null; } catch { return null; }
}

function codexHome() { return process.env.CODEX_HOME || path.join(os.homedir(), '.codex'); }
/** MCP servers the user set up for their own Codex chats: switched off for workers. */
function userMcpServers() {
  try {
    const t = fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8');
    return [...new Set([...t.matchAll(/^\[mcp_servers\.("?)([\w-]+)\1\]\s*$/gm)].map((m) => m[2]))];
  } catch { return []; }
}
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Start a locked-down app-server whose working folder and sandbox are this job's. Resolves { url, pid, log() }. */
async function startAppServer(exe, opts) {
  const port = await freePort();
  const args = ['app-server', '--listen', `ws://127.0.0.1:${port}`,
    '-c', `sandbox_mode="${opts.sandbox}"`, '-c', 'approval_policy="never"', '-c', 'windows.sandbox="unelevated"',
    ...userMcpServers().flatMap((n) => ['-c', `mcp_servers.${n}.enabled=false`]),
    ...LOCKED_FEATURES.flatMap((f) => ['--disable', f])];
  if (opts.sandbox === 'workspace-write' && opts.addDirs?.length) args.push('-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(opts.addDirs)}`);
  const srv = spawn(exe, args, { cwd: opts.cwd, env: envWithNode(), ...treeOpts(), stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  const keep = (c) => { if (log.length < 8000) log += c; };
  srv.stdout.on('data', keep); srv.stderr.on('data', keep);
  let exited = false; srv.on('exit', () => { exited = true; });
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    if (exited) break;
    try { const r = await fetch(`http://127.0.0.1:${port}/readyz`); if (r.ok) return { url: `ws://127.0.0.1:${port}`, pid: srv.pid, log: () => log }; } catch { /* not up yet */ }
    await sleep(250);
  }
  killTree(srv.pid);
  throw new Error(`Codex app-server did not start (${exited ? 'it exited' : 'no answer in 20 s'}): ${log.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-300)}`);
}

/**
 * opts: { prompt, model, effort, sandbox, cwd, addDirs[], schemaFile, resumeThread, timeoutMs, outFile, onEvent(evt), onStart(handle), bridge: 'app'|'exec' }
 * resolves { exitCode, threadId, final, usage, items[], errors[], stderr, timedOut, cancelled, ms, bridge, bridgeNote }
 */
/** Codex 26.12+ refuses paths that pass through a junction or symlink ("path contains a reparse point"),
 * e.g. a data folder moved to another drive. Hand it the real path of every file and folder. */
export function realPath(p) {
  if (!p) return p;
  try { return fs.realpathSync.native(p); } catch { /* not there yet: resolve its folder */ }
  try { return path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p)); } catch { return p; }
}

export async function runCodex(opts) {
  opts = { ...opts, cwd: realPath(opts.cwd), outFile: realPath(opts.outFile), schemaFile: realPath(opts.schemaFile), addDirs: (opts.addDirs || []).map(realPath) };
  if ((opts.bridge || 'app') === 'app') {
    let srv;
    try { srv = await startAppServer(findCodex(), opts); }
    catch (e) { const r = await runOnce(opts, null); r.bridgeNote = 'fell back to plain exec: ' + e.message; return r; }
    try {
      const r = await runOnce(opts, srv);
      // `--remote` refused an option (e.g. a future CLI change): run the round the plain way instead
      if (r.exitCode !== 0 && !r.threadId && !r.cancelled && r.ms < 8000) {
        const why = (r.stderr || r.errors.join(' ')).trim().slice(0, 200);
        const r2 = await runOnce(opts, null); r2.bridgeNote = 'fell back to plain exec: ' + why; return r2;
      }
      return r;
    } finally { killTree(srv.pid); }
  }
  return runOnce(opts, null);
}

function runOnce(opts, srv) {
  const exe = findCodex();
  const eff = resolveEffort(opts.effort);
  const effortArgs = eff ? ['-c', `model_reasoning_effort="${eff}"`] : [];
  let args;
  if (srv) {
    // sandbox, folder, approvals and tools are set on the server; --remote takes only prompt, model, effort and output options
    const common = ['--remote', srv.url, '--json', '-m', opts.model, ...effortArgs, '-o', opts.outFile];
    args = opts.resumeThread ? ['exec', 'resume', opts.resumeThread, ...common, '-'] : ['exec', ...common, ...(opts.schemaFile ? ['--output-schema', opts.schemaFile] : []), '-'];
  } else {
    const common = ['--json', '--skip-git-repo-check', '--ignore-user-config',
      ...effortArgs,
      '-c', 'approval_policy="never"',
      '-c', 'windows.sandbox="unelevated"',
      '-m', opts.model, '-o', opts.outFile];
    if (opts.resumeThread) {
      args = ['exec', 'resume', opts.resumeThread, ...common, '-c', `sandbox_mode="${opts.sandbox}"`, '-'];
    } else {
      args = ['exec', ...common, '-s', opts.sandbox, '-C', opts.cwd];
      for (const d of opts.addDirs || []) args.push('--add-dir', d);
      if (opts.schemaFile) args.push('--output-schema', opts.schemaFile);
      args.push('-');
    }
  }
  const started = Date.now();
  const env = envWithNode();
  const child = spawn(exe, args, { cwd: opts.cwd, env, ...treeOpts(), stdio: ['pipe', 'pipe', 'pipe'] });
  const res = { exitCode: null, threadId: opts.resumeThread || null, final: '', usage: null, items: [], errors: [], stderr: '', timedOut: false, cancelled: false, ms: 0, pid: child.pid, bridge: srv ? 'app' : 'exec' };
  const handle = { pid: child.pid, bridge: res.bridge, cancel: () => { res.cancelled = true; killTree(child.pid); if (srv) killTree(srv.pid); } };
  if (opts.onStart) opts.onStart(handle);

  child.stdin.on('error', () => {});
  child.stdin.end(opts.prompt);

  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let evt; try { evt = JSON.parse(line); } catch { continue; } // tolerate format drift / stray text
      digest(res, evt);
      if (opts.onEvent) try { opts.onEvent(evt); } catch { /* ignore */ }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c) => { if (res.stderr.length < 20000) res.stderr += c; });

  const timer = setTimeout(() => { res.timedOut = true; killTree(child.pid); }, opts.timeoutMs || 15 * 60e3);
  return new Promise((resolve) => {
    child.on('close', (code) => {
      clearTimeout(timer);
      res.exitCode = code; res.ms = Date.now() - started;
      try { const f = fs.readFileSync(opts.outFile, 'utf8').trim(); if (f) res.final = f; } catch { /* use streamed */ }
      // a failed run with no error event: keep Codex's own last words so the job shows why
      if (code !== 0 && !res.errors.length && !res.cancelled && !res.timedOut) { const tail = res.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 600); res.errors.push(tail || `codex exited ${code} with no message`); }
      resolve(res);
    });
    child.on('error', (e) => { clearTimeout(timer); res.errors.push(String(e)); res.exitCode = -1; resolve(res); });
  });
}

function addUsage(a, b) {
  if (!b) return a;
  const o = { ...(a || {}) };
  for (const [k, v] of Object.entries(b)) if (typeof v === 'number') o[k] = (o[k] || 0) + v;
  return o;
}

function digest(res, evt) {
  switch (evt.type) {
    case 'thread.started': res.threadId = evt.thread_id || res.threadId; break;
    case 'turn.completed': res.usage = addUsage(res.usage, evt.usage); break;
    case 'turn.failed': res.errors.push(evt.error?.message || JSON.stringify(evt.error || evt)); break;
    case 'error': res.errors.push(evt.message || JSON.stringify(evt)); break;
    case 'item.completed': {
      const it = evt.item || {};
      res.items.push(it);
      if (it.type === 'agent_message' && it.text) res.final = it.text;
      if (it.type === 'error') res.errors.push(it.message || 'item error');
      break;
    }
  }
}

/** Compact, human-readable line for an event (dashboard + ledger). */
export function describeEvent(evt) {
  const it = evt.item || {};
  if (evt.type === 'item.started' || evt.type === 'item.completed' || evt.type === 'item.updated') {
    const done = evt.type === 'item.completed';
    switch (it.type) {
      case 'command_execution': return { kind: 'command', text: (done ? '✓ ' : '… ') + String(it.command || '').slice(0, 300) + (done && it.exit_code != null ? `  (exit ${it.exit_code})` : '') };
      case 'file_change': return done ? { kind: 'files', text: (it.changes || []).map((c) => `${c.kind} ${c.path}`).join(', ').slice(0, 400) } : null;
      case 'agent_message': return done ? { kind: 'message', text: String(it.text || '').slice(0, 400) } : null;
      case 'reasoning': return done ? { kind: 'thinking', text: String(it.text || '').slice(0, 300) } : null;
      case 'todo_list': return { kind: 'plan', text: (it.items || []).map((t) => (t.completed ? '☑ ' : '☐ ') + t.text).join(' · ').slice(0, 400) };
      case 'web_search': return done ? { kind: 'search', text: String(it.query || '').slice(0, 200) } : null;
      case 'mcp_tool_call': return done ? { kind: 'tool', text: `${it.server || ''}.${it.tool || ''}` } : null;
      case 'error': return { kind: 'error', text: String(it.message || '').slice(0, 300) };
      default: return null;
    }
  }
  if (evt.type === 'turn.completed') return { kind: 'usage', text: `tokens in ${evt.usage?.input_tokens ?? '?'} (cached ${evt.usage?.cached_input_tokens ?? '?'}), out ${evt.usage?.output_tokens ?? '?'}` };
  if (evt.type === 'turn.failed' || evt.type === 'error') return { kind: 'error', text: String(evt.error?.message || evt.message || 'failed').slice(0, 300) };
  if (evt.type === 'thread.started') return { kind: 'start', text: `thread ${evt.thread_id}` };
  return null;
}
