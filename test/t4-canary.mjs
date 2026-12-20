// Canary-only run on a test data dir. Usage: node test/t4-canary.mjs <dataDir> [model]
import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
const DATA = process.argv[2]; const model = process.argv[3] || 'gpt-6-luna';
fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: 4789, canaryDaily: false }));
const b = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'broker.mjs')], { env: { ...process.env, WINGMAN_DATA: DATA }, stdio: 'inherit', windowsHide: true });
const B = 'http://127.0.0.1:4789';
for (let i = 0; i < 50; i++) { try { if ((await fetch(B + '/health')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
const token = fs.readFileSync(path.join(DATA, 'token'), 'utf8');
const before = (await (await fetch(B + '/api/state')).json()).canaries.length;
await fetch(B + '/api/canary', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wingman-token': token }, body: JSON.stringify({ model }) });
for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 4000)); const s = await (await fetch(B + '/api/state')).json(); const c = s.canaries.at(-1); if (s.canaries.length > before && c?.done) { console.log(model, c.score, c.passed ? 'PASS' : 'FAIL', 'baseline', c.baseline); for (const r of c.results) console.log(' ', r.ok ? 'ok ' : 'NO ', r.id, r.seconds + 's', r.detail); break; } }
b.kill();
