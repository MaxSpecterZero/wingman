// Wingman is optional: off by default, on per chat when asked, and the broker stops itself when idle.
// Usage: node test/t7-optional.mjs <testDataDir>
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
const DATA = process.argv[2]; fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: 4791, canaryDaily: false, idleMin: 0.15 }));
const env = { ...process.env, WINGMAN_DATA: DATA };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const SRC = path.join(import.meta.dirname, '..', 'src');
const hook = (obj) => { const t = Date.now(); execFileSync(process.execPath, [path.join(SRC, 'hook.mjs')], { input: JSON.stringify(obj), env, windowsHide: true }); return Date.now() - t; };
const mcp = (tool, args, session) => execFileSync(process.execPath, [path.join(import.meta.dirname, 'mcp-call.mjs'), tool, JSON.stringify(args)], { env: { ...env, CLAUDE_CODE_SESSION_ID: session }, encoding: 'utf8', windowsHide: true });
const up = async () => { try { return (await fetch('http://127.0.0.1:4791/health', { signal: AbortSignal.timeout(800) })).ok; } catch { return false; } };

// 1) off: no broker, hooks do nothing, nothing starts
const ms = hook({ hook_event_name: 'SessionStart', session_id: 'chat-A', cwd: 'C:/x' });
ok(!(await up()) && !fs.existsSync(path.join(DATA, 'broker.pid')), `off by default: a new chat starts nothing (hook took ${ms} ms)`);
// 2) chat A asks for Wingman -> broker starts, chat A opted in
mcp('wingman_note', { text: 'user said: use wingman', manager: 'test' }, 'chat-A');
ok(await up(), 'asking for Wingman (first tool call) starts the broker');
hook({ hook_event_name: 'PreToolUse', session_id: 'chat-A', cwd: 'C:/x', tool_name: 'Bash', tool_input: { description: 'A works' } });
hook({ hook_event_name: 'PreToolUse', session_id: 'chat-B', cwd: 'C:/y', tool_name: 'Bash', tool_input: { description: 'B private step' } });
const st = await (await fetch('http://127.0.0.1:4791/api/state')).json();
const texts = st.steps.map((s) => s.session + ':' + s.text);
ok(texts.includes('chat-A:A works'), 'steps of the chat that asked are recorded');
ok(!texts.some((t) => t.startsWith('chat-B')), 'steps of other chats are NOT recorded: ' + JSON.stringify(texts));
// 3) idle -> stops by itself
const t0 = Date.now();
while (await up() && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 2000));
ok(!(await up()) && !fs.existsSync(path.join(DATA, 'broker.pid')), `broker stopped itself when idle (after ${Math.round((Date.now() - t0) / 1000)} s; idleMin 0.15 here, 20 by default)`);
const ms2 = hook({ hook_event_name: 'PreToolUse', session_id: 'chat-A', cwd: 'C:/x', tool_name: 'Bash', tool_input: {} });
ok(!(await up()), `after it stopped, hooks do nothing again (${ms2} ms)`);
