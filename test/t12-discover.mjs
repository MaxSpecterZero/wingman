// Model discovery end to end: a fake Codex CLI model cache and a fake OpenAI-compatible gateway whose model list
// changes. Checks the first run (a baseline, nothing "new"), new models, newer-version upgrades, auto-upgrade, a
// source going down, that account fields from the Codex cache never leak, and the CLI. Offline; nothing is spent.
// Usage: node test/t12-discover.mjs <testDataDir>
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const DATA = path.resolve(process.argv[2] || path.join(import.meta.dirname, '.data-t12'));
fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
const PORT = 4799, GW = 4798, B = `http://127.0.0.1:${PORT}`;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// unit: "is there a newer version?"
const { newerThan } = await import(new URL('../src/discover.mjs', import.meta.url));
for (const [cur, cands, want] of [
  ['gpt-6.2-sol', ['gpt-6.3-sol', 'gpt-6.2-astra'], 'gpt-6.3-sol'], ['gpt-6-luna', ['gpt-6.1-luna', 'gpt-5.6-luna'], 'gpt-6.1-luna'],
  ['claude-opus-5-5', ['claude-opus-6', 'claude-sonnet-6'], 'claude-opus-6'], ['sonnet', ['claude-sonnet-6'], null],
  ['claude-sonnet-4-20250514', ['claude-sonnet-4-5-20250929'], 'claude-sonnet-4-5-20250929'], ['deepseek-chat', ['deepseek-reasoner'], null],
  ['llama-3.3-8b-instant', ['llama-3.3-70b-versatile'], null], ['qwen/qwen3-coder', ['qwen/qwen4-coder'], 'qwen/qwen4-coder'],
  ['gemini-2.5-pro', ['gemini-3-pro-preview', 'gemini-2.5-flash'], null],
]) ok(newerThan(cur, cands) === want, `newer than ${cur}: ${newerThan(cur, cands)}`);

// fake Codex home with the CLI's model cache (incl. account fields that must never be read out)
const CODEX = path.join(DATA, 'codex-home'); fs.mkdirSync(CODEX);
const SECRET_ID = 'acct-identity-must-not-leak-1234';
const cache = (models) => fs.writeFileSync(path.join(CODEX, 'models_cache.json'), JSON.stringify({ fetched_at: new Date().toISOString(), etag: 'W/"etag-must-not-leak"', identity: SECRET_ID, models }));
const cm = (slug, priority, extra = {}) => ({ slug, display_name: slug.toUpperCase(), description: 'model ' + slug, visibility: 'list', supported_in_api: true, priority, ...extra });
cache([cm('gpt-6.2-sol', 2), cm('gpt-6-luna', 5), cm('codex-internal', 9, { visibility: 'hide' })]);

// fake gateway: GET /v1/models
let gwModels = ['m-1.0', 'other-2'];
const gw = http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer sk-test') { res.writeHead(401); return res.end('{}'); }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: gwModels.map((id) => ({ id, object: 'model' })) }));
}).listen(GW, '127.0.0.1');

fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: PORT, canaryDaily: false, modelCheckHours: 0, roles: { lead: 'codex:gpt-6.2-sol', mid: 'codex:gpt-6-luna', light: 'codex:gpt-6-luna' } }));
const env = { ...process.env, WINGMAN_DATA: DATA, CODEX_HOME: CODEX, WINGMAN_CLAUDE: path.join(DATA, 'no-claude.mjs') };
delete env.ANTHROPIC_API_KEY;
const broker = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'broker.mjs')], { env, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
for (let i = 0; i < 120; i++) { try { if ((await fetch(B + '/health')).ok) break; } catch { /* not up yet */ } await sleep(250); }
const TOKEN = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
const api = async (method, p, body) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', 'x-wingman-token': TOKEN, 'x-wingman-session': 'cli' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = {}; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
};
const grp = (cat, id) => cat.groups.find((g) => g.id === id);

