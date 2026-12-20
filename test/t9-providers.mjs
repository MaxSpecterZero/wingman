// OpenAI-compatible providers, roles, fallbacks, squads, consensus and git recipes, end to end,
// against a local mock endpoint (no real model is called, nothing is spent).
// Usage: node test/t9-providers.mjs <testDataDir>
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const DATA = path.resolve(process.argv[2] || path.join(import.meta.dirname, '.data-t9'));
fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
const PORT = 4793, MOCK = 4794, B = `http://127.0.0.1:${PORT}`;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- mock OpenAI-compatible server ----
const calls = [];
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== 'Bearer sk-test-123') return send(401, { error: { message: 'bad key' } });
    if (req.method === 'GET' && req.url === '/v1/models') return send(200, { data: [{ id: 'mock-big' }, { id: 'mock-mid' }, { id: 'mock-small' }, { id: 'mock-broken' }] });
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return send(404, { error: { message: 'no route' } });
    const p = JSON.parse(body); calls.push(p.model);
    if (p.model === 'mock-broken') return send(403, { error: { message: 'model disabled for this key' } });
    const usage = { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 };
    const reply = (content, tool_calls) => send(200, { id: 'x', model: p.model, choices: [{ index: 0, message: { role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) }, finish_reason: tool_calls ? 'tool_calls' : 'stop' }], usage });
    const sys = p.messages.find((m) => m.role === 'system')?.content || '';
    const user = p.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    const usedTools = p.messages.some((m) => m.role === 'tool');
    if (p.tools && !usedTools) return reply('', [{ id: 'call_1', type: 'function', function: { name: 'list_dir', arguments: JSON.stringify({ path: '.' }) } }]);
    if (/"subtasks"/.test(sys)) {
      return reply(JSON.stringify({ plan: 'three parts by weight', subtasks: [
        { title: 'Design the API', brief: 'Read the folder and describe the API shape in detail for the team.', importance: 'high', kind: 'review', write: false },
        { title: 'Write the handler', brief: 'Read the folder and describe how the handler would be written.', importance: 'mid', kind: 'refactor', write: false },
        { title: 'List the files', brief: 'List every file in the folder with a one-line purpose each.', importance: 'low', kind: 'search', write: false },
      ] }));
    }
    if (/Reply with the single word/.test(user)) return reply('ready');
    if (/JSON schema/.test(sys)) return reply(/"subject"/.test(sys) ? JSON.stringify({ subject: 'chore: add a.txt', body: '- add the first file' }) : '{"ok": true}');
    return reply(`answer from ${p.model}: the folder has a.txt`);
  });
});
await new Promise((r) => mock.listen(MOCK, '127.0.0.1', r));

// ---- broker on its own data dir ----
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({
  port: PORT, canaryDaily: false, dailyUsdCap: 5,
  roles: { lead: 'mock:mock-big', mid: 'mock:mock-mid', light: 'mock:mock-small' },
  prices: { 'mock:mock-big': { in: 10, out: 30 }, 'mock:mock-mid': { in: 1, out: 2 }, 'mock:mock-small': { in: 0.1, out: 0.2 } },
}));
const broker = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'broker.mjs')], { env: { ...process.env, WINGMAN_DATA: DATA }, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
for (let i = 0; i < 60; i++) { try { if ((await fetch(B + '/health')).ok) break; } catch { /* not up yet */ } await sleep(250); }
const TOKEN = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
const api = async (method, p, body) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', 'x-wingman-token': TOKEN, 'x-wingman-session': 'cli' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const waitJob = async (id, ms = 60e3) => { const t = Date.now(); for (;;) { const { json } = await api('GET', '/api/jobs/' + id); if (!['queued', 'running', 'checking'].includes(json.job?.status) || Date.now() - t > ms) return json; await sleep(400); } };

const work = path.join(DATA, 'proj'); fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, 'a.txt'), 'alpha\n');

