// Offline unit test of the Wing Inspector trust rules.
import { scorecard, gate } from '../src/inspector.mjs';
const cfg = { overrides: {} };
let t = 1000;
const job = (kind, verdict, rounds = 1) => ({ model: 'gpt-6-luna', kind, created: t++, rounds: Array(rounds).fill({}), review: { verdict, score: verdict === 'approve' ? 5 : 2 }, check: { ok: true } });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const jobs = [
  ...Array(6).fill(0).map(() => job('search', 'approve')),                         // 6/6 first try -> trusted
  ...[job('tests', 'approve'), job('tests', 'reject'), job('tests', 'reject'), job('tests', 'reject'), job('tests', 'approve', 2)], // 2/5 approved -> benched
  ...[job('docs', 'approve'), job('docs', 'approve', 2), job('docs', 'approve', 2), job('docs', 'approve'), job('docs', 'approve')], // 3/5 first, 5/5 approved -> watch
  job('data', 'approve'),                                                           // n<5 -> new
];
let card = scorecard(jobs, [], {}, cfg);
const st = (k) => card.rows.find((r) => r.kind === k)?.status;
ok(st('search') === 'trusted', 'search trusted (' + st('search') + ')');
ok(st('tests') === 'benched', 'tests benched (' + st('tests') + ')');
ok(st('docs') === 'watch', 'docs on watch (' + st('docs') + ')');
ok(st('data') === 'new', 'data new (' + st('data') + ')');
ok(!gate(card, 'gpt-6-luna', 'tests').allowed, 'gate refuses benched pair');
ok(gate(card, 'gpt-6-luna', 'search').allowed, 'gate allows trusted pair');
ok(gate(card, 'gpt-6-luna', 'feature').allowed, 'gate allows unseen kind');
// canary fail benches the model for all kinds
card = scorecard(jobs, [{ model: 'gpt-6-luna', done: true, passed: false, ts: t++, score: '3/6' }], {}, cfg);
ok(st('search') === 'benched' && !gate(card, 'gpt-6-luna', 'feature').allowed, 'failed canary benches every kind, even unseen ones');
// a canary that could not run (the worker app failed before the model answered) is no verdict
card = scorecard(jobs, [{ model: 'gpt-6-luna', done: true, passed: false, broken: true, ts: t++, score: '0/6' }], {}, cfg);
ok(gate(card, 'gpt-6-luna', 'feature').allowed && st('search') !== 'benched', 'a canary that could not run does not bench the model');
// canary pass after -> reset -> probation
const resets = { 'gpt-6-luna:tests': t++ };
card = scorecard(jobs, [{ model: 'gpt-6-luna', done: true, passed: false, ts: 1 }, { model: 'gpt-6-luna', done: true, passed: true, ts: t++ }], { resets }, cfg);
ok(st('tests') === 'probation' && gate(card, 'gpt-6-luna', 'tests').allowed, 'after passed re-exam: probation and allowed (' + st('tests') + ')');
// manual override
card = scorecard(jobs, [], {}, { overrides: { 'gpt-6-luna:tests': 'watch' } });
ok(st('tests') === 'watch', 'user override wins');
