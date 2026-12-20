// Speaks MCP stdio to src/mcp.mjs like Claude Code does. Usage: node test/t3-mcp.mjs <testDataDir> [--live]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DATA = process.argv[2];
const LIVE = process.argv.includes('--live');
fs.mkdirSync(DATA, { recursive: true });
const cfgPath = path.join(DATA, 'config.json');
const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {};
fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, port: 4788, canaryDaily: false }));
const srv = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'mcp.mjs')], { env: { ...process.env, WINGMAN_DATA: DATA, CLAUDE_CODE_SESSION_ID: 'mcp-test-session' }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
let buf = ''; const waiting = new Map(); let nid = 1;
srv.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); const m = JSON.parse(l); waiting.get(m.id)?.(m); } });
const rpc = (method, params) => new Promise((res) => { const id = nid++; waiting.set(id, res); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
const tool = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); const txt = r.result.content[0].text; return { err: !!r.result.isError, txt, json: (() => { try { return JSON.parse(txt); } catch { return null; } })() }; };
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't3', version: '1' } });
ok(init.result?.serverInfo?.name === 'wingman', 'initialize');
srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
const list = await rpc('tools/list', {});
const names = list.result.tools.map((t) => t.name);
console.log('tools:', names.join(', '));
ok(names.length === 13 && ['wingman_switch', 'wingman_squad', 'wingman_consensus', 'wingman_recipe'].every((n) => names.includes(n)), '13 tools listed (incl. switch, squad, consensus, recipe)');
const st = await tool('wingman_status', {});
ok(!st.err && st.json.dashboard.includes('mcp-test-session'), 'status works and auto-started the broker: ' + st.json?.dashboard);
const note = await tool('wingman_note', { text: 'Manager: planning the test', manager: 'Claude Opus 5.5' });
ok(!note.err, 'note logged');
const short = await tool('wingman_delegate', { brief: 'x', kind: 'search', cwd: DATA });
ok(short.err && /at least 20/.test(short.txt), 'too-short brief refused');
const bad = await tool('wingman_delegate', { brief: 'List the files in this folder and say how many there are.', kind: 'search', cwd: 'Z:/does/not/exist' });
ok(bad.err && /cwd does not exist/.test(bad.txt), 'bad cwd refused: ' + bad.txt.slice(0, 100));
if (LIVE) {
  const dir = path.join(DATA, 'mcpproj'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\nbeta\ngamma\n');
  const d = await tool('wingman_delegate', { brief: 'Count the lines in a.txt and return JSON {"lines": n}.', kind: 'search', cwd: dir, role: 'Counter', manager: 'Claude Opus 5.5', schema: { type: 'object', required: ['lines'], additionalProperties: false, properties: { lines: { type: 'integer' } } } });
  ok(!d.err && d.json.id, 'delegated ' + d.json?.id);
  const w = await tool('wingman_wait', { ids: [d.json.id], timeout_s: 300 });
  console.log(w.txt.slice(0, 900));
  const r0 = w.json.results[0];
  ok(r0.status === 'done' && /"lines":\s*3/.test(r0.final), 'worker answered 3 lines');
  const rv = await tool('wingman_review', { id: d.json.id, verdict: 'approve', scores: { correct: 5, complete: 5, followed_brief: 5 }, reason: 'a.txt has 3 lines, checked', audited: true });
  ok(!rv.err && rv.json.status === 'approved', 'review via MCP');
}
// shut down the broker this test started
try { const pid = Number(fs.readFileSync(path.join(DATA, 'broker.pid'), 'utf8')); process.kill(pid); console.log('stopped test broker', pid); } catch (e) { console.log('broker stop:', e.message); }
srv.stdin.end();
