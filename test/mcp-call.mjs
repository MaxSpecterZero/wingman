// Call one Wingman MCP tool the way Claude Code does (stdio JSON-RPC). Uses the real data dir unless WINGMAN_DATA is set.
// Usage: node test/mcp-call.mjs <tool> '<json args>'
import { spawn } from 'node:child_process';
import path from 'node:path';
const [name, argJson = '{}'] = process.argv.slice(2);
const srv = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'mcp.mjs')], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
let buf = ''; const waiting = new Map(); let nid = 1;
srv.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); const m = JSON.parse(l); waiting.get(m.id)?.(m); } });
const rpc = (method, params) => new Promise((res) => { const id = nid++; waiting.set(id, res); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mcp-call', version: '1' } });
srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
const r = await rpc('tools/call', { name, arguments: JSON.parse(argJson) });
console.log((r.result.isError ? 'ERROR: ' : '') + r.result.content[0].text);
srv.stdin.end();