try {
  // providers
  const add = await api('POST', '/api/providers', { id: 'mock', label: 'Mock gateway', baseUrl: `http://127.0.0.1:${MOCK}/v1`, apiKey: 'sk-test-123', models: [] });
  ok(add.status === 200, 'custom OpenAI-compatible provider saved');
  const list = await api('GET', '/api/providers');
  const raw = JSON.stringify(list.json);
  ok(list.json.providers.some((p) => p.id === 'mock' && p.hasKey) && !raw.includes('sk-test-123'), 'provider listed with a key, and the key itself is never sent out');
  ok(Object.keys(list.json.presets).length >= 10 && list.json.presets.deepseek && list.json.presets.openrouter && list.json.presets.ollama, `presets ready (${Object.keys(list.json.presets).length}, incl. DeepSeek, OpenRouter, Ollama)`);
  const noTok = await fetch(B + '/api/providers');
  ok(noTok.status === 403, 'provider list needs the token');
  const models = await api('GET', '/api/providers/mock/models');
  ok(models.json.models?.includes('mock-big'), 'models fetched from the endpoint: ' + (models.json.models || []).join(', '));
  const test = await api('POST', '/api/providers/mock/test', { model: 'mock-small' });
  ok(test.json.ok === true, 'connection test passes: ' + JSON.stringify(test.json).slice(0, 120));
  const keyFile = 'secrets.json';
  ok(keyFile && fs.readFileSync(path.join(DATA, keyFile), 'utf8').includes('sk-test-123'), `key kept in a private local file (${keyFile})`);

  // a job on an API worker: tool loop, cost in USD
  const j = await api('POST', '/api/jobs', { brief: 'List the files in this folder and say what each one is for.', kind: 'search', cwd: work, session: 'cli' });
  ok(j.status === 200 && j.json.tier === 'light' && j.json.model === 'mock:mock-small', `auto routing: search → light → ${j.json.model}`);
  const jr = await waitJob(j.json.id);
  ok(jr.job.status === 'done', 'API job finished and waits for review: ' + jr.job.status);
  ok(jr.events.some((e) => /list_dir|ls \./.test(e.text)), 'worker used its tools (list_dir)');
  ok(jr.job.usd > 0, `cost counted in USD: $${jr.job.usd}`);
  const rv = await api('POST', `/api/jobs/${j.json.id}/review`, { verdict: 'approve', audited: true, scores: { correct: 5, complete: 5, followed_brief: 5 }, reason: 'test: read the answer' });
  ok(rv.status === 200, 'review accepted' + (rv.status === 200 ? '' : ': ' + JSON.stringify(rv.json)));

  // role by tier and by exact model
  const lead = await api('POST', '/api/jobs', { brief: 'Review this folder for problems and list each one with a fix.', kind: 'review', cwd: work, session: 'cli' });
  ok(lead.json.tier === 'lead' && lead.json.model === 'mock:mock-big', 'review kind goes to the lead model');
  await waitJob(lead.json.id);

  // fallback: the primary is refused, the job moves on
  await api('POST', '/api/config', { roles: { lead: 'mock:mock-big', mid: 'mock:mock-broken', light: 'mock:mock-small' }, fallbacks: { mid: ['mock:mock-mid'] } });
  const fb = await api('POST', '/api/jobs', { brief: 'Describe how the files in this folder would be refactored.', kind: 'refactor', cwd: work, session: 'cli' });
  const fbr = await waitJob(fb.json.id);
  ok(fbr.job.model === 'mock:mock-mid' && fbr.job.notes.some((n) => /fallback/.test(n)), `fallback used when the primary failed: ${fbr.job.model}`);
  await api('POST', '/api/config', { roles: { lead: 'mock:mock-big', mid: 'mock:mock-mid', light: 'mock:mock-small' }, fallbacks: { mid: [] } });

  // routing table change
  const rt = await api('POST', '/api/config', { routing: { search: 'mid' } });
  const rj = await api('POST', '/api/jobs', { brief: 'Search the folder for the word alpha and report where it is.', kind: 'search', cwd: work, session: 'cli' });
  ok(rt.status === 200 && rj.json.tier === 'mid', 'routing table moves search jobs to mid');
  await waitJob(rj.json.id);

  // squad: lead plans, parts go out by importance, lead verifies
  const sq = await api('POST', '/api/squads', { task: 'Add a tiny HTTP API to this folder with a handler and docs.', cwd: work, verify: true, session: 'cli' });
  ok(sq.status === 200 && sq.json.id?.startsWith('s'), 'squad launched ' + sq.json.id);
  let s;
  for (let i = 0; i < 150; i++) { s = (await api('GET', '/api/state')).json.squads.find((x) => x.id === sq.json.id); if (['done', 'failed'].includes(s?.status)) break; await sleep(400); }
  ok(s?.status === 'done', 'squad finished: ' + s?.status + (s?.notes?.length ? ' ' + s.notes.join('; ') : ''));
  const parts = (s?.jobsInfo || []).filter((x) => x.importance);
  const by = Object.fromEntries(parts.map((x) => [x.importance, x.model]));
  ok(by.high === 'mock:mock-big' && by.mid === 'mock:mock-mid' && by.low === 'mock:mock-small', `important part → lead, middle → mid, simple → light (${JSON.stringify(by)})`);
  ok((s?.jobsInfo || []).length === parts.length + 2, 'plus one planning job and one verifying job');

  // consensus
  const cs = await api('POST', '/api/consensus', { question: 'Which file is in the folder?', models: ['mock:mock-big', 'light'], session: 'cli' });
  ok(cs.json.answers?.length === 2 && cs.json.answers.every((a) => a.ok && /answer from/.test(a.text)), 'two models answered independently');

  // git views and a git recipe
  try {
    execFileSync('git', ['init', '-q'], { cwd: work }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'], { cwd: work });
    const g = await api('GET', `/api/git?cwd=${encodeURIComponent(work)}&cmd=status`);
    ok(g.status === 200 && /a\.txt/.test(g.json.text || ''), 'git status view works');
    const bad = await api('GET', `/api/git?cwd=${encodeURIComponent(work)}&cmd=push`);
    ok(bad.status >= 400, 'git views are read-only (no push)');
    const rc = await api('POST', '/api/recipes/commit-message', { cwd: work, session: 'cli' });
    ok(rc.status === 200 && rc.json.tier === 'light', 'commit-message recipe runs on the light role');
    const rcr = await waitJob(rc.json.id);
    ok(['done', 'approved'].includes(rcr.job.status), 'recipe job finished: ' + rcr.job.status + (rcr.job.check?.failed?.length ? ' ' + rcr.job.check.failed.join('; ') : ''));
  } catch (e) { console.log('SKIP git checks: ' + e.message); }

  // spend
  const st = (await api('GET', '/api/state')).json;
  ok(st.usdToday > 0 && st.creditsToday === 0, `API spend counted separately from Codex credits ($${st.usdToday.toFixed(4)})`);
  ok(calls.includes('mock-big') && calls.includes('mock-mid') && calls.includes('mock-small'), 'all three roles called the endpoint');

  // delete
  const del = await api('POST', '/api/providers/mock/delete', {});
  ok(del.status === 200 && !(await api('GET', '/api/providers')).json.providers.some((p) => p.id === 'mock'), 'provider removed');
} finally {
  broker.kill(); mock.close();
}
