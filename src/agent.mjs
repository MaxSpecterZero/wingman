// API worker: a small tool-calling agent for any OpenAI-compatible model. It emits the same events and returns the
// same result shape as codex.mjs runCodex(), so the broker, inspector and dashboard treat both alike. Zero dependencies.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chat } from './providers.mjs';
import { parseRef, envWithNode } from './config.mjs';
import { IS_WIN, killTree, treeOpts } from './platform.mjs';

const OUT_CAP = 40000;          // chars of one tool result sent back to the model
const HISTORY_BUDGET = 400000;  // chars (~100k tokens): older tool results are shortened only past this, like a normal chat compacting
const GIT_READ = new Set(['status', 'log', 'diff', 'show', 'blame', 'branch', 'ls-files', 'rev-parse', 'shortlog', 'describe', 'tag']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.cache', '.next', 'public', '__pycache__', '.venv', 'venv', 'target']);

const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
const READ_TOOLS = [
  fn('list_dir', 'List a folder (non-recursive unless depth > 1). Paths are relative to the job folder.', { path: { type: 'string' }, depth: { type: 'integer', minimum: 1, maximum: 4 } }),
  fn('read_file', 'Read a text file. Use offset/limit (lines) for big files.', { path: { type: 'string' }, offset: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 2000 } }, ['path']),
  fn('search', 'Search file contents with a regular expression (case-insensitive). Returns path:line: text.', { pattern: { type: 'string' }, path: { type: 'string' }, glob: { type: 'string', description: 'e.g. *.js' } }, ['pattern']),
  fn('git', 'Run a read-only git command in the job folder: status, log, diff, show, blame, branch, ls-files, rev-parse, shortlog, describe, tag.', { args: { type: 'array', items: { type: 'string' } } }, ['args']),
];
const WRITE_TOOLS = [
  fn('write_file', 'Create or overwrite a text file (UTF-8, no BOM).', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
  fn('edit_file', 'Replace one exact, unique piece of text in a file.', { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, ['path', 'old_text', 'new_text']),
  fn('run', `Run a shell command in the job folder (${IS_WIN ? 'PowerShell' : 'sh'}), 120 s limit. Use it for tests and builds.`, { command: { type: 'string' } }, ['command']),
];

/** Keep every path inside the job folder (or an extra allowed folder). */
function guard(roots, p) {
  const abs = path.resolve(roots[0], String(p || '.'));
  const ok = roots.some((r) => { const rel = path.relative(r, abs); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); });
  if (!ok) throw new Error(`path outside the job folder: ${p}`);
  return abs;
}
const cap = (s, n = OUT_CAP) => (s.length > n ? s.slice(0, n) + `\n… [${s.length - n} more chars cut]` : s);

function listDir(abs, depth, root, out = [], lvl = 1) {
  for (const d of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length > 600) break;
    const rel = path.relative(root, path.join(abs, d.name)).replaceAll('\\', '/');
    if (d.isDirectory()) { out.push(rel + '/'); if (lvl < depth && !SKIP_DIRS.has(d.name)) listDir(path.join(abs, d.name), depth, root, out, lvl + 1); }
    else out.push(rel);
  }
  return out;
}
function globRe(g) { return g ? new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i') : null; }
function search(root, start, pattern, glob) {
  const re = new RegExp(pattern, 'i'); const gre = globRe(glob); const hits = [];
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (hits.length >= 200) return;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name)) walk(p); continue; }
      if (gre && !gre.test(d.name)) continue;
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (st.size > 1.5e6) continue;
      let txt; try { txt = fs.readFileSync(p, 'utf8'); } catch { continue; }
      if (txt.includes('\u0000')) continue;
      txt.split('\n').forEach((line, i) => { if (hits.length < 200 && re.test(line)) hits.push(`${path.relative(root, p).replaceAll('\\', '/')}:${i + 1}: ${line.trim().slice(0, 200)}`); });
    }
  };
  const s = fs.statSync(start); if (s.isFile()) { const t = fs.readFileSync(start, 'utf8'); t.split('\n').forEach((l, i) => { if (re.test(l)) hits.push(`${path.basename(start)}:${i + 1}: ${l.trim().slice(0, 200)}`); }); } else walk(start);
  return hits.length ? hits.join('\n') : 'no matches';
}
function runProc(cmd, args, cwd, timeoutMs, signal) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: envWithNode(), ...treeOpts(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; const add = (c) => { if (out.length < 60000) out += c; };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const t = setTimeout(() => { out += '\n[timed out]'; killTree(child.pid); }, timeoutMs);
    const onAbort = () => killTree(child.pid); signal?.addEventListener('abort', onAbort);
    child.on('close', (code) => { clearTimeout(t); signal?.removeEventListener('abort', onAbort); resolve({ code, out }); });
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: String(e) }); });
  });
}

