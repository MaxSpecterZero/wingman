// Model picker catalogue, role checks and the Claude Code worker, end to end, against a fake `claude` CLI
// (no real model is called, nothing is spent).
// Usage: node test/t11-models.mjs <testDataDir>
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DATA = path.resolve(process.argv[2] || path.join(import.meta.dirname, '.data-t11'));
fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
const PORT = 4797, B = `http://127.0.0.1:${PORT}`;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- fake Claude Code CLI: `auth status` and `-p --output-format stream-json` ----
const FAKE = path.join(DATA, 'fake-claude.mjs'), LOG = path.join(DATA, 'claude-calls.jsonl'), SIGNED = path.join(DATA, 'signed-in');
fs.writeFileSync(FAKE, `import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: fs.existsSync(${JSON.stringify(SIGNED)}), authMethod: 'claude.ai' })); process.exit(0); }
let prompt = ''; process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ args, cwd: process.cwd(), claudecode: process.env.CLAUDECODE || null, worker: process.env.WINGMAN_WORKER || null, prompt: prompt.slice(0, 200) }) + '\\n');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  const model = args[args.indexOf('--model') + 1];
  out({ type: 'system', subtype: 'init', session_id: 'sess-fake-1', model, tools: ['Read', 'Write'] });
  if (!fs.existsSync(${JSON.stringify(SIGNED)})) { out({ type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate: OAuth session expired', total_cost_usd: 0, usage: {}, session_id: 'sess-fake-1' }); return; }
  const write = args.includes('acceptEdits');
  if (write) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Write', input: { file_path: 'hello.txt', content: 'hi\\n' } }] } });
    fs.writeFileSync('hello.txt', 'hi\\n');
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'File created' }] } });
  }
  out({ type: 'assistant', message: { content: [{ type: 'text', text: write ? 'Created hello.txt' : 'The folder has a.txt' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: write ? 'Created hello.txt' : 'The folder has a.txt', total_cost_usd: 0.0123, usage: { input_tokens: 100, cache_read_input_tokens: 400, cache_creation_input_tokens: 0, output_tokens: 50 }, session_id: 'sess-fake-1' });
});
`);

fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: PORT, canaryDaily: false, dailyUsdCap: 5, roles: { lead: 'codex:gpt-6.2-sol', mid: 'codex:gpt-6-luna', light: 'codex:gpt-6-luna' } }));
const broker = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'broker.mjs')], { env: { ...process.env, WINGMAN_DATA: DATA, WINGMAN_CLAUDE: FAKE, CLAUDECODE: '1' }, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
for (let i = 0; i < 120; i++) { try { if ((await fetch(B + '/health')).ok) break; } catch { /* not up yet */ } await sleep(250); }
const TOKEN = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
const api = async (method, p, body) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', 'x-wingman-token': TOKEN, 'x-wingman-session': 'cli' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const waitJob = async (id, ms = 60e3) => { const t = Date.now(); for (;;) { const { json } = await api('GET', '/api/jobs/' + id); if (!['queued', 'running', 'checking'].includes(json.job?.status) || Date.now() - t > ms) return json; await sleep(300); } };
const work = path.join(DATA, 'proj'); fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, 'a.txt'), 'alpha\n');

