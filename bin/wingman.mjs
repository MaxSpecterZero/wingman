#!/usr/bin/env node
// wingman — command line for the Wingman broker. Zero dependencies. Run `wingman help`.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync, spawnSync } from 'node:child_process';
import { DATA_DIR, ROOT_DIR, VERSION, KINDS, ROLES, loadConfig } from '../src/config.mjs';
import { OS, openAppWindow, openUrl, which } from '../src/platform.mjs';
import { BASE, api, health, ensureBroker } from '../src/client.mjs';

const argv = process.argv.slice(2);
const [cmd = 'help', ...rest] = argv;

// ---------- tiny arg parser: positionals + --flag value / --flag ----------
function parse(args, bools = []) {
  const o = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) { const [k, v] = a.slice(2).split('='); if (v !== undefined) o[k] = v; else if (bools.includes(k) || i + 1 >= args.length || args[i + 1].startsWith('--')) o[k] = true; else o[k] = args[++i]; }
    else if (/^-[a-z]$/.test(a)) { const map = { w: 'wait', j: 'json', f: 'follow', y: 'yes' }; o[map[a[1]] || a[1]] = true; }
    else o._.push(a);
  }
  return o;
}

// ---------- colour (off for pipes and NO_COLOR) ----------
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (n) => (s) => (tty ? `\x1b[${n}m${s}\x1b[0m` : String(s));
const amber = c('38;5;215'), cyan = c('38;5;80'), dim = c('2'), bold = c('1'), red = c('31'), green = c('32'), yellow = c('33');
const STATUS = { approved: green, done: yellow, 'failed-check': red, failed: red, lost: red, rejected: red, running: cyan, checking: cyan, queued: dim, cancelled: dim };
const st = (s) => (STATUS[s] || ((x) => x))(s);
const out = (o, json) => { if (json) console.log(JSON.stringify(o, null, 2)); };
const die = (m) => { console.error(red('✗ ') + m); process.exit(1); };
const money = (j) => (j.costUnit === 'usd' ? (j.usd != null ? '$' + j.usd.toFixed(4) : '$?') : (j.credits != null ? j.credits.toFixed(3) + ' cr' : '-'));
const LOGO = `${amber('  ▲')}  ${bold('Wingman')} ${dim(VERSION)}\n${cyan(' ▲ ▲')} ${dim('worker AIs under your lead AI')}`;

function gitRoot(dir = process.cwd()) { try { return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { return null; } }
async function readSecret(prompt) {
  if (!process.stdin.isTTY) { let s = ''; for await (const ch of process.stdin) s += ch; return s.trim(); }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(prompt)) rl.output.write(s); else rl.output.write(s.replace(/[^\r\n]/g, '•')); };
    rl.question(prompt, (a) => { rl.close(); process.stdout.write('\n'); resolve(a.trim()); });
  });
}

async function waitJobs(ids, json) {
  let res;
  for (;;) {
    res = (await api('GET', `/api/wait?ids=${ids.join(',')}&timeout=600`, null, { timeoutMs: 620e3 })).results;
    if (res.every((r) => !['queued', 'running', 'checking'].includes(r.status))) break;
    if (!json) process.stderr.write(dim(`  … still working (${res.map((r) => r.lastEvent || r.status).join(' | ').slice(0, 100)})\n`));
  }
  return res;
}
function printResult(r) {
  console.log(`${bold(r.id)} ${st(r.status)} ${dim(`${r.tier || ''} · ${r.model} · ${r.seconds ?? '?'}s · ${r.usd_est != null ? '$' + r.usd_est : (r.credits_est ?? '-') + ' cr'}`)}`);
  if (r.check && !r.check.ok) console.log(red('  checks failed: ') + r.check.failed.join('; '));
  if (r.check?.warnings?.length) console.log(yellow('  warnings: ') + r.check.warnings.join('; '));
  if (r.changed_files?.length) console.log(dim('  changed: ') + r.changed_files.join(', '));
  if (r.patch) console.log(dim('  patch: ') + r.apply_with);
  if (r.final) console.log('\n' + r.final.trim() + '\n');
}
function findings(final) {
  try {
    const f = JSON.parse(final);
    if (!Array.isArray(f.findings)) return null;
    const SEV = { critical: red, high: red, medium: yellow, low: dim };
    return `${f.summary}\n\n` + (f.findings.length ? f.findings.map((x) => `${(SEV[x.severity] || dim)(x.severity.toUpperCase().padEnd(8))} ${bold(`${x.file}:${x.line}`)}\n         ${x.issue}\n         ${green('fix:')} ${x.fix}`).join('\n') : green('No findings.'));
  } catch { return null; }
}

