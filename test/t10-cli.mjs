// The wingman CLI and the platform helpers on this OS (Windows, macOS or Linux). No model is called.
// Usage: node test/t10-cli.mjs <testDataDir>
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DATA = path.resolve(process.argv[2] || path.join(import.meta.dirname, '.data-t10'));
fs.rmSync(DATA, { recursive: true, force: true }); fs.mkdirSync(DATA, { recursive: true });
fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ port: 4795, canaryDaily: false, idleMin: 2 }));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const BIN = path.join(import.meta.dirname, '..', 'bin', 'wingman.mjs');
const env = { ...process.env, WINGMAN_DATA: DATA, NO_COLOR: '1', FORCE_COLOR: '0' };
const cli = (...args) => {
  try { return { code: 0, out: execFileSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', windowsHide: true, timeout: 60e3, stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }; }
};

const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'));
const { OS, which, shellHint } = await import('../src/platform.mjs');
ok(['windows', 'macos', 'linux'].includes(OS), `platform detected: ${OS}`);
ok(!!which('git'), 'which() finds git on PATH: ' + which('git'));
ok(typeof shellHint() === 'string', 'shell hint: ' + shellHint());

const v = cli('--version');
ok(v.code === 0 && v.out.trim() === pkg.version, `--version prints ${pkg.version}`);
const h = cli('help');
ok(h.code === 0 && ['run', 'squad', 'ask', 'providers', 'route', 'review', 'commit', 'doctor'].every((w) => h.out.includes(w)), 'help lists the main commands and git shortcuts');
for (const sh of ['bash', 'zsh', 'fish', 'powershell']) {
  const c = cli('completion', sh);
  ok(c.code === 0 && c.out.length > 200 && c.out.includes('wingman'), `completion script for ${sh} (${c.out.length} chars)`);
}
const bad = cli('no-such-command');
ok(bad.code !== 0, 'an unknown command fails with a non-zero exit');

try {
  const st = cli('start');
  ok(st.code === 0 && /4795/.test(st.out), 'start brings the broker up on its own port');
  const r = cli('route', '--json');
  const routes = JSON.parse(r.out);
  ok(routes.roles?.lead && routes.roles?.mid && routes.roles?.light, 'route --json shows lead, mid and light');
  const set = cli('route', 'light', 'deepseek:deepseek-chat', '--fallback', 'codex:gpt-6-luna');
  ok(set.code === 0 && /deepseek:deepseek-chat/.test(set.out) && /gpt-6-luna/.test(set.out), 'route light <model> --fallback <model> sets both');
  const k = cli('route', 'kind', 'docs', 'mid');
  ok(k.code === 0 && JSON.parse(cli('route', '--json').out).routing.docs === 'mid', 'route kind docs mid moves a task kind');
  const cfg = cli('config', 'jobTimeoutMin', '12');
  ok(cfg.code === 0 && JSON.parse(cli('config', 'jobTimeoutMin').out) === 12, 'config <key> <value> saves and reads back');
  const e0 = JSON.parse(cli('effort', '--json').out);
  ok(e0.lead === 'high' && e0.mid === 'auto' && e0.light === 'auto', 'effort: lead high, mid and light as in your own Codex');
  const e1 = cli('effort', 'light', 'xhigh');
  ok(e1.code === 0 && /light\s+xhigh/.test(e1.out), 'effort light xhigh saves');
  ok(cli('effort', 'light', 'turbo').code !== 0, 'an unknown effort level is refused');
  ok(cli('effort', 'boss', 'high').code !== 0, 'an unknown role is refused');
  const p = cli('providers', 'list', '--json');
  const plist = JSON.parse(p.out);
  ok(Array.isArray(plist) && plist.some((x) => x.id === 'codex'), 'providers list --json includes the Codex login');
  const add = cli('providers', 'add', 'local', '--base-url', 'http://127.0.0.1:9/v1', '--models', 'tiny', '--no-key');
  ok(/saved local/.test(add.out), 'providers add saves a custom OpenAI-compatible endpoint');
  ok(JSON.parse(cli('providers', 'list', '--json').out).some((x) => x.id === 'local'), 'the new provider is listed');
  const rm = cli('providers', 'rm', 'local');
  ok(rm.code === 0 && !JSON.parse(cli('providers', 'list', '--json').out).some((x) => x.id === 'local'), 'providers rm removes it');
  const doc = cli('doctor');
  ok(/node \d+/.test(doc.out) && /data folder/.test(doc.out) && /broker running/.test(doc.out), 'doctor checks node, data folder and broker');
  const s = cli('status', '--json');
  ok(s.code === 0 && JSON.parse(s.out).health?.version === pkg.version, 'status --json reports the running version');
} finally {
  const stop = cli('stop');
  ok(stop.code === 0, 'stop shuts the broker down');
}
