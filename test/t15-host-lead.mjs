// "This chat" as the lead. The Claude app (or Claude Code) keeps its own sign-in to itself, so the chat that uses
// Wingman is the lead and Claude workers use one shared sign-in. Checks: harmless host markers only, an expired saved
// sign-in is told apart from "never signed in", the lead role can be the chat, squads and lead jobs behave, and the MCP
// server tells the app that the chat is there. Fake binaries only: no model is called, nothing is spent.
// Usage: node test/t15-host-lead.mjs <testDataDir>
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DATA = path.resolve(process.argv[2] || path.join(import.meta.dirname, '.data-t15'));
fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
const PORT = 4787, B = `http://127.0.0.1:${PORT}`;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. host markers: which app runs the chat, never a secret ----
const { hostInfo, isHostRef, HOST_REF } = await import('../src/host.mjs');
const fakeEnv = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_DESKTOP_APP_VERSION: '9.9.9', CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH: '1', CLAUDE_CODE_ACCOUNT_UUID: 'secret-account-id', CLAUDE_CODE_OAUTH_TOKEN: 'secret-token' };
const h = hostInfo(fakeEnv);
ok(h && h.kind === 'app' && h.appVersion === '9.9.9' && h.ownLogin === true && h.entry === 'claude-desktop', 'a chat in the Claude app is seen as the app, with its own login');
ok(!JSON.stringify(h).includes('secret'), 'no account id or token ever leaves the chat');
ok(hostInfo({ CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' }).kind === 'cli', 'Claude Code in a terminal is seen as cli');
ok(hostInfo({ ...fakeEnv, WINGMAN_WORKER: '1' }) === null && hostInfo({}) === null, 'workers and plain shells are not hosts');
ok(isHostRef('host:chat') && isHostRef('host') && !isHostRef('claude:opus') && HOST_REF === 'host:chat', 'host:chat is the ref for "This chat"');

// ---- 2. an expired saved sign-in is told apart from "never signed in" ----
const fakeClaude = (name, loggedIn) => {
  const f = path.join(DATA, `fake-${name}.mjs`);
  fs.writeFileSync(f, `const args = process.argv.slice(2);
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: ${loggedIn}, authMethod: ${loggedIn ? "'claude.ai'" : "'none'"} })); process.exit(0); }
let p = ''; process.stdin.on('data', (c) => { p += c; });
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  out({ type: 'system', subtype: 'init', session_id: 'sess-${name}' });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'done by ${name}', total_cost_usd: 0.001, usage: { input_tokens: 5, output_tokens: 5 }, session_id: 'sess-${name}' });
});
`);
  return f;
};
const OUT = fakeClaude('signed-out', false), IN = fakeClaude('signed-in', true);
const CFGDIR = path.join(DATA, 'claude-home'); fs.mkdirSync(CFGDIR, { recursive: true });
process.env.CLAUDE_CONFIG_DIR = CFGDIR; process.env.WINGMAN_CLAUDE = OUT; process.env.WINGMAN_CLAUDE_APP = OUT;
const cl = await import('../src/claude.mjs');
await cl.refreshClaudeAuth('cli');
ok(cl.claudeState('cli').loggedIn === false && cl.claudeState('cli').expired === false, 'no saved sign-in: "needs a sign-in", not "expired"');
ok(/one sign-in/.test(cl.claudeNotReady('cli')), 'plain reason for workers: one sign-in');
fs.writeFileSync(path.join(CFGDIR, '.credentials.json'), '{}');
ok(cl.claudeState('cli').expired === true && /expired/.test(cl.claudeNotReady('cli')), 'saved sign-in that no longer works: "expired"');
await cl.refreshClaudeAuth('app');
ok(/keeps its own login/.test(cl.claudeNotReady('app')) || /expired/.test(cl.claudeNotReady('app')), 'app engine explains the app keeps its login to itself');
const srcClaude = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'claude.mjs'), 'utf8');
ok(!/readFileSync\([^)]*credentials/.test(srcClaude), 'the sign-in file is only checked for, never read');

// ---- 3. the broker with the chat as lead ----
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: PORT, canaryDaily: false, roles: { lead: 'codex:gpt-6.2-sol', mid: 'claude:sonnet', light: 'claude:haiku' }, fallbacks: { lead: [], mid: [], light: [] } }));
const env = { ...process.env, WINGMAN_DATA: DATA, WINGMAN_CLAUDE: IN, WINGMAN_CLAUDE_APP: IN };
for (const k of Object.keys(env)) if (/^CLAUDE_CODE_|^CLAUDECODE$/.test(k)) delete env[k];
const broker = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'broker.mjs')], { env, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
for (let i = 0; i < 120; i++) { try { if ((await fetch(B + '/health')).ok) break; } catch { /* not up yet */ } await sleep(250); }
const TOKEN = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
const api = async (method, p, body, sess = 'cli') => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', 'x-wingman-token': TOKEN, ...(sess ? { 'x-wingman-session': sess } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const work = path.join(DATA, 'proj'); fs.mkdirSync(work, { recursive: true }); fs.writeFileSync(path.join(work, 'a.txt'), 'alpha\n');
await sleep(1500); // first sign-in check

try {
  let r = await api('POST', '/api/config', { roles: { lead: 'host:chat' } });
  ok(r.status === 200 && r.json.cfg.roles.lead === 'host:chat', 'Lead can be "This chat"');
  r = await api('POST', '/api/config', { roles: { mid: 'host:chat' } });
  ok(r.status === 400 && /only be the lead/.test(r.json.error), '"This chat" is refused for mid and light');
  r = await api('POST', '/api/config', { fallbacks: { lead: ['host'] } });
  ok(r.status === 400, '"This chat" is refused as a fallback');

  const cat = (await api('GET', '/api/models')).json;
  ok(cat.groups[0].id === 'host' && cat.groups[0].models[0].ref === 'host:chat' && cat.groups[0].state === 'ready', 'model picker lists "This chat" first, ready');

  // presence: a hook-less POST from the chat, no opt-in
  let st = (await api('GET', '/api/state')).json;
  ok(st.host && st.host.live === 0, 'no chat seen yet');
  r = await api('POST', '/api/host', { session: 'chat-quiet', host: { kind: 'app', appVersion: '9.9.9', ownLogin: true } }, null);
  st = (await api('GET', '/api/state')).json;
  ok(st.host.live === 1 && st.host.app === true && st.host.appVersion === '9.9.9', 'the app sees the Claude app chat as the signed-in lead');
  const chats = (await (await fetch(B + '/api/chats')).json()).chats || [];
  ok(!chats.some((c) => c.id === 'chat-quiet' && c.on), 'being seen does not switch Wingman on in that chat');

  // squads from the chat: the chat plans, keeps the high parts and checks the result
  r = await api('POST', '/api/squads', { cwd: work, task: 'Add a feature with tests' }, 'chat-1');
  ok(r.status === 400 && /Plan the task yourself/.test(r.json.error), 'a task alone is sent back: the chat plans it');
  r = await api('POST', '/api/squads', { cwd: work, verify: true, subtasks: [
    { title: 'Core change', brief: 'Change the core module carefully and explain the design.', importance: 'high', kind: 'code' },
    { title: 'List files', brief: 'List the files in this folder and say what each holds.', importance: 'low', kind: 'search' },
  ] }, 'chat-1');
  ok(r.status === 200 && r.json.lead === 'host' && (r.json.for_you || r.json.forYou || []).some((t) => t.title === 'Core change'), 'high-importance part comes back to the chat');
  const sid = r.json.id;
  let sq; for (let i = 0; i < 120; i++) { sq = (await api('GET', '/api/state')).json.squads.find((s) => s.id === sid); if (sq?.status === 'done' || sq?.status === 'failed') break; await sleep(300); }
  ok(sq?.status === 'done' && sq.jobsInfo.some((j) => j.title === 'List files' && j.model === 'claude:haiku'), 'the low part ran on light (claude:haiku)');
  ok(!sq.verifier && sq.notes.some((n) => /final check: yours/.test(n)), 'no lead-model check: the final check is the chat\'s');

  // lead jobs: fallbacks, or "do it yourself"
  r = await api('POST', '/api/jobs', { cwd: work, tier: 'lead', kind: 'review', brief: 'Review the design of the core module in this folder.' }, 'chat-1');
  ok(r.status === 409 && /lead is the Claude chat/.test(r.json.error) && /Do the step yourself/.test(r.json.error), 'lead job with no fallback: the chat keeps it');
  await api('POST', '/api/config', { fallbacks: { lead: ['claude:opus'] } });
  r = await api('POST', '/api/jobs', { cwd: work, tier: 'lead', kind: 'review', brief: 'Review the design of the core module in this folder.' }, 'chat-1');
  ok(r.status === 200 && /claude:opus/.test(r.json.model || r.json.job?.model || JSON.stringify(r.json)), 'lead job with a fallback goes to it');

  // from the app (no chat): a fallback plans
  r = await api('POST', '/api/squads', { cwd: work, task: 'Add a feature with tests' }, 'app');
  ok(r.status === 200 && r.json.lead === 'model', 'from the app, the lead fallback plans the task');
  r = await api('POST', '/api/canary', { model: 'host:chat' });
  ok(r.status === 400, 'no exam for "This chat"');

  // the MCP server tells the broker the chat is there
  const mcp = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'mcp.mjs')], { env: { ...env, CLAUDE_CODE_SESSION_ID: 'chat-mcp', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_DESKTOP_APP_VERSION: '9.9.10' }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
  for (let i = 0; i < 20; i++) { st = (await api('GET', '/api/state')).json; if (st.host.live >= 2) break; await sleep(200); }
  ok(st.host.live >= 2 && st.host.appVersion === '9.9.10', 'the MCP server reports its chat as the lead when it starts');
  mcp.kill();
} finally {
  broker.kill();
  await sleep(300);
}