// ---------- commands ----------
const HELP = `${LOGO}

${bold('Usage')}  wingman <command> [options]

${amber('Broker & app')}
  start | stop | status            run / stop the local broker, show what it is doing
  app                              open the Wingman app window (dashboard)
  open [page]                      open the dashboard in your browser (deck, jobs, squads, providers, routing, inspector, git)
  doctor                           check node, git, gh, Codex, providers, data folder, port
  logs [-f]                        broker log (follow with -f)

${amber('Models')}
  providers                        list providers (keys never shown)
  providers add <preset|id> [--base-url URL] [--key-env VAR] [--models a,b] [--label L]
                                   presets: openai deepseek openrouter anthropic gemini groq mistral xai together
                                   fireworks moonshot qwen ollama lmstudio vllm litellm custom (asks for the key, hidden)
  providers test <id> [model]      list models + 1-token call
  providers models <id>            models the endpoint offers
  providers rm <id>
  models [--all]                   every model you can pick (Codex, Claude Code, your providers), and if it can run now
  models check                     ask Codex, Claude and each connected API for their newest models now
  models upgrade [--all]           move roles to newer versions found (asks first; --all skips asking)
  models auto on|off               switch to newer versions by itself when they appear
  claude                           the two Claude engines: Claude Code CLI and the Claude app
  claude login [--app]             open a terminal to sign in (one sign-in covers both)
  effort                           how hard each role thinks (auto = as in your own Codex)
  effort <lead|mid|light> <level>  auto, low, medium, high, xhigh, max
  route                            show who does what (lead / mid / light + fallbacks + kind → role)
  route <lead|mid|light> <provider:model> [--fallback a,b]
  route kind <kind> <role>         e.g. route kind tests light
  config [key] [value]             read / change settings (dailyUsdCap, maxParallel, squadLead …)

${amber('Work')}
  run "<brief>" [--kind K] [--tier lead|mid|light|auto] [--model p:m] [--write] [--isolate] [--check "npm test"] [-w]
  squad "<task>" [--lead model|claude] [--verify] [-w]      lead plans, mid/light build
  ask "<question>" [--models lead,mid,deepseek:deepseek-reasoner] [--files a.js,b.js]   side-by-side answers
  jobs [--all]  ·  job <id>  ·  wait <id…>  ·  cancel <id>
  approve <id> [reason]  ·  reject <id> [reason]  ·  revise <id> "<critique>"
  canary [role|provider:model]     run the exam now

${amber('Git & GitHub shortcuts')} ${dim('(run inside a repo; each is a checked worker job)')}
  review [--base origin/main]      bug-hunt review of staged / uncommitted / branch changes
  commit [--yes]                   write a commit message for what is staged (--yes commits with it)
  pr [--base main] [--create]      PR title + description (--create opens it with gh)
  changelog [--base v1.2.0]        Keep-a-Changelog section since the last tag
  tests                            add tests for the change (isolated worktree, returns a patch)
  audit                            security audit
  ci [run-id]                      explain the latest failed GitHub Actions run
  explain [path]                   plain-language tour of a file / folder / repo
  docs                             bring README / docs up to date (isolated)
  git [status|log|branches|diffstat|stash|remotes|tags|contributors|prs|issues|runs|repo]

${amber('Setup')}
  install [--client claude|claude-desktop|cursor|windsurf|gemini|codex|all] [--off] [--no-app]
  completion bash|zsh|fish|powershell
  version

${dim(`Data: ${DATA_DIR} · Dashboard: ${BASE}/ · -j/--json prints raw JSON`)}`;

const RECIPE_CMDS = { review: 'review-diff', commit: 'commit-message', pr: 'pr-summary', changelog: 'changelog', tests: 'write-tests', audit: 'security-audit', ci: 'explain-ci', explain: 'explain-code', docs: 'docs' };