/** Run one tool call. Returns { text, item } where item is a Codex-shaped item for the dashboard. */
async function runTool(name, args, ctx) {
  const { roots, write, signal, changes } = ctx;
  const root = roots[0];
  switch (name) {
    case 'list_dir': { const abs = guard(roots, args.path); return { text: cap(listDir(abs, Math.min(4, args.depth || 1), root).join('\n') || '(empty)'), item: { type: 'command_execution', command: `ls ${args.path || '.'}`, exit_code: 0 } }; }
    case 'read_file': {
      const abs = guard(roots, args.path);
      const lines = fs.readFileSync(abs, 'utf8').split('\n');
      const from = Math.max(1, args.offset || 1); const n = Math.min(args.limit || 400, 2000);
      const body = lines.slice(from - 1, from - 1 + n).map((l, i) => `${from + i}\t${l}`).join('\n');
      return { text: cap(body + (from - 1 + n < lines.length ? `\n… (${lines.length} lines in all; read on with offset ${from + n})` : '')), item: { type: 'command_execution', command: `read ${args.path}${args.offset ? ` @${from}` : ''}`, exit_code: 0 } };
    }
    case 'search': { const abs = guard(roots, args.path); return { text: cap(search(root, abs, args.pattern, args.glob)), item: { type: 'command_execution', command: `search /${args.pattern}/ ${args.path || '.'}${args.glob ? ' ' + args.glob : ''}`, exit_code: 0 } }; }
    case 'git': {
      const a = (args.args || []).map(String);
      if (!GIT_READ.has(a[0])) throw new Error(`git ${a[0]} is not allowed (read-only: ${[...GIT_READ].join(', ')})`);
      if (a.some((x) => /^--(output|exec|upload-pack|ext-diff)/.test(x))) throw new Error('that git option is not allowed');
      const r = await runProc('git', ['--no-pager', ...a], root, 30e3, signal);
      return { text: cap(r.out || '(no output)'), item: { type: 'command_execution', command: `git ${a.join(' ')}`, exit_code: r.code } };
    }
    case 'write_file': {
      if (!write) throw new Error('this is a read-only job');
      const abs = guard(roots, args.path);
      const existed = fs.existsSync(abs);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, String(args.content ?? ''));
      const ch = { kind: existed ? 'update' : 'add', path: abs }; changes.push(ch);
      return { text: `wrote ${args.path} (${String(args.content ?? '').length} chars)`, item: { type: 'file_change', changes: [ch], status: 'completed' } };
    }
    case 'edit_file': {
      if (!write) throw new Error('this is a read-only job');
      const abs = guard(roots, args.path);
      const t = fs.readFileSync(abs, 'utf8');
      const n = t.split(args.old_text).length - 1;
      if (n !== 1) throw new Error(n === 0 ? 'old_text not found (read the file again and copy it exactly)' : `old_text occurs ${n} times: add more context`);
      fs.writeFileSync(abs, t.replace(args.old_text, () => args.new_text));
      const ch = { kind: 'update', path: abs }; changes.push(ch);
      return { text: `edited ${args.path}`, item: { type: 'file_change', changes: [ch], status: 'completed' } };
    }
    case 'run': {
      if (!write) throw new Error('commands are only allowed in write jobs');
      const [cmd, a] = IS_WIN ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', args.command]] : ['sh', ['-c', args.command]];
      const r = await runProc(cmd, a, root, 120e3, signal);
      return { text: cap(`exit ${r.code}\n${r.out}`), item: { type: 'command_execution', command: String(args.command).slice(0, 300), exit_code: r.code } };
    }
    default: throw new Error(`unknown tool ${name}`);
  }
}

