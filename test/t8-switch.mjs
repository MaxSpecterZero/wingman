// Per-chat switch: Wingman works only in the chats the user switched on (in the app or by asking in the chat).
// Usage: node test/t8-switch.mjs <testDataDir>
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
const DATA = process.argv[2]; fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: 4792, canaryDaily: false, idleMin: 2 }));
const env = { ...process.env, WINGMAN_DATA: DATA };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const SRC = path.join(import.meta.dirname, '..', 'src');
const run = (file, obj) => execFileSync(process.execPath, [path.join(SRC, file)], { input: JSON.stringify(obj), env, encoding: 'utf8', windowsHide: true });
const gate = (sid) => run('gate.mjs', { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'hi' });
const mcp = (tool, args, sid) => execFileSync(process.execPath, [path.join(import.meta.dirname, 'mcp-call.mjs'), tool, JSON.stringify(args)], { env: { ...env, CLAUDE_CODE_SESSION_ID: sid }, encoding: 'utf8', windowsHide: true });
const B = 'http://127.0.0.1:4792';
const tok = () => fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
const app = (sid, on) => fetch(`${B}/api/chats/${sid}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wingman-token': tok() }, body: JSON.stringify({ on }) }).then((r) => r.json());

ok(gate('chat-B') === '', 'gate prints nothing before any switch exists');
mcp('wingman_status', {}, 'chat-S'); // starts the broker; reading must not switch the chat on
let chats0 = {}; try { chats0 = JSON.parse(fs.readFileSync(path.join(DATA, 'chats.json'), 'utf8')); } catch { /* none yet */ }
ok(!chats0['chat-S'], 'reading status does not switch a chat on');

// app switches chat-B ON
await app('chat-B', true);
const g1 = gate('chat-B');
ok(/switched Wingman ON/.test(g1) && JSON.parse(g1).hookSpecificOutput.hookEventName === 'UserPromptSubmit', 'app ON: Claude in that chat is told at the next prompt');
ok(gate('chat-B') === '', 'told only once');
ok(gate('chat-C') === '', 'other chats hear nothing');
run('hook.mjs', { hook_event_name: 'PreToolUse', session_id: 'chat-B', tool_name: 'Bash', tool_input: { description: 'B step' } });
run('hook.mjs', { hook_event_name: 'PreToolUse', session_id: 'chat-C', tool_name: 'Bash', tool_input: { description: 'C step' } });
const st = await (await fetch(`${B}/api/state`)).json();
ok(st.steps.some((s) => s.session === 'chat-B') && !st.steps.some((s) => s.session === 'chat-C'), 'only switched-on chats are recorded');

// app switches chat-A OFF: no new jobs there
await app('chat-A', false);
const d = mcp('wingman_delegate', { brief: 'Write a file hello.txt containing hello. Nothing else at all.', cwd: DATA, kind: 'boilerplate' }, 'chat-A');
ok(/ERROR/.test(d) && /switched OFF/.test(d), 'delegate in a chat switched off is refused: ' + d.trim().slice(0, 90));
ok(/switched Wingman OFF/.test(gate('chat-A')), 'app OFF: Claude in that chat is told');

// the user asks in chat-A: Claude switches it on itself
const sw = mcp('wingman_switch', { on: true }, 'chat-A');
ok(/"on": ?true/.test(sw), 'wingman_switch on from the chat works');
ok(gate('chat-A') === '', 'a switch made in the chat is not echoed back');
mcp('wingman_switch', { on: false }, 'chat-A');
ok(JSON.parse(fs.readFileSync(path.join(DATA, 'chats.json'), 'utf8'))['chat-A'].on === false, '"wingman off" in the chat switches it off');

// chat list for the app
const list = (await (await fetch(`${B}/api/chats`)).json()).chats;
const hasHistory = fs.existsSync(path.join(os.homedir(), '.claude', 'projects'));
ok(Array.isArray(list) && (!hasHistory || list.length > 0) && list.every((c) => c.id && c.title && typeof c.on === 'boolean'), `chat list for the app: ${list.length} recent chats${hasHistory ? '' : ' (no Claude history on this machine)'}`);
const pid = Number(fs.readFileSync(path.join(DATA, 'broker.pid'), 'utf8'));
process.kill(pid);