async function main() {
  const o = parse(rest, ['wait', 'json', 'write', 'isolate', 'verify', 'yes', 'all', 'off', 'follow', 'create', 'no-app']);
  const J = !!o.json;
  switch (cmd) {
    case 'help': case '--help': case '-h': console.log(HELP); return;
    case 'version': case '--version': case '-v': console.log(VERSION); return;
    case 'install': { const { install } = await import('../src/install.mjs'); install(rest); return; }

    case 'start': await ensureBroker(); console.log(green('●') + ` broker up · ${BASE}/`); return;
    case 'stop': {
      try { const pid = Number(fs.readFileSync(path.join(DATA_DIR, 'broker.pid'), 'utf8')); process.kill(pid); fs.rmSync(path.join(DATA_DIR, 'broker.pid'), { force: true }); console.log(dim('broker stopped')); }
      catch { console.log(dim('broker was not running')); }
      return;
    }
    case 'status': {
      const h = await health();
      if (!h) { console.log(dim('○ broker not running (it starts on first use; `wingman start` to start it now)')); return; }
      const s = await api('GET', '/api/state');
      if (J) return out({ health: h, roles: s.cfg.roles, running: s.running, queued: s.queued, creditsToday: s.creditsToday, usdToday: s.usdToday, alerts: s.alerts.slice(-5) }, true);
      console.log(LOGO + '\n');
      console.log(`${green('●')} broker pid ${h.pid} · ${OS} · ${s.running} running · ${s.queued} queued`);
      console.log(`  spend today: Codex ${s.creditsToday.toFixed(2)} / ${s.cfg.dailyCreditCap} cr · API $${(s.usdToday || 0).toFixed(3)} / $${s.cfg.dailyUsdCap}`);
      for (const r of ROLES) console.log(`  ${(r === 'lead' ? amber : cyan)(r.padEnd(5))} ${s.cfg.roles[r]}${s.cfg.fallbacks[r]?.length ? dim(' → ' + s.cfg.fallbacks[r].join(' → ')) : ''}`);
      const live = s.jobs.filter((j) => ['queued', 'running', 'checking'].includes(j.status));
      if (live.length) { console.log(''); for (const j of live) console.log(`  ${st(j.status)} ${j.id} ${j.title.slice(0, 60)} ${dim(j.model)}`); }
      for (const a of s.alerts.slice(-3)) console.log(yellow('  ! ') + a.text);
      return;
    }
    case 'app': {
      await ensureBroker();
      const exe = path.join(ROOT_DIR, 'app', 'Wingman.exe');
      if (OS === 'windows' && fs.existsSync(exe)) { spawnSync('cmd', ['/c', 'start', '', exe], { windowsHide: true }); return; }
      const how = openAppWindow(`${BASE}/`, path.join(DATA_DIR, 'app-profile'));
      console.log(dim(how === 'app' ? 'Wingman app window opened' : `opened ${BASE}/ in your browser`));
      return;
    }
    case 'open': await ensureBroker(); openUrl(`${BASE}/${o._[0] ? '#' + o._[0] : ''}`); return;
    case 'logs': {
      const f = path.join(DATA_DIR, 'logs', 'broker.log');
      if (!fs.existsSync(f)) die('no log yet');
      const show = () => fs.readFileSync(f, 'utf8').split('\n').slice(-60).join('\n');
      console.log(show());
      if (o.follow) { let size = fs.statSync(f).size; fs.watchFile(f, { interval: 700 }, (cur) => { if (cur.size > size) { const fd = fs.openSync(f, 'r'); const b = Buffer.alloc(cur.size - size); fs.readSync(fd, b, 0, b.length, size); fs.closeSync(fd); process.stdout.write(b.toString()); } size = cur.size; }); }
      return;
    }
    case 'doctor': {
      const ok = (b, label, hint = '') => console.log(`${b ? green('✓') : red('✗')} ${label}${!b && hint ? dim('  → ' + hint) : ''}`);
      const warn = (label, hint) => console.log(`${yellow('!')} ${label}${hint ? dim('  → ' + hint) : ''}`);
      console.log(LOGO + '\n');
      const major = Number(process.versions.node.split('.')[0]);
      ok(major >= 20, `node ${process.versions.node} (${process.execPath})`, 'Wingman needs Node 20 or newer');
      ok(!!which('git'), 'git', 'install git for isolate / recipes / git panel');
      which('gh') ? ok(true, 'gh (GitHub CLI)') : warn('gh not found', 'optional: PRs, issues, CI recipes (https://cli.github.com)');
      let codex = null; try { const { findCodex } = await import('../src/codex.mjs'); codex = findCodex(); } catch { /* none */ }
      codex ? ok(true, `Codex CLI ${dim(codex)}`) : warn('Codex CLI not found', 'optional: npm i -g @openai/codex, then codex login (ChatGPT plan)');
      {
        const cl = await import('../src/claude.mjs');
        await Promise.race([cl.refreshAllClaudeAuth(), new Promise((r) => setTimeout(r, 15e3).unref())]);
        const sign = (st, eng) => (st.loggedIn === false ? warn(`  signed out`, `wingman claude login${eng === 'app' ? ' --app' : ''}  (one sign-in covers both Claude engines)`) : null);
        const c = cl.claudeState('cli');
        if (c.installed) { ok(true, `Claude Code CLI ${dim(c.path)}`); sign(c, 'cli'); } else warn('Claude Code CLI not found', 'optional: lets claude:opus / claude:sonnet / claude:haiku work on your Claude login');
        const a = cl.claudeState('app');
        if (a.installed) { ok(true, `Claude app (its Claude Code ${a.version || '?'}) ${dim(a.path)}`); sign(a, 'app'); }
        else warn(a.appFound ? 'Claude app found, but its Claude Code is not downloaded yet' : 'Claude desktop app not found', a.appFound ? 'open the Code tab in the Claude app once' : 'optional: lets claudeapp:opus / claudeapp:sonnet run on the app\'s always-newest Claude Code');
      }
      try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.accessSync(DATA_DIR, fs.constants.W_OK); ok(true, `data folder ${DATA_DIR}`); } catch { ok(false, `data folder ${DATA_DIR}`, 'set WINGMAN_DATA to a writable folder'); }
      const h = await health();
      ok(true, h ? `broker running on ${BASE} (pid ${h.pid}, v${h.version})` : `broker not running (port ${loadConfig().port}; starts on first use)`);
      const ps = (await api('GET', '/api/providers')).providers;
      const ready = ps.filter((p) => p.enabled && p.hasKey);
      ready.length ? ok(true, `providers ready: ${ready.map((p) => p.id).join(', ')}`) : ok(false, 'no provider ready', 'wingman providers add deepseek (or openai, openrouter, ollama …)');
      const cfg = loadConfig();
      const cat = (await api('GET', '/api/models?fresh=1')).groups;
      for (const r of ROLES) { const pid = cfg.roles[r].split(':')[0]; const g = cat.find((x) => x.id === pid && x.kind !== 'preset'); ok(g?.state === 'ready', `${r}: ${cfg.roles[r]}`, g ? g.why || g.state : `no provider "${pid}" — wingman route ${r} <provider:model>`); }
      return;
    }

    case 'providers': {
      const sub = o._[0] || 'list';
      if (sub === 'list') {
        const r = await api('GET', '/api/providers');
        if (J) return out(r.providers, true);
        for (const p of r.providers) console.log(`${p.hasKey ? green('●') : dim('○')} ${bold(p.id.padEnd(12))} ${p.label.padEnd(22)} ${dim(p.keySource.padEnd(18))} ${dim((p.models || []).slice(0, 4).join(', '))}${p.lastTest ? (p.lastTest.ok ? green('  tested ok') : red('  test failed')) : ''}`);
        console.log(dim(`\npresets you can add: ${Object.keys(r.presets).filter((k) => !r.providers.some((p) => p.id === k)).join(' ')}`));
        return;
      }
      if (sub === 'add') {
        const id = o._[1]; if (!id) die('wingman providers add <preset|id>');
        const presets = (await api('GET', '/api/providers')).presets;
        const pre = presets[id] || presets[o.preset] || null;
        const body = { id, preset: pre ? (presets[id] ? id : o.preset) : 'custom', label: o.label, baseUrl: o['base-url'], keyEnv: o['key-env'], models: o.models ? String(o.models).split(',') : undefined, enabled: true };
        if (!pre && !body.baseUrl) die('custom provider needs --base-url https://…/v1');
        const local = (pre?.baseUrl || body.baseUrl || '').match(/127\.0\.0\.1|localhost/);
        if (!body.keyEnv && !local && !o['no-key']) {
          const k = await readSecret(`API key for ${id}${pre?.keyEnv ? dim(` (or Enter to use $${pre.keyEnv})`) : ''}: `);
          if (k) body.apiKey = k;
        }
        const r = await api('POST', '/api/providers', body);
        console.log(green('✓') + ` saved ${r.provider.id} (${r.provider.keySource}). Testing…`);
        const t = await api('POST', `/api/providers/${id}/test`, {}, { timeoutMs: 60e3 });
        console.log(t.ok ? green('✓ ') + `works · ${t.chat?.model} answered "${t.chat?.reply}" in ${t.ms} ms` + (t.models?.length ? dim(` · ${t.models.length} models`) : '') : red('✗ ') + t.error);
        if (t.ok) console.log(dim(`use it: wingman route mid ${id}:${t.chat?.model}`));
        return;
      }
      if (sub === 'test') { const t = await api('POST', `/api/providers/${o._[1]}/test`, { model: o._[2] }, { timeoutMs: 60e3 }); if (J) return out(t, true); console.log(t.ok ? green('✓ ') + `${t.chat?.model} · "${t.chat?.reply}" · ${t.ms} ms` : red('✗ ') + t.error); return; }
      if (sub === 'models') { const r = await api('GET', `/api/providers/${o._[1]}/models`, null, { timeoutMs: 30e3 }); if (J) return out(r.models, true); console.log(r.models.join('\n')); return; }
      if (sub === 'rm' || sub === 'remove') { await api('POST', `/api/providers/${o._[1]}/delete`, {}); console.log(dim(`removed ${o._[1]} (its saved key too)`)); return; }
      die(`unknown: providers ${sub}`);
    }
    case 'claude': {
      // the two Claude engines, separately: the CLI you installed, and the Claude Code built into the Claude desktop app
      const cl = await import('../src/claude.mjs');
      if (o._[0] === 'login') {
        const eng = o.app ? 'app' : 'cli';
        const r = cl.openClaudeLogin(eng);
        if (r.ok) console.log(`Opened ${r.how}: finish signing in there. One sign-in covers both Claude engines.`);
        else console.log(`Run this in a terminal to sign in:\n  ${r.command}`);
        return;
      }
      await Promise.race([cl.refreshAllClaudeAuth(), new Promise((r) => setTimeout(r, 20e3).unref())]);
      const rows = ['cli', 'app'].map((e) => ({ engine: e, ref: cl.CLAUDE_SOURCES[e].provider + ':', label: cl.CLAUDE_SOURCES[e].label, ...cl.claudeState(e) }));
      if (J) return out(rows, true);
      for (const r of rows) {
        const st = !r.installed ? (r.appFound ? 'app found, Claude Code not downloaded yet (open its Code tab)' : 'not found') : r.loggedIn === false ? (r.expired ? 'worker sign-in expired' : 'workers not signed in') : r.loggedIn ? 'ready' + (r.method && r.method !== 'none' ? ` (${r.method})` : '') : 'found';
        console.log(`${bold(r.label.padEnd(16))} ${st}${r.version ? dim('  Claude Code ' + r.version) : ''}`);
        if (r.path) console.log(dim(`  ${r.path}`));
        console.log(dim(`  models: ${r.ref}opus  ${r.ref}sonnet  ${r.ref}haiku`));
      }
      if (rows.some((r) => r.installed && r.loggedIn === false)) console.log(dim('\nYour Claude app stays signed in for its own chats; it never shares that login with other programs.\nClaude WORKERS need one shared sign-in: wingman claude login   (covers both engines)\nThe chat that uses Wingman can be the lead with no sign-in at all: wingman route lead host'));
      return;
    }
    case 'effort': {
      const [role, lvl] = o._;
      if (role) {
        if (!lvl) die('usage: wingman effort <lead|mid|light> <auto|low|medium|high|xhigh|max>');
        await api('POST', '/api/config', { roleEffort: { [role]: lvl } });
      }
      const st = await api('GET', '/api/state');
      const re = st.cfg?.roleEffort || {};
      if (J) return out(re, true);
      for (const r of ['lead', 'mid', 'light']) console.log(`${bold(r.padEnd(6))} ${re[r] || 'auto'}${(re[r] || 'auto') === 'auto' ? dim('  (as in your own Codex)') : ''}`);
      return;
    }
    case 'models': {
      const sub = o._[0];
      const showUps = (d) => {
        if (!d?.upgrades?.length) return console.log(green('✓ ') + 'every role already uses the newest version');
        for (const u of d.upgrades) console.log(`${cyan('↑')} ${bold(u.role + (u.index >= 0 ? ' fallback ' + (u.index + 1) : ''))}  ${u.from} ${dim('→')} ${bold(u.to)}${u.name ? dim('  ' + u.name) : ''}`);
      };
      if (sub === 'check' || sub === 'refresh') {
        const r = await api('POST', '/api/models/refresh', {}, { timeoutMs: 90e3 });
        if (J) return out(r.discovery, true);
        for (const [id, v] of Object.entries(r.discovery.sources)) console.log(`${v.ok ? green('●') : amber('◐')} ${bold(id.padEnd(12))} ${v.ok ? v.count + ' models' + dim('  from ' + v.from) : dim(v.error)}`);
        if (r.discovery.newCount) console.log(cyan(`${r.discovery.newCount} new model(s) since the last check`));
        showUps(r.discovery);
        if (r.discovery.upgrades.length) console.log(dim('switch with: wingman models upgrade'));
        return;
      }
      if (sub === 'upgrade') {
        const d = (await api('GET', '/api/models')).discovery;
        if (!d.upgrades.length) return showUps(d);
        showUps(d);
        if (!o.all && !o.yes) {
          if (!process.stdin.isTTY) die('run with --all to switch without asking');
          const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
          const a = (await rl.question('Switch these roles to the newer versions? [y/N] ')).trim().toLowerCase(); rl.close();
          if (a !== 'y' && a !== 'yes') return console.log(dim('nothing changed'));
        }
        const r = await api('POST', '/api/models/upgrade', { all: true });
        if (J) return out(r, true);
        for (const u of r.applied) console.log(green('✓ ') + `${u.role}${u.index >= 0 ? ' fallback ' + (u.index + 1) : ''} now uses ${u.to}`);
        return;
      }
      if (sub === 'auto') {
        const on = o._[1] === 'on' || o._[1] === 'true';
        if (!['on', 'off', 'true', 'false'].includes(o._[1])) die('wingman models auto on|off');
        await api('POST', '/api/config', { autoUpgrade: on });
        return console.log(on ? green('✓ ') + 'roles move to newer versions by themselves' : dim('newer versions are offered, never switched by themselves'));
      }
      if (sub) die(`unknown: models ${sub} (try: models, models check, models upgrade, models auto on|off)`);
      const r = await api('GET', '/api/models?fresh=1');
      if (J) return out(r.groups, true);
      const mark = { ready: green('●'), signin: amber('◐'), nokey: amber('◐'), off: dim('○'), missing: dim('○'), add: dim('+') };
      for (const g of r.groups) {
        if (g.kind === 'preset' && !o.all) continue;
        console.log(`${mark[g.state] || dim('○')} ${bold(g.label)} ${dim(g.sub || '')}${g.why ? dim('  · ' + g.why) : ''}`);
        for (const m of g.models) console.log(`    ${m.ref}${m.isNew ? cyan(' new') : ''}${m.note ? dim('  ' + m.note) : ''}`);
        if (g.more?.length) console.log(dim(`    + ${g.more.length} more in its live list (wingman providers models ${g.id})`));
      }
      const d = r.discovery;
      if (d) { console.log(dim(`\nmodel lists checked ${d.checkedAt ? new Date(d.checkedAt).toLocaleString() : 'never'}${d.everyHours ? `, every ${d.everyHours} h` : ', only by hand'}${d.autoUpgrade ? ', switching automatically' : ''}`)); if (d.upgrades.length) showUps(d); }
      if (!o.all) console.log(dim('\nwingman models --all also lists providers you have not connected yet. Pick one with: wingman route lead claude:opus'));
      return;
    }

    case 'route': {
      const s = await api('GET', '/api/state');
      if (o._[0] === 'kind') { if (!KINDS.includes(o._[1]) || !ROLES.includes(o._[2])) die(`wingman route kind <${KINDS.join('|')}> <lead|mid|light>`); await api('POST', '/api/config', { routing: { ...s.cfg.routing, [o._[1]]: o._[2] } }); console.log(green('✓') + ` ${o._[1]} → ${o._[2]}`); return; }
      if (ROLES.includes(o._[0])) {
        const patch = {};
        if (o._[1]) patch.roles = { ...s.cfg.roles, [o._[0]]: /^(host|chat|this-chat)$/.test(o._[1]) ? 'host:chat' : o._[1] };
        if (o.fallback) patch.fallbacks = { ...s.cfg.fallbacks, [o._[0]]: String(o.fallback).split(',').filter(Boolean) };
        const r = await api('POST', '/api/config', patch);
        console.log(green('✓') + ` ${o._[0]} → ${r.cfg.roles[o._[0]]}${r.cfg.fallbacks[o._[0]].length ? dim(' then ' + r.cfg.fallbacks[o._[0]].join(', ')) : ''}`);
        return;
      }
      if (J) return out({ roles: s.cfg.roles, fallbacks: s.cfg.fallbacks, routing: s.cfg.routing }, true);
      console.log(bold('Who does what\n'));
      for (const r of ROLES) console.log(`  ${(r === 'lead' ? amber : cyan)(r.padEnd(5))} ${bold(s.cfg.roles[r])}${s.cfg.fallbacks[r]?.length ? dim('  fallback → ' + s.cfg.fallbacks[r].join(' → ')) : ''}`);
      console.log(bold('\nTask kind → role'));
      for (const r of ROLES) console.log(`  ${(r === 'lead' ? amber : cyan)(r.padEnd(5))} ${Object.entries(s.cfg.routing).filter(([, v]) => v === r).map(([k]) => k).join(', ')}`);
      console.log(dim(`\nsquad lead: ${s.cfg.squadLead} · change: wingman route lead deepseek:deepseek-reasoner --fallback codex:gpt-6.2-sol\nmake the Claude chat itself the lead: wingman route lead host`));
      return;
    }
    case 'config': {
      const s = await api('GET', '/api/state');
      if (!o._[0]) return console.log(JSON.stringify(s.cfg, null, 2));
      if (o._[1] === undefined) return console.log(JSON.stringify(s.cfg[o._[0]], null, 2));
      let v = o._[1]; try { v = JSON.parse(v); } catch { /* string */ }
      const r = await api('POST', '/api/config', { [o._[0]]: v });
      if (r.cfg[o._[0]] === undefined) { console.error(red('✗') + ` ${o._[0]} can't be changed from here. Settings you can change: wingman config. Others: edit ${path.join(DATA_DIR, 'config.json')}`); process.exitCode = 1; return; }
      console.log(green('✓') + ` ${o._[0]} = ${JSON.stringify(r.cfg[o._[0]])}`);
      return;
    }

    case 'run': {
      const brief = o._.join(' '); if (!brief) die('wingman run "<self-contained brief>"');
      const r = await api('POST', '/api/jobs', { brief, kind: o.kind || 'other', tier: o.tier || 'auto', model: o.model, cwd: path.resolve(o.cwd || '.'), sandbox: o.write ? 'workspace-write' : 'read-only', isolate: !!o.isolate, checkCmd: o.check, title: o.title, expectChanges: !!o.write });
      if (!o.wait) { console.log(`${cyan('▲')} job ${bold(r.id)} ${dim(`${r.tier} · ${r.model}`)}  ${dim('wingman wait ' + r.id)}`); return; }
      const [res] = await waitJobs([r.id], J); J ? out(res, true) : printResult(res); return;
    }
    case 'squad': {
      const task = o._.join(' '); if (!task) die('wingman squad "<task>"');
      const s = await api('POST', '/api/squads', { task, cwd: path.resolve(o.cwd || '.'), lead: o.lead, verify: !!o.verify, isolate: !!o.isolate });
      console.log(`${amber('▲')}${cyan('▲▲')} squad ${bold(s.id)} · ${s.status}`);
      if (!o.wait) { console.log(dim(`follow it: wingman open squads · wait: wingman wait ${s.id}`)); return; }
      const res = (await api('GET', `/api/wait?squad=${s.id}&timeout=1200`, null, { timeoutMs: 1230e3 })).squad;
      if (J) return out(res, true);
      console.log(`\n${bold('Plan')}: ${res.plan || '-'}\n`);
      for (const j of res.jobs) printResult(j);
      if (res.for_you) console.log(amber('\nHigh-importance parts kept for you:\n') + res.for_you.map((t) => `  • ${t.title}`).join('\n'));
      return;
    }
    case 'ask': {
      const q = o._.join(' '); if (!q) die('wingman ask "<question>"');
      process.stderr.write(dim('asking…\n'));
      const r = await api('POST', '/api/consensus', { question: q, models: o.models ? String(o.models).split(',') : undefined, cwd: o.files ? path.resolve(o.cwd || '.') : undefined, files: o.files ? String(o.files).split(',') : undefined }, { timeoutMs: 9 * 60e3 });
      if (J) return out(r, true);
      for (const a of r.answers) console.log(`\n${a.ok ? cyan('■') : red('■')} ${bold(a.model)} ${dim(`${a.seconds}s${a.cost != null ? ' · ' + (a.unit === 'usd' ? '$' + a.cost.toFixed(4) : a.cost.toFixed(3) + ' cr') : ''}`)}\n${a.ok ? a.text.trim() : red(a.error)}`);
      return;
    }
    case 'jobs': {
      const s = await api('GET', '/api/state');
      const list = s.jobs.filter((j) => !j.internal && (o.all || Date.now() - j.created < 864e5)).slice(0, 40);
      if (J) return out(list, true);
      if (!list.length) return console.log(dim('no jobs in the last 24 h (--all for older)'));
      for (const j of list) console.log(`${st(j.status).padEnd(tty ? 22 : 12)} ${bold(j.id)} ${j.title.slice(0, 56).padEnd(56)} ${dim(`${(j.tier || '').padEnd(5)} ${j.model} · ${money(j)}`)}`);
      return;
    }
    case 'job': { const r = await api('GET', `/api/jobs/${o._[0]}?full=true`); J ? out(r.result, true) : printResult(r.result); return; }
    case 'wait': {
      if (/^s/.test(o._[0] || '') && o._.length === 1) { const r = (await api('GET', `/api/wait?squad=${o._[0]}&timeout=1200`, null, { timeoutMs: 1230e3 })).squad; J ? out(r, true) : r.jobs.forEach(printResult); return; }
      const res = await waitJobs(o._, J); J ? out(res, true) : res.forEach(printResult); return;
    }
    case 'cancel': { const r = await api('POST', `/api/jobs/${o._[0]}/cancel`, {}); console.log(`${r.id} ${st(r.status)}`); return; }
    case 'approve': case 'reject': {
      const r = await api('POST', `/api/jobs/${o._[0]}/review`, { verdict: cmd, reason: o._.slice(1).join(' ') || `${cmd}d from the CLI`, scores: o.score ? { correct: +o.score, complete: +o.score, followed_brief: +o.score } : undefined, audited: !!o.audited });
      console.log(`${r.id} ${st(r.status)}`); return;
    }
    case 'revise': { const r = await api('POST', `/api/jobs/${o._[0]}/review`, { verdict: 'revise', critique: o._.slice(1).join(' '), scores: {} }); console.log(`${r.id} ${st(r.status)} ${dim('(sent back to the same worker)')}`); return; }
    case 'canary': {
      const s = await api('GET', '/api/state');
      const ref = ROLES.includes(o._[0]) ? s.cfg.roles[o._[0]] : o._[0] || s.cfg.roles.light;
      const r = await api('POST', '/api/canary', { model: ref }); console.log(`${cyan('▲')} canary exam queued for ${r.queued} ${dim('(results on the Inspector page)')}`); return;
    }
    case 'git': {
      const root = gitRoot(); if (!root) die('not inside a git repository');
      const r = await api('GET', `/api/git?cwd=${encodeURIComponent(root)}&cmd=${o._[0] || 'status'}`);
      if (r.json) { if (J) return out(r.json, true); for (const x of [].concat(r.json)) console.log(Object.values(x).map((v) => (typeof v === 'object' ? JSON.stringify(v) : v)).join(dim('  ·  '))); }
      else console.log(r.text);
      return;
    }
    case 'completion': {
      const cmds = 'start stop status app open doctor logs providers models claude effort route config run squad ask jobs job wait cancel approve reject revise canary review commit pr changelog tests audit ci explain docs git install completion version help';
      const sh = o._[0] || 'bash';
      if (sh === 'bash') console.log(`complete -W "${cmds}" wingman`);
      else if (sh === 'zsh') console.log(`#compdef wingman\n_arguments '1:command:(${cmds})'\ncompdef _wingman wingman 2>/dev/null`);
      else if (sh === 'fish') console.log(`complete -c wingman -f -n '__fish_use_subcommand' -a '${cmds}'`);
      else if (sh === 'powershell' || sh === 'pwsh') console.log(`Register-ArgumentCompleter -Native -CommandName wingman -ScriptBlock { param($w) '${cmds}'.Split(' ') | Where-Object { $_ -like "$w*" } | ForEach-Object { [System.Management.Automation.CompletionResult]::new($_) } }`);
      else die('bash | zsh | fish | powershell');
      return;
    }
  }
  if (RECIPE_CMDS[cmd]) {
    const root = gitRoot(); if (!root) die('run this inside a git repository');
    const r = await api('POST', `/api/recipes/${RECIPE_CMDS[cmd]}`, { cwd: root, base: o.base, extra: o._.join(' ') || undefined, tier: o.tier, model: o.model });
    process.stderr.write(`${cyan('▲')} ${dim(`${RECIPE_CMDS[cmd]} → ${r.tier} · ${r.model} (job ${r.id})`)}\n`);
    const [res] = await waitJobs([r.id], J);
    if (J) return out(res, true);
    if (!['done', 'approved'].includes(res.status)) { printResult(res); process.exit(1); }
    const f = findings(res.final);
    if (cmd === 'commit') {
      let m; try { m = JSON.parse(res.final); } catch { m = { subject: res.final.split('\n')[0], body: res.final.split('\n').slice(1).join('\n') }; }
      const msg = `${m.subject}\n\n${m.body}`.trim();
      console.log('\n' + bold(m.subject) + '\n\n' + m.body + '\n');
      if (o.yes) { execFileSync('git', ['commit', '-F', '-'], { cwd: root, input: msg, stdio: ['pipe', 'inherit', 'inherit'] }); await api('POST', `/api/jobs/${r.id}/review`, { verdict: 'approve', reason: 'used as the commit message', scores: { correct: 4, complete: 4, followed_brief: 4 } }); }
      else console.log(dim('commit with it: wingman commit --yes   (or copy it)'));
      return;
    }
    if (cmd === 'pr' && o.create) {
      const lines = res.final.trim().split('\n'); const title = lines[0].replace(/^#\s*/, ''); const body = lines.slice(1).join('\n').trim();
      if (!which('gh')) die('gh is not installed');
      execFileSync('gh', ['pr', 'create', '--title', title, '--body-file', '-', ...(o.base ? ['--base', String(o.base).replace(/^origin\//, '')] : [])], { cwd: root, input: body, stdio: ['pipe', 'inherit', 'inherit'] });
      return;
    }
    console.log('\n' + (f || res.final.trim()) + '\n');
    if (res.patch) console.log(dim('apply the patch: ') + res.apply_with);
    console.log(dim(`rate it: wingman approve ${r.id}  ·  wingman reject ${r.id} "<why>"`));
    return;
  }
  console.log(HELP); process.exit(cmd ? 2 : 0);
}

main().catch((e) => die(e.message));