function addUsage(acc, u) {
  if (!u) return acc;
  const cached = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0;
  const o = acc || { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 };
  o.input_tokens += u.prompt_tokens || 0;
  o.cached_input_tokens += cached || 0;
  o.output_tokens += u.completion_tokens || 0;
  o.reasoning_output_tokens += u.completion_tokens_details?.reasoning_tokens || 0;
  if (typeof u.cost === 'number') o.cost = (o.cost || 0) + u.cost;
  return o;
}

/** The model keeps everything it read; only when the history passes HISTORY_BUDGET are the oldest tool results shortened. */
function trimHistory(messages) {
  let total = messages.reduce((n, m) => n + String(m.content || '').length, 0);
  if (total <= HISTORY_BUDGET) return;
  const toolIdx = messages.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0).slice(0, -4);
  for (const i of toolIdx) {
    if (total <= HISTORY_BUDGET) break;
    const c = messages[i].content;
    if (c.length > 2000) { messages[i].content = c.slice(0, 1500) + '\n… [older output shortened; read it again if you need it]'; total -= c.length - messages[i].content.length; }
  }
}

function extractJson(s) {
  const t = String(s || '').trim();
  try { return JSON.stringify(JSON.parse(t)); } catch { /* look inside */ }
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/) || t.match(/(\{[\s\S]*\})/);
  if (m) try { return JSON.stringify(JSON.parse(m[1])); } catch { /* not json */ }
  return t;
}

/**
 * Same opts as runCodex: { prompt, model (a "provider:model" ref), sandbox, cwd, addDirs[], schemaFile, resumeThread,
 * timeoutMs, outFile, onEvent, onStart, maxSteps, jobId, stateDir, effort }
 */
