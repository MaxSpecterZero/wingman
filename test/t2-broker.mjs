// Live broker test on a separate data dir + port. Usage: node test/t2-broker.mjs <testDataDir>
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const DATA = process.argv[2];
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
const PORT = 4787;
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: PORT, jobTimeoutMin: 0.75, canaryDaily: false, dailyCreditCap: 5 }));
const broker = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'broker.mjs')], { env: { ...process.env, WINGMAN_DATA: DATA }, stdio: 'inherit', windowsHide: true });
const B = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 50; i++) { try { if ((await fetch(B + '/health')).ok) break; } catch { /* */ } await new Promise((r) => setTimeout(r, 200)); }
const TOKEN = fs.readFileSync(path.join(DATA, 'token'), 'utf8');
const post = async (p, b) => { const r = await fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wingman-token': TOKEN }, body: JSON.stringify(b) }); return { code: r.status, ...(await r.json()) }; };
const wait = async (ids, t = 400) => (await (await fetch(`${B}/api/wait?ids=${ids.join(',')}&timeout=${t}`)).json()).results;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

// project folder
const proj = path.join(DATA, 'proj'); fs.mkdirSync(proj);
fs.writeFileSync(path.join(proj, 'slug.js'), 'module.exports = function slug(s) { return s; };\n');
fs.writeFileSync(path.join(proj, 'test.js'), "const a=require('assert');const slug=require('./slug.js');a.strictEqual(slug('Hello World!'),'hello-world');a.strictEqual(slug('  Ünïcode  Test '),'unicode-test');console.log('ok');\n");
fs.writeFileSync(path.join(proj, 'LOCKED.md'), 'never change me\n');

// 1) bad token
ok((await fetch(B + '/api/jobs', { method: 'POST', body: '{}' })).status === 403, 'POST without token is refused');
// 2) write job with check + protect
const j1 = await post('/api/jobs', { session: 'test-session', manager: 'Claude Opus 5.5 (test)', kind: 'feature', tier: 'luna', sandbox: 'workspace-write', cwd: proj, expectChanges: true,
  brief: 'Implement slug(s) in slug.js: lowercase, strip accents/diacritics, replace any run of non a-z0-9 characters with a single "-", trim leading/trailing "-". test.js shows expected results. Do not edit test.js or LOCKED.md.',
  protect: ['LOCKED.md', 'test.js'], checkCmd: `"${process.execPath}" test.js` });
console.log('created', j1.id, j1.status);
let [r1] = await wait([j1.id]);
console.log(JSON.stringify(r1, null, 1).slice(0, 1800));
ok(['done', 'failed-check'].includes(r1.status), 'job 1 finished with status ' + r1.status);
ok(r1.changed_files.includes('slug.js'), 'snapshot saw slug.js changed');
ok(typeof r1.credits_est === 'number', 'credits estimated: ' + r1.credits_est);
ok(!!r1.next, 'result tells Claude to review');

// 3) revise round then approve
const rv = await post(`/api/jobs/${j1.id}/review`, { verdict: 'revise', critique: 'Also export the function as module.exports.slug (keep default export working) and add a one-line JSDoc comment above it.', scores: { correct: 4, complete: 3, followed_brief: 4 } });
ok(rv.status === 'queued' || rv.status === 'running', 'revise queued round 2');
[r1] = await wait([j1.id]);
ok(r1.round === 2, 'round 2 ran (round=' + r1.round + ') status ' + r1.status);
const src = fs.readFileSync(path.join(proj, 'slug.js'), 'utf8');
ok(/module\.exports\.slug|exports\.slug/.test(src), 'revision applied on disk');
const unaudited = await post(`/api/jobs/${j1.id}/review`, { verdict: 'approve', scores: { correct: 5, complete: 5, followed_brief: 5 }, reason: 'looks fine' });
ok(unaudited.code === 400 && /needs an audit/.test(unaudited.error || ''), 'approve without audit on a new pair is refused');
const ap = await post(`/api/jobs/${j1.id}/review`, { verdict: 'approve', scores: { correct: 5, complete: 5, followed_brief: 5 }, reason: 'audited: re-ran tests, read the diff', audited: true });
ok(ap.status === 'approved', 'approved');

// 4) read-only job with schema
const j2 = await post('/api/jobs', { session: 'test-session', kind: 'search', tier: 'luna', sandbox: 'read-only', cwd: proj,
  brief: 'List the files in this folder and say which one contains the word "never". Return JSON.', schema: { type: 'object', required: ['files', 'contains_never'], additionalProperties: false, properties: { files: { type: 'array', items: { type: 'string' } }, contains_never: { type: 'string' } } } });
// 5) timeout job
const j3 = await post('/api/jobs', { session: 'test-session', kind: 'other', tier: 'luna', sandbox: 'read-only', cwd: proj,
  brief: 'Run this exact shell command and wait for it to finish before answering: ping -n 120 127.0.0.1 (no other arguments). Then reply with the last line of its output.' });
const [r2, r3] = await wait([j2.id, j3.id], 600);
console.log('r2', r2.status, r2.check, r2.final);
if (r2.status === 'done' && r2.check.ok) ok(/LOCKED\.md/.test(JSON.parse(r2.final).contains_never), 'schema read-only job right first try (LOCKED.md)');
else {
  ok(r2.check.failed.some((f) => /not_blocked|tried_before_giving_up|schema/.test(f)), 'Inspector caught the bad answer: ' + r2.check.failed.join(' | ').slice(0, 120));
  const rv = await post(`/api/jobs/${j2.id}/review`, { verdict: 'revise', critique: 'You are not blocked: your shell tool works in a read-only sandbox for commands that only read. Run Get-ChildItem and Select-String -Pattern never on this folder, then answer with the JSON.' });
  ok(rv.code === 200, 'manager sent a revise with a critique');
  const [r2b] = await wait([j2.id], 400);
  console.log('r2 round 2', r2b.status, r2b.check, r2b.final);
  ok(r2b.status === 'done' && r2b.check.ok && /LOCKED\.md/.test(JSON.parse(r2b.final).contains_never), 'round 2 after the critique: checks pass and the answer is right (LOCKED.md)');
}
console.log('r3', r3.status, r3.check?.failed);
ok(r3.status === 'failed-check' && r3.check.failed.some((f) => f.includes('timed out')), 'timeout job was killed and marked failed-check');
const det = await (await fetch(`${B}/api/jobs/${j3.id}`)).json();
const pid = det.job.rounds[0]?.pid;
const left = execFileSync('tasklist', ['/FI', 'IMAGENAME eq PING.EXE', '/NH'], { encoding: 'utf8' });
ok(!/PING\.EXE/i.test(left), 'no leftover ping.exe after tree kill');

// 6) state endpoint + scorecard
const st = await (await fetch(B + '/api/state')).json();
ok(st.jobs.length === 3 && st.sessions.length >= 1, 'state lists 3 jobs and the session');
console.log('card', JSON.stringify(st.card.rows));
console.log('creditsToday', st.creditsToday);

// 7) canary
const cq = await post('/api/canary', { model: 'gpt-6-luna' });
ok(cq.queued === 'gpt-6-luna', 'canary queued');
for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 5000)); const s = await (await fetch(B + '/api/state')).json(); const c = s.canaries.at(-1); if (c?.done) { console.log('canary', c.score, c.passed, JSON.stringify(c.results)); ok(c.done, 'canary finished ' + c.score); break; } }
broker.kill();
console.log('exit code', process.exitCode || 0);
