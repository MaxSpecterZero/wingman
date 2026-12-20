// Workers act like normal chats: own reasoning effort, web search, skills, no tiny caps. Only outward-reaching features stay off.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-t13-'));
const codexHome = path.join(tmp, 'codex'); fs.mkdirSync(codexHome);
const data = path.join(tmp, 'data'); fs.mkdirSync(data);
process.env.CODEX_HOME = codexHome;
process.env.WINGMAN_DATA = data;
// a 2.1 config with the old fixed effort map and step cap
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ port: 4790, effort: { luna: 'medium', terra: 'medium', sol: 'medium', astra: 'high' }, apiMaxSteps: 60 }));

const { resolveEffort, LOCKED_FEATURES } = await import('../src/codex.mjs');
const { loadConfig } = await import('../src/config.mjs');

console.log('effort');
ok(resolveEffort('auto') === null, 'auto with no Codex config: no override, the model uses its own default');
fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model = "x"\nmodel_reasoning_effort = "xhigh"\n');
ok(resolveEffort('auto') === 'xhigh', "auto = the effort set in the user's own Codex config");
ok(resolveEffort(undefined) === 'xhigh', 'no effort given = same as auto');
ok(resolveEffort('high') === 'high', 'an explicit effort still wins');

console.log('config');
const cfg = loadConfig();
ok(JSON.stringify(cfg.effort) === '{}', 'old 2.1 effort map (mid/light capped at medium) is dropped');
ok(cfg.roleEffort.lead === 'high' && cfg.roleEffort.mid === 'auto' && cfg.roleEffort.light === 'auto', 'lead thinks hard, mid and light think as in a normal chat');
ok(cfg.apiMaxSteps === 0, 'API workers have no step cap (job timeout and spend caps still apply)');
const onDisk = JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8'));
ok(!('effort' in onDisk) && !('apiMaxSteps' in onDisk) && onDisk.port === 4790, 'the old caps are removed from config.json too; other settings kept');

console.log('features');
for (const f of ['image_generation', 'multi_agent', 'goals']) ok(!LOCKED_FEATURES.includes(f), `${f} is no longer switched off`);
for (const f of ['plugins', 'apps', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser']) ok(LOCKED_FEATURES.includes(f), `${f} stays off (acts outside the job folder)`);
const codexSrc = fs.readFileSync(new URL('../src/codex.mjs', import.meta.url), 'utf8');
ok(!/web_search="disabled"/.test(codexSrc), 'Codex workers keep web search');
ok(!/'medium'\}"/.test(codexSrc), 'no hidden medium effort fallback');
const agentSrc = fs.readFileSync(new URL('../src/agent.mjs', import.meta.url), 'utf8');
ok(!/temperature:\s*0\.2/.test(agentSrc), 'API workers use the provider default temperature');
ok(!/maxTokens = 4000/.test(agentSrc), 'plain answers are not cut at 4000 tokens');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