export async function runAgent(opts) {
  const started = Date.now();
  const { provider, model } = parseRef(opts.model);
  const write = opts.sandbox === 'workspace-write';
  const roots = [path.resolve(opts.cwd), ...(opts.addDirs || []).map((d) => path.resolve(d))];
  const ctl = new AbortController();
  const res = { exitCode: null, threadId: opts.resumeThread || `api-${opts.jobId || Date.now().toString(36)}`, final: '', usage: null, items: [], errors: [], stderr: '', timedOut: false, cancelled: false, ms: 0, pid: null, bridge: 'api' };
  const emit = (evt) => { if (opts.onEvent) try { opts.onEvent(evt); } catch { /* ignore */ } };
  opts.onStart?.({ pid: null, bridge: 'api', cancel: () => { res.cancelled = true; ctl.abort(); } });
  const timer = setTimeout(() => { res.timedOut = true; ctl.abort(); }, opts.timeoutMs || 15 * 60e3);

  const stateFile = opts.stateDir ? path.join(opts.stateDir, `${res.threadId}.messages.json`) : null;
  let schema = null; if (opts.schemaFile) try { schema = JSON.parse(fs.readFileSync(opts.schemaFile, 'utf8')); } catch { /* none */ }
  const sys = [
    'You are a careful, expert coding worker. Use everything you know, at full depth, the way you would in a normal chat. Do exactly the task, inside the job folder, then stop.',
    `Job folder: ${roots[0]}${roots.length > 1 ? `; also allowed: ${roots.slice(1).join(', ')}` : ''}. Paths in tools are relative to the job folder.`,
    write ? 'You may change files (write_file, edit_file) and run commands (run). Change only what the task needs, and run the tests the task names.' : 'This job is READ-ONLY: look, do not change anything.',
    'Work in small steps: look first (list_dir, search, read_file), then act. Do not guess file contents.',
    'When you are done, reply with your final answer as plain text (no tool call).',
    schema ? `Your final answer must be ONE JSON object matching this JSON schema, with no other text:\n${JSON.stringify(schema)}` : '',
  ].filter(Boolean).join('\n');

  let messages;
  if (opts.resumeThread && stateFile && fs.existsSync(stateFile)) {
    messages = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    messages.push({ role: 'user', content: opts.prompt });
  } else {
    messages = [{ role: 'system', content: sys }, { role: 'user', content: opts.prompt }];
    emit({ type: 'thread.started', thread_id: res.threadId });
  }
  let tools = [...READ_TOOLS, ...(write ? WRITE_TOOLS : [])];
  let useTools = true;
  const changes = [];
  const maxSteps = opts.maxSteps > 0 ? opts.maxSteps : Infinity; // 0 = no limit (the job timeout still applies)

  try {
    for (let step = 0; step < maxSteps; step++) {
      trimHistory(messages);
      const payload = { model, messages }; // the provider's own defaults, as in a normal chat
      if (useTools) { payload.tools = tools; payload.tool_choice = 'auto'; }
      if (provider === 'openrouter') payload.usage = { include: true };
      let r;
      try { r = await chat(provider, payload, { signal: ctl.signal, retries: opts.retries ?? 3, timeoutMs: Math.min(300e3, opts.timeoutMs || 300e3) }); }
      catch (e) {
        // some models/endpoints refuse tools: fall back to a plain answer once
        if (useTools && e.status === 400 && /tool|function/i.test(e.message)) { useTools = false; messages[0].content += '\nTools are not available for this model: answer from the task text alone.'; continue; }
        throw e;
      }
      res.usage = addUsage(res.usage, r.usage);
      const msg = r.choices?.[0]?.message || {};
      const calls = msg.tool_calls || [];
      const keep = { role: 'assistant', content: msg.content || '' };
      if (calls.length) keep.tool_calls = calls;
      messages.push(keep);
      if (msg.reasoning_content) emit({ type: 'item.completed', item: { type: 'reasoning', text: String(msg.reasoning_content).slice(0, 600) } });
      if (!calls.length) {
        const text = schema ? extractJson(msg.content) : String(msg.content || '').trim();
        res.final = text;
        const item = { type: 'agent_message', text };
        res.items.push(item); emit({ type: 'item.completed', item });
        break;
      }
      if (msg.content) emit({ type: 'item.completed', item: { type: 'reasoning', text: String(msg.content).slice(0, 400) } });
      for (const c of calls) {
        let args = {}; try { args = JSON.parse(c.function?.arguments || '{}'); } catch { /* bad json */ }
        const name = c.function?.name;
        emit({ type: 'item.started', item: { type: 'command_execution', command: `${name} ${JSON.stringify(args).slice(0, 200)}` } });
        let out;
        try { out = await runTool(name, args, { roots, write, signal: ctl.signal, changes }); }
        catch (e) { out = { text: `ERROR: ${String(e.message || e).slice(0, 500)}`, item: { type: 'command_execution', command: `${name} ${JSON.stringify(args).slice(0, 200)}`, exit_code: 1 } }; }
        res.items.push(out.item); emit({ type: 'item.completed', item: out.item });
        messages.push({ role: 'tool', tool_call_id: c.id, content: out.text });
        if (ctl.signal.aborted) break;
      }
      if (ctl.signal.aborted) break;
      if (step === maxSteps - 1) res.errors.push(`stopped after ${maxSteps} steps`);
    }
    res.exitCode = res.final || res.cancelled ? 0 : 1;
  } catch (e) {
    if (e.cancelled || ctl.signal.aborted) { res.exitCode = 1; if (!res.timedOut) res.cancelled = true; }
    else { res.errors.push(String(e.message || e).slice(0, 600)); res.exitCode = 1; emit({ type: 'error', message: String(e.message || e).slice(0, 300) }); }
  } finally {
    clearTimeout(timer);
    if (res.usage) emit({ type: 'turn.completed', usage: res.usage });
    if (stateFile) try { fs.writeFileSync(stateFile, JSON.stringify(messages)); } catch { /* best effort */ }
    if (opts.outFile && res.final) try { fs.writeFileSync(opts.outFile, res.final); } catch { /* ignore */ }
  }
  res.ms = Date.now() - started;
  return res;
}

/** One plain question, no tools (consensus, planning, commit messages). Returns { text, usage, ms }. */
export async function ask(ref, prompt, { system, json, signal, maxTokens } = {}) {
  const { provider, model } = parseRef(ref);
  const t0 = Date.now();
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
  const payload = { model, messages };
  if (maxTokens) payload.max_tokens = maxTokens; // otherwise the provider's own limit, so long answers are not cut
  if (json) payload.response_format = { type: 'json_object' };
  const r = await chat(provider, payload, { signal });
  const text = String(r.choices?.[0]?.message?.content || '').trim();
  return { text: json ? extractJson(text) : text, usage: addUsage(null, r.usage), ms: Date.now() - t0 };
}
