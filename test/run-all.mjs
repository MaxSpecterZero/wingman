// Runs the whole test suite. Offline by default (no model is called, nothing is spent).
//   node test/run-all.mjs            offline tests (what CI runs on Windows, macOS and Linux)
//   node test/run-all.mjs --live     also the tests that call real Codex models (needs `codex login`)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const LIVE = process.argv.includes('--live');
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const TESTS = [
  { file: 't5-scorecard.mjs', about: 'Inspector trust levels and the gate' },
  { file: 't6-snapshot.mjs', about: 'file snapshots and diffs' },
  { file: 't3-mcp.mjs', about: 'MCP server over stdio (13 tools)' },
  { file: 't7-optional.mjs', about: 'off by default, hooks, idle stop' },
  { file: 't8-switch.mjs', about: 'per-chat on/off switch' },
  { file: 't9-providers.mjs', about: 'OpenAI-compatible providers, roles, fallbacks, squads, consensus, recipes (mock endpoint)' },
  { file: 't10-cli.mjs', about: 'CLI, completions and platform helpers' },
  { file: 't11-models.mjs', about: 'model picker catalogue, role checks, Claude Code worker (fake CLI)' },
  { file: 't12-discover.mjs', about: 'newest-model discovery, upgrades, auto-upgrade (fake Codex cache + gateway)' },
  { file: 't14-claude-app.mjs', about: 'Claude app and Claude Code CLI as two separate engines (find, pick, route, run)' },
  { file: 't15-host-lead.mjs', about: '"This chat" as the lead: host markers, expired sign-in, squads and lead jobs, MCP presence' },
  { file: 't13-full-ability.mjs', about: 'workers at full ability: own effort, web search, skills, no small caps; outward features stay off' },
  { file: 't1-runner.mjs', about: 'Codex runner', live: true },
  { file: 't2-broker.mjs', about: 'broker with real Codex jobs', live: true },
  { file: 't4-canary.mjs', about: 'canary exam on a real model', live: true },
];

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wingman-test-'));
const results = [];
for (const t of TESTS) {
  if (only.length && !only.some((o) => t.file.startsWith(o))) continue;
  if (t.live && !LIVE) { results.push({ ...t, status: 'skip' }); continue; }
  const t0 = Date.now();
  console.log(`\n━━ ${t.file}  ${t.about}`);
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, t.file), path.join(root, t.file.replace('.mjs', ''))], { stdio: 'inherit', timeout: 10 * 60e3, windowsHide: true });
  results.push({ ...t, status: r.status === 0 ? 'pass' : 'fail', s: ((Date.now() - t0) / 1000).toFixed(1) });
}
fs.rmSync(root, { recursive: true, force: true });

console.log('\n━━ summary');
for (const r of results) console.log(`${r.status === 'pass' ? 'PASS' : r.status === 'skip' ? 'skip' : 'FAIL'}  ${r.file.padEnd(18)} ${r.s ? r.s + 's' : '(needs --live)'}`);
const failed = results.filter((r) => r.status === 'fail');
console.log(failed.length ? `\n${failed.length} failed` : '\nall passed');
process.exit(failed.length ? 1 : 0);