try {
  ok((await api('POST', '/api/providers', { id: 'fake', preset: 'custom', label: 'Fake gateway', baseUrl: `http://127.0.0.1:${GW}/v1`, apiKey: 'sk-test', models: ['m-1.0'] })).status === 200, 'gateway saved');
  ok((await api('POST', '/api/config', { roles: { mid: 'fake:m-1.0' } })).status === 200, 'mid uses the gateway');

  // first check: a baseline
  let r = await api('POST', '/api/models/refresh');
  let d = r.json.discovery;
  ok(r.status === 200 && d.sources.codex?.ok && d.sources.codex.count === 2, 'Codex list read from the CLI cache, hidden models left out: ' + JSON.stringify(d.sources.codex));
  ok(d.sources.fake?.ok && d.sources.fake.count === 2, 'gateway list fetched: ' + JSON.stringify(d.sources.fake));
  ok(d.sources.claude?.ok && /aliases/.test(d.sources.claude.from), 'Claude without an API key: aliases, which always run the newest');
  ok(JSON.stringify(grp(r.json, 'codex').models.map((m) => m.id)) === '["gpt-6.2-sol","gpt-6-luna"]', 'Codex picker follows the plan\'s own list and order');
  ok(d.newCount === 0 && d.upgrades.length === 0, 'first run is a baseline: nothing new, no upgrades');
  ok(!r.text.includes(SECRET_ID) && !r.text.includes('etag-must-not-leak'), 'Codex account fields never leave the cache file');
  ok(grp(r.json, 'fake').more.some((m) => m.id === 'other-2'), 'models the gateway offers beyond the saved ones are searchable');

  // new models appear
  cache([cm('gpt-6.3-sol', 1), cm('gpt-6.2-sol', 2), cm('gpt-6-luna', 5)]);
  gwModels = ['m-1.0', 'm-1.1', 'other-2'];
  r = await api('POST', '/api/models/refresh'); d = r.json.discovery;
  ok(d.newCount === 2, 'two new models marked: ' + d.newCount);
  ok(grp(r.json, 'codex').models.find((m) => m.id === 'gpt-6.3-sol')?.isNew === true, 'gpt-6.3-sol marked New in the picker');
  const up = (from) => d.upgrades.find((u) => u.from === from);
  ok(up('codex:gpt-6.2-sol')?.to === 'codex:gpt-6.3-sol' && up('codex:gpt-6.2-sol').role === 'lead', 'lead: newer Codex version offered');
  ok(up('fake:m-1.0')?.to === 'fake:m-1.1' && up('fake:m-1.0').role === 'mid', 'mid: newer gateway version offered');
  ok(!d.upgrades.some((u) => u.from === 'codex:gpt-6-luna'), 'no upgrade invented for gpt-6-luna');

  // switch one
  r = await api('POST', '/api/models/upgrade', { from: 'codex:gpt-6.2-sol', to: 'codex:gpt-6.3-sol', role: 'lead', index: -1 });
  ok(r.status === 200 && r.json.cfg.roles.lead === 'codex:gpt-6.3-sol' && r.json.cfg.roles.mid === 'fake:m-1.0', 'switching lead changes only lead');
  ok((await api('POST', '/api/models/upgrade', { from: 'codex:gpt-6.2-sol', role: 'lead', index: -1 })).status === 409, 'the same upgrade again is refused');

  // auto-upgrade
  await api('POST', '/api/config', { fallbacks: { light: ['fake:m-1.0'] }, autoUpgrade: true });
  r = await api('POST', '/api/models/refresh'); d = r.json.discovery;
  const st = (await api('GET', '/api/state')).json.cfg;
  ok(st.roles.mid === 'fake:m-1.1' && st.fallbacks.light[0] === 'fake:m-1.1' && d.upgrades.length === 0, 'auto-upgrade moved the role and the fallback: ' + JSON.stringify({ mid: st.roles.mid, fb: st.fallbacks.light }));
  ok(st.autoUpgrade === true && st.modelCheckHours === 0, 'settings saved: autoUpgrade, modelCheckHours');

  // a source goes down: keep what it had
  gw.close();
  r = await api('POST', '/api/models/refresh'); d = r.json.discovery;
  ok(d.sources.fake?.ok === false && d.sources.fake.error, 'gateway down: reported, not fatal: ' + d.sources.fake?.error?.slice(0, 60));
  ok(grp(r.json, 'fake').more.some((m) => m.id === 'm-1.1'), 'its last list is kept');
  const seenFile = fs.readFileSync(path.join(DATA, 'models-seen.json'), 'utf8');
  ok(!seenFile.includes(SECRET_ID) && !seenFile.includes('sk-test'), 'saved model list holds no account ids or keys');

  // CLI
  const cli = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'wingman.mjs'), 'models', 'check'], { env, encoding: 'utf8', timeout: 60e3, windowsHide: true });
  ok(cli.status === 0 && /codex/.test(cli.stdout) && /every role already uses the newest version/.test(cli.stdout), 'wingman models check: ' + (cli.stdout || cli.stderr).replace(/\x1b\[[\d;]*m/g, '').split('\n').filter(Boolean).slice(0, 2).join(' | '));
  const bad = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'wingman.mjs'), 'models', 'nope'], { env, encoding: 'utf8', timeout: 30e3, windowsHide: true });
  ok(bad.status !== 0, 'unknown models subcommand fails clearly');
} finally {
  broker.kill(); try { gw.close(); } catch { /* */ }
}