try {
  // catalogue
  let cat = (await api('GET', '/api/models?fresh=1')).json;
  const g = (id) => cat.groups?.find((x) => x.id === id);
  ok(g('codex') && g('claude') && cat.groups.length > 10, `catalogue lists Codex, Claude Code and ${cat.groups?.length - 2} providers or presets`);
  ok(g('claude')?.state === 'signin', 'signed-out Claude Code shows "signin": ' + g('claude')?.state);
  ok(g('claude')?.models.some((m) => m.ref === 'claude:sonnet') && g('claude').models.some((m) => m.ref === 'claude:opus'), 'Claude models offered as claude:opus / claude:sonnet');
  ok(g('openai')?.kind === 'preset' && g('openai').models.some((m) => /^openai:gpt-/.test(m.ref)) && g('openai').baseUrl, 'OpenAI (GPT by API key) offered as a preset with its URL');
  ok(g('anthropic')?.kind === 'preset' && g('anthropic').models.some((m) => /^anthropic:claude-/.test(m.ref)), 'Anthropic (Claude by API key) offered as a preset');
  ok(g('ollama')?.noKey === true, 'local Ollama needs no key');
  const noTok = await fetch(B + '/api/models');
  ok(noTok.status === 403, 'catalogue needs the token');

  // role checks: the "lead" bug, empty, unknown providers
  for (const bad of ['lead', 'auto', '', 'nosuch:model', 'claude:']) {
    const r = await api('POST', '/api/config', { roles: { lead: bad } });
    ok(r.status === 400, `role "${bad}" refused: ${r.json.error || r.status}`);
  }
  const cfgNow = await (await fetch(B + '/api/state')).json();
  ok(cfgNow.cfg?.roles?.lead === 'codex:gpt-6.2-sol', 'refused values leave the role as it was');
  const set = await api('POST', '/api/config', { roles: { lead: 'claude:opus', mid: 'codex:gpt-6-luna', light: 'codex:gpt-6-luna' }, fallbacks: { lead: ['codex:gpt-6.2-sol', 'claude:opus', 'codex:gpt-6.2-sol'] } });
  ok(set.status === 200 && set.json.cfg.roles.lead === 'claude:opus', 'Claude Code accepted as the lead model');
  ok(JSON.stringify(set.json.cfg.fallbacks.lead) === '["codex:gpt-6.2-sol"]', 'fallbacks: duplicates and the primary itself dropped: ' + JSON.stringify(set.json.cfg.fallbacks.lead));
  const gw = await api('POST', '/api/providers', { id: 'mygw', preset: 'custom', label: 'Team gateway', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-gw', models: ['m1'] });
  ok(gw.status === 200, 'custom gateway saved');
  const gwr = await api('POST', '/api/config', { fallbacks: { mid: ['mygw:m1'] } });
  ok(gwr.status === 200 && gwr.json.cfg.fallbacks.mid[0] === 'mygw:m1', 'a saved gateway model can be a fallback');
  cat = (await api('GET', '/api/models')).json;
  ok(g('mygw')?.state === 'ready' && g('mygw').models[0].ref === 'mygw:m1', 'saved gateway shows in the catalogue as ready');
  const rsv = await api('POST', '/api/providers', { id: 'claude', baseUrl: 'https://x.example/v1' });
  ok(rsv.status === 400, 'provider id "claude" is reserved for the Claude Code worker');
  const lim = await api('POST', '/api/config', { maxParallelClaude: 3 });
  ok(lim.status === 200 && lim.json.cfg.maxParallelClaude === 3, 'Claude Code workers-at-once limit saved');

  // a signed-out Claude job fails with a clear reason
  const so = await api('POST', '/api/jobs', { brief: 'Describe the files in this folder in one line each.', model: 'claude:sonnet', cwd: work, session: 'cli' });
  const sor = so.status === 200 ? await waitJob(so.json.id) : { job: {} };
  ok(so.status !== 200 || sor.job.status === 'failed' || /sign|auth/i.test(JSON.stringify(sor.job.notes || [])), `signed-out Claude job does not pretend to succeed: ${so.status} ${sor.job.status || so.json.error}`);

  // sign in, then a read-only and a write job
  fs.writeFileSync(SIGNED, '1');
  await sleep(200);
  cat = (await api('GET', '/api/models?fresh=1')).json;
  if (g('claude')?.state !== 'ready') { await sleep(61e3); cat = (await api('GET', '/api/models?fresh=1')).json; }
  ok(g('claude')?.state === 'ready', 'after sign-in Claude Code shows ready');
  const r1 = await api('POST', '/api/jobs', { brief: 'Describe the files in this folder in one line each.', model: 'claude:sonnet', cwd: work, session: 'cli' });
  ok(r1.status === 200 && r1.json.model === 'claude:sonnet', 'job sent to claude:sonnet: ' + (r1.json.model || r1.json.error));
  const j1 = await waitJob(r1.json.id);
  ok(j1.job.status === 'done', 'Claude Code job finished: ' + j1.job.status + ' ' + JSON.stringify(j1.job.notes || []).slice(0, 160));
  ok(/a\.txt/.test(j1.job.result?.text || j1.job.answer || JSON.stringify(j1.events || [])), 'its answer came back');
  const st1 = await (await fetch(B + '/api/state')).json();
  ok(j1.job.usd > 0 && !(st1.usdToday > 0), `Claude job shows its cost ($${j1.job.usd}) but it stays out of the API dollar cap (today: $${st1.usdToday})`);
  const calls = fs.readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const c1 = calls.at(-1);
  ok(c1.args.includes('-p') && c1.args.join(' ').includes('--output-format stream-json') && c1.args.includes('--strict-mcp-config'), 'CLI run in print mode with stream-json and no outside MCP servers');
  ok(c1.args.join(' ').includes('--setting-sources user,project,local'), "the user's own Claude setup (CLAUDE.md, skills, settings) loads as in a normal chat");
  ok(c1.args.join(' ').includes('--tools Read,Grep,Glob,WebSearch,WebFetch,Skill,TodoWrite') && c1.args.join(' ').includes('--permission-mode default') && !c1.args.join(' ').includes('Edit'), 'read-only job: read + knowledge tools (web search, skills), no editing');
  ok(c1.args.join(' ').includes('--allowedTools WebSearch,WebFetch,Skill,TodoWrite') && !/allowedTools [^-]*Bash/.test(c1.args.join(' ')), 'knowledge tools pre-allowed, Bash not allowed in a read-only job');
  ok(c1.claudecode === null && c1.worker === '1', 'worker env: CLAUDECODE removed, WINGMAN_WORKER set');
  ok(fs.realpathSync(c1.cwd) === fs.realpathSync(work), 'runs in the job folder'); // realpath: macOS /var is a link to /private/var

  const r2 = await api('POST', '/api/jobs', { brief: 'Create hello.txt containing the word hi.', model: 'claude:haiku', cwd: work, sandbox: 'workspace-write', kind: 'boilerplate', session: 'cli' });
  const j2 = await waitJob(r2.json.id);
  ok(j2.job.status === 'done' && fs.existsSync(path.join(work, 'hello.txt')), 'write job edited the folder: ' + j2.job.status);
  const c2 = fs.readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  ok(c2.args.includes('acceptEdits') && c2.args.join(' ').includes('Write'), 'write job gets edit tools with acceptEdits');
  ok((j2.events || []).some((e) => /hello\.txt/.test(e.text || '')), 'file change shown in the job events');

  // consensus with a Claude seat
  const cs = await api('POST', '/api/consensus', { question: 'Which file is in the folder?', models: ['claude:sonnet'], cwd: work, session: 'cli' });
  ok(cs.status === 200, 'consensus accepts claude:sonnet' + (cs.status === 200 ? '' : ': ' + JSON.stringify(cs.json)));

  // state exposes the Claude worker for the dashboard
  const st = await (await fetch(B + '/api/state')).json();
  ok(st.claude?.installed === true && st.claude?.loggedIn === true, '/api/state reports Claude Code: ' + JSON.stringify(st.claude));
} finally {
  broker.kill();
}
