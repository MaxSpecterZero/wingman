// The two Claude engines stay separate: the Claude Code CLI ('claude:') and the Claude Code built into the Claude desktop
// app ('claudeapp:'). Finding the app's copy on disk, then the catalogue, routing and jobs end to end against two fake
// binaries (no real model is called, nothing is spent).
// Usage: node test/t14-claude-app.mjs <testDataDir>
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DATA = path.resolve(process.argv[2] || path.join(import.meta.dirname, '.data-t14'));
fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
const PORT = 4786, B = `http://127.0.0.1:${PORT}`;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BIN = process.platform === 'win32' ? 'claude.exe' : 'claude';

// ---- 1. finding the app's copy: <app data>/claude-code/<version>/<build>/claude ----
const APPDATA = path.join(DATA, 'Claude');
const put = (v, b, withBin = true) => { const d = path.join(APPDATA, 'claude-code', v, b); fs.mkdirSync(d, { recursive: true }); if (withBin) fs.writeFileSync(path.join(d, BIN), 'x'); };
put('90.0.9', 'aaaaaaaaaaaa'); put('90.0.10', 'bbbbbbbbbbbb'); put('90.1.0', 'cccccccccccc', false);
fs.writeFileSync(path.join(APPDATA, 'claude-code', '.predownloaded'), '');
process.env.WINGMAN_CLAUDE_APP_DATA = APPDATA;
delete process.env.WINGMAN_CLAUDE_APP;
const cl = await import('../src/claude.mjs');
const found = cl.findClaudeApp();
ok(found && found.version === '90.0.10' && found.exe.endsWith(path.join('90.0.10', 'bbbbbbbbbbbb', BIN)), 'newest version by number (90.0.10 beats 90.0.9), folders without the program skipped: ' + found?.version);
ok(cl.claudeAppDataDirs().includes(APPDATA), 'app data folder found');
ok(cl.CLAUDE_SOURCES.cli.provider === 'claude' && cl.CLAUDE_SOURCES.app.provider === 'claudeapp' && cl.sourceOf('claudeapp') === 'app' && cl.sourceOf('claude') === 'cli', 'two engines: claude: = CLI, claudeapp: = Claude app');
ok(cl.claudeState('app').version === '90.0.10' && cl.claudeState('app').appFound === true, 'app engine state shows its own Claude Code version');
const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'claude.mjs'), 'utf8');
ok(/Application Support', 'Claude'/.test(src) && /XDG_CONFIG_HOME/.test(src) && /LocalCache/.test(src), 'looks in the macOS, Linux and Windows (incl. Store install) app folders');

// ---- 2. end to end with two fake binaries ----
const fake = (name) => {
  const f = path.join(DATA, `fake-${name}.mjs`), log = path.join(DATA, `${name}-calls.jsonl`);
  fs.writeFileSync(f, `import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0); }
let prompt = ''; process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args }) + '\\n');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  out({ type: 'system', subtype: 'init', session_id: 'sess-${name}' });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'answered by ${name}', total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 }, session_id: 'sess-${name}' });
});
`);
  return { f, log };
};
const CLI = fake('cli'), APP = fake('app');
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: PORT, canaryDaily: false, roles: { lead: 'codex:gpt-6.2-sol', mid: 'codex:gpt-6-luna', light: 'codex:gpt-6-luna' } }));
const broker = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'broker.mjs')], { env: { ...process.env, WINGMAN_DATA: DATA, WINGMAN_CLAUDE: CLI.f, WINGMAN_CLAUDE_APP: APP.f }, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
for (let i = 0; i < 120; i++) { try { if ((await fetch(B + '/health')).ok) break; } catch { /* not up yet */ } await sleep(250); }
const TOKEN = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
const api = async (method, p, body) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', 'x-wingman-token': TOKEN, 'x-wingman-session': 'cli' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const waitJob = async (id, ms = 60e3) => { const t = Date.now(); for (;;) { const { json } = await api('GET', '/api/jobs/' + id); if (!['queued', 'running', 'checking'].includes(json.job?.status) || Date.now() - t > ms) return json; await sleep(300); } };
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : []);
const work = path.join(DATA, 'proj'); fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, 'a.txt'), 'alpha\n');

try {
  const cat = (await api('GET', '/api/models?fresh=1')).json;
  const g = (id) => cat.groups?.find((x) => x.id === id);
  ok(g('claude')?.label === 'Claude Code CLI' && g('claudeapp')?.label === 'Claude app', 'picker shows two separate groups: Claude Code CLI and Claude app');
  ok(g('claudeapp')?.kind === 'engine' && g('claudeapp').engine === 'app' && g('claude').engine === 'cli', 'both are built-in engines, each with its own engine id');
  ok(g('claudeapp')?.models.some((m) => m.ref === 'claudeapp:opus') && g('claudeapp').models.some((m) => m.ref === 'claudeapp:sonnet') && !g('claudeapp').models.some((m) => m.ref.startsWith('claude:')), 'Claude app models are claudeapp:opus / claudeapp:sonnet, never mixed with claude:');
  ok(g('claudeapp')?.state === 'ready' && g('claude')?.state === 'ready', 'both ready when signed in');

  const set = await api('POST', '/api/config', { roles: { lead: 'claudeapp:opus', mid: 'claude:sonnet', light: 'codex:gpt-6-luna' }, fallbacks: { lead: ['claude:opus'] } });
  ok(set.status === 200 && set.json.cfg.roles.lead === 'claudeapp:opus', 'a role can use the Claude app engine: ' + (set.json.cfg?.roles?.lead || JSON.stringify(set.json)));
  const rsv = await api('POST', '/api/providers', { id: 'claudeapp', baseUrl: 'https://x.example/v1' });
  ok(rsv.status === 400, '"claudeapp" cannot be taken by a custom provider');

  const r1 = await api('POST', '/api/jobs', { brief: 'Say which file is here.', model: 'claudeapp:sonnet', cwd: work, session: 'cli' });
  const j1 = await waitJob(r1.json.id);
  ok(j1.job.status === 'done' && lines(APP.log).length === 1 && lines(CLI.log).length === 0, 'claudeapp: job ran on the app\'s Claude Code only: ' + j1.job.status);
  const r2 = await api('POST', '/api/jobs', { brief: 'Say which file is here.', model: 'claude:sonnet', cwd: work, session: 'cli' });
  const j2 = await waitJob(r2.json.id);
  ok(j2.job.status === 'done' && lines(CLI.log).length === 1 && lines(APP.log).length === 1, 'claude: job ran on the CLI only: ' + j2.job.status);
  ok(JSON.parse(lines(APP.log)[0]).args.includes('--strict-mcp-config'), 'the app engine gets the same safety rails (no outside MCP connectors)');

  const st = await (await fetch(B + '/api/state')).json();
  ok(st.claude?.installed && st.claudeApp?.installed && st.claudeApp.path === APP.f && st.claude.path === CLI.f, '/api/state reports both engines separately');
  const crew = Object.values(st.sessions?.find((s) => s.id === 'cli')?.crew || {});
  ok(crew.includes('Claude app') && crew.includes('Claude Code CLI'), 'the crew names each engine: ' + crew.join(', '));
  const st2 = await (await fetch(B + '/api/state')).json();
  ok(!(st2.usdToday > 0), 'Claude app jobs stay out of the API dollar cap, like the CLI');
} finally {
  broker.kill();
}
