// Wingman broker: one local process that owns all worker jobs (Codex + any OpenAI-compatible model), squads,
// consensus, recipes, the Wing Inspector, the ledger and the live API for the dashboard. Zero dependencies.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DATA_DIR, ROOT_DIR, VERSION, loadConfig, saveConfig, today, dayOf, newId, KINDS, ROLES, TIERS, parseRef, refKey, costFor } from './config.mjs';
import { chatState, isOn, setChat, recentChats } from './chats.mjs';
import { runCodex, describeEvent, hasCodex, bridgeInfo, openThreadInApp, isAppOpen, openApp } from './codex.mjs';
import { runAgent, ask } from './agent.mjs';
import { runClaude, claudeState, claudeNotReady, refreshAllClaudeAuth, claudeAuthAge, CLAUDE_MODELS, CLAUDE_SOURCES, sourceOf, isClaudeProvider, openClaudeLogin } from './claude.mjs';
import { PRESETS, listProviders, saveProvider, removeProvider, testProvider, listModels, refReady } from './providers.mjs';
import { RECIPES, recipeList, recipeJob, gitPanel, GIT_PANEL } from './recipes.mjs';
import { snapshot, diffSnap } from './snapshot.mjs';
import { inspect, scorecard, gate } from './inspector.mjs';
import { CANARIES } from './canaries.mjs';
import { OS, shellHint } from './platform.mjs';
import { HOST_REF, HOST_LABEL, HOST_NOTE, isHostRef } from './host.mjs';
import { discover, discovery, discovered, isDiscovering, isNewModel, findUpgrades, applyUpgrades } from './discover.mjs';

let cfg = loadConfig();
const TOKEN = crypto.randomBytes(16).toString('hex');
const LOG = path.join(DATA_DIR, 'logs', 'broker.log');
const log = (...a) => { try { fs.appendFileSync(LOG, new Date().toISOString() + ' ' + a.join(' ') + '\n'); } catch { /* */ } };

// ---------------- state ----------------
const jobs = new Map();           // id -> job
const squads = new Map();         // id -> squad
const consensusRuns = [];         // recent consensus questions
const handles = new Map();        // id -> running worker handle
const events = new Map();         // id -> recent described events
const steps = [];                 // Claude-side steps (hooks + notes), recent
const alerts = [];
let canaries = [];
let state = { resets: {}, paused: {} };
let lastActive = Date.now();
const touch = () => { lastActive = Date.now(); };
// Claude chats seen running Wingman's tools or hooks: session -> { kind, entry, appVersion, ownLogin, seen }
const hosts = new Map();
function seeHost(session, h) {
  if (!h || typeof h !== 'object') return;
  const id = session && session !== 'unknown' ? String(session) : 'unknown';
  hosts.set(id, { kind: h.kind === 'app' ? 'app' : 'cli', entry: h.entry ? String(h.entry).slice(0, 40) : null, appVersion: h.appVersion ? String(h.appVersion).slice(0, 40) : null, ownLogin: !!h.ownLogin, seen: Date.now() });
  if (hosts.size > 200) hosts.delete(hosts.keys().next().value);
}
/** The live host summary for the app: is a Claude chat leading right now, from the desktop app or a terminal. */
function hostSummary() {
  const live = [...hosts.values()].filter((h) => Date.now() - h.seen < 10 * 60e3).sort((a, b) => b.seen - a.seen);
  const last = [...hosts.values()].sort((a, b) => b.seen - a.seen)[0] || null;
  return { live: live.length, app: live.some((h) => h.kind === 'app'), appVersion: live.find((h) => h.appVersion)?.appVersion || last?.appVersion || null, lastSeen: last?.seen || null, ownLogin: live.some((h) => h.ownLogin) };
}
const leadIsHost = () => isHostRef(cfg.roles?.lead);
const LOCAL_SESSIONS = new Set(['cli', 'app']); // the CLI and the dashboard are the user acting directly: no per-chat switch
/** A chat that was never switched turns ON the first time Claude calls a Wingman tool in it (the user asked there).
 *  A chat switched OFF (in the app or by "wingman off") stays off until switched on again. */
function optIn(sess) {
  if (!sess || sess === 'unknown' || LOCAL_SESSIONS.has(sess)) return;
  touch();
  if (!chatState(sess)) { setChat(sess, true, 'chat'); push('chats', {}); }
}
function mustBeOn(sess) {
  if (LOCAL_SESSIONS.has(sess)) return;
  if (sess && sess !== 'unknown' && !isOn(sess)) throw httpErr(409, 'Wingman is switched OFF for this chat (in the Wingman app or by "wingman off"). Do the step yourself. Only if the user asks in this chat to use Wingman again, call wingman_switch with on: true.');
}
const queue = [];
const lanes = { codex: 0, claude: 0, api: 0 };   // running workers per lane
const ENGINES = new Set(['codex', 'claude', 'claudeapp']);  // built-in workers (Codex, Claude Code CLI, the Claude app's Claude Code); anything else is an API provider
// both Claude engines share the Claude lane (one Claude plan, one parallel limit)
const laneOf = (ref) => { const p = parseRef(ref).provider; return isClaudeProvider(p) ? 'claude' : ENGINES.has(p) ? p : 'api'; };
const laneMax = (lane) => (lane === 'codex' ? cfg.maxParallel : lane === 'claude' ? (cfg.maxParallelClaude ?? 2) : cfg.maxParallelApi);
const runningCount = () => lanes.codex + lanes.claude + lanes.api;
/** Why a model ref can't run right now, or null. */
function notReady(ref) {
  if (isHostRef(ref)) return 'the lead is the Claude chat that uses Wingman: it does lead work itself';
  const p = parseRef(ref);
  if (p.provider === 'codex') return hasCodex() ? null : 'Codex CLI not found';
  if (isClaudeProvider(p.provider)) return claudeNotReady(sourceOf(p.provider));
  return refReady(ref) ? null : 'provider not set up / no key';
}
let canaryBusy = false;
const canaryQueue = [];
const waiters = new Set();
const sse = new Set();

const STATE_F = path.join(DATA_DIR, 'state.json');
const jobFile = (id) => path.join(DATA_DIR, 'jobs', `${id}.json`);
const evFile = (id) => path.join(DATA_DIR, 'jobs', `${id}.events.jsonl`);
const squadFile = (id) => path.join(DATA_DIR, 'squads', `${id}.json`);

function saveState() { fs.writeFileSync(STATE_F, JSON.stringify(state, null, 1)); }
function saveJob(j) { fs.writeFileSync(jobFile(j.id), JSON.stringify(j)); }
function saveSquad(s) { fs.writeFileSync(squadFile(s.id), JSON.stringify(s)); }

function loadAll() {
  try { state = { resets: {}, paused: {}, ...JSON.parse(fs.readFileSync(STATE_F, 'utf8')) }; delete state.active; } catch { /* fresh */ }
  const cutoff = Date.now() - cfg.keepDays * 864e5;
  for (const f of fs.readdirSync(path.join(DATA_DIR, 'jobs'))) {
    const p = path.join(DATA_DIR, 'jobs', f);
    if (fs.statSync(p).mtimeMs < cutoff) { fs.rmSync(p, { force: true }); continue; }
    if (!f.endsWith('.json') || f.endsWith('.schema.json') || f.endsWith('.messages.json')) continue;
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!j.ref) j.ref = parseRef(j.model).ref;        // v1 jobs
      if (['queued', 'running', 'checking'].includes(j.status)) { j.status = 'lost'; j.note = 'broker restarted while this job was running'; saveJob(j); }
      jobs.set(j.id, j);
    } catch { /* skip */ }
  }
  for (const f of fs.readdirSync(path.join(DATA_DIR, 'squads'))) {
    const p = path.join(DATA_DIR, 'squads', f);
    if (fs.statSync(p).mtimeMs < cutoff) { fs.rmSync(p, { force: true }); continue; }
    try { const s = JSON.parse(fs.readFileSync(p, 'utf8')); if (!['done', 'failed'].includes(s.status)) { s.status = 'lost'; saveSquad(s); } squads.set(s.id, s); } catch { /* skip */ }
  }
  for (const f of fs.readdirSync(path.join(DATA_DIR, 'canary'))) {
    const p = path.join(DATA_DIR, 'canary', f);
    if (fs.statSync(p).isFile() && f.endsWith('.json')) { try { canaries.push(JSON.parse(fs.readFileSync(p, 'utf8'))); } catch { /* */ } }
    else if (fs.statSync(p).mtimeMs < Date.now() - 864e5) fs.rmSync(p, { recursive: true, force: true }); // old canary work dirs
  }
  const sf = path.join(DATA_DIR, 'steps', today() + '.jsonl');
  if (fs.existsSync(sf)) for (const l of fs.readFileSync(sf, 'utf8').split('\n').slice(-1500)) { try { if (l) steps.push(JSON.parse(l)); } catch { /* */ } }
  for (const f of fs.readdirSync(path.join(DATA_DIR, 'steps'))) { const p = path.join(DATA_DIR, 'steps', f); if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true }); }
}

// ---------------- broadcast ----------------
function push(t, data) {
  const msg = `data: ${JSON.stringify({ t, data })}\n\n`;
  for (const res of sse) { try { res.write(msg); } catch { sse.delete(res); } }
}
function summary(j) {
  const { brief, schema, rounds, ...rest } = j;
  return { ...rest, brief: (brief || '').slice(0, 300), roundsCount: rounds?.length || 0, lastEvent: events.get(j.id)?.at(-1) || null };
}
function changed(j) {
  j.updated = Date.now(); saveJob(j); push('job', summary(j));
  for (const w of waiters) w();
  if (j.squad) advanceSquad(j.squad);
}
function alert(level, text) { const a = { ts: Date.now(), level, text }; alerts.push(a); if (alerts.length > 200) alerts.shift(); push('alert', a); log('ALERT', level, text); }

function card() {
  return scorecard([...jobs.values()], canaries, state, cfg);
}

// ---------------- house rules ----------------
const houseRules = () => `You are a WORKER agent. A manager agent (Claude) gave you this task and will check your work line by line, so be exact and honest.
Rules:
- Work only inside the working folder you were given. Never touch files the task did not ask for. Never delete anything unless the task says so.
- Do not install packages or download anything unless the task explicitly allows it.
- You have NO time limit and NO turn limit. Nobody else will do this step: keep working until every part is done. Never stop early with "the turn ended" or "I ran out of room".
- Do the whole task. No placeholders, TODOs or "rest stays the same" stubs.
- A read-only job still lets you list, read and search files and run commands that only read.
- Long output is cut off. Read one file at a time, find lines first with a search, and read big files in parts. Cut-off output is never a reason to stop: read the missing part again in smaller pieces.
- "BLOCKED:" is only for a real wall you cannot get around: a file or tool that does not exist, access denied, or a task that contradicts itself. Name the wall exactly. A long, big or tedious task is not a wall.
- If one part is truly impossible, still deliver every other part, and mark only that part "NOT DONE: <exact reason>". If you are unsure about a result, start that line with "UNSURE:" and say why. Never pretend.
- Use your full knowledge and every tool you have (web search, your skills and rules files) exactly as you would in a normal chat. These rules only fence WHERE you may change things, never how well you think. Skip any housekeeping your own rules files ask for at the start of a chat (cleaning other folders, reports): this job is the only task.
- ${shellHint()}
- Run the project's own check (tests, build) yourself when one exists, and say what it printed.`;
const REPORT_RULE = `
When finished, reply with a short report: 1) what you did, 2) files changed, 3) how you verified it, 4) any doubts.`;
const SCHEMA_RULE = '\nFirst use your tools (list, read, search, run) to get the real facts. Then your final answer must be ONLY the JSON object that matches the given output schema.';
// The first line becomes the thread's title in the Codex app's sidebar.
function buildPrompt(j) {
  return `[Wingman · ${j.role}] ${j.title}\n\n${houseRules()}${j.schema ? SCHEMA_RULE : REPORT_RULE}\n\n--- TASK (${j.kind}) ---\n${j.brief}\n`;
}
// Sent automatically (no Claude tokens) when a worker gives up softly, once per job (cfg.autoNudges).
const NUDGE = `KEEP GOING. That is not a real blocker: you have no time or turn limit, and nobody else will do this step.
Long output is cut off, so read one file at a time and big files in parts (search for the lines first, then read that range).
Finish every part of the task now and give the full report. If one part is truly impossible, deliver all the others and mark only that part "NOT DONE: <exact reason>".`;
const SOFT_GIVEUP = /truncat|cut off|turn (has |had )?end|ran out|out of (time|room|space|context|tokens)|too (long|large|big|much)|could ?n[o']t (assemble|finish|complete|produce)|before i could|partial|bounded|time limit|not enough (time|room)/i;
/** A worker said BLOCKED without hitting a real wall: worth one automatic push before Claude spends tokens on it. */
function softGiveUp(run) {
  const f = run.final || '';
  const flagged = /^\s*(BLOCKED|UNSURE):/mi.test(f) || (!f.trim() && run.exitCode === 0);
  if (!flagged || run.cancelled || run.timedOut || run.exitCode !== 0) return false;
  const tried = run.items.some((it) => it.type === 'command_execution' || it.type === 'file_change');
  return SOFT_GIVEUP.test(f) || !tried;
}
const claudeRounds = (j) => j.rounds.filter((r) => r.kind !== 'auto-nudge').length;
/** Big multi-part briefs are where cheap workers give up. Count the numbered parts. */
function briefSize(brief) {
  const parts = (brief.match(/^\s*\d{1,2}[.)]\s+\S/gm) || []).length;
  return { parts, chars: brief.length, big: parts > 5 || brief.length > 3500 };
}

// ---------------- worktrees ----------------
function isGitRepo(dir) { try { return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } }

function setupWorktree(j) {
  const top = isGitRepo(j.cwd);
  if (!top) { j.notes.push('isolate requested but folder is not a git repo, so the worker ran in place'); return; }
  const wt = path.join(DATA_DIR, 'worktrees', j.id);
  execFileSync('git', ['-C', top, 'worktree', 'add', '-q', '-b', `wingman/${j.id}`, wt, 'HEAD'], { windowsHide: true, stdio: 'ignore' });
  const sub = path.relative(top, j.cwd);
  j.repo = top; j.worktree = wt; j.origCwd = j.cwd; j.cwd = path.join(wt, sub);
  j.notes.push('runs in a throwaway git worktree from HEAD; your uncommitted changes are NOT in it');
}
function worktreePatch(j) {
  try {
    execFileSync('git', ['-C', j.worktree, 'add', '-A'], { windowsHide: true, stdio: 'ignore' });
    const diff = execFileSync('git', ['-C', j.worktree, 'diff', '--cached', '--binary'], { encoding: 'utf8', windowsHide: true, maxBuffer: 64e6 });
    const pf = path.join(DATA_DIR, 'jobs', `${j.id}.patch`);
    fs.writeFileSync(pf, diff);
    j.patch = pf;
    j.diffPreview = diff.slice(0, 8000);
  } catch (e) { j.notes.push('patch failed: ' + e.message); }
}
function cleanupWorktree(j) {
  if (!j.worktree || !j.repo) return;
  try { execFileSync('git', ['-C', j.repo, 'worktree', 'remove', '--force', j.worktree], { windowsHide: true, stdio: 'ignore' }); } catch { /* */ }
  try { execFileSync('git', ['-C', j.repo, 'branch', '-D', `wingman/${j.id}`], { windowsHide: true, stdio: 'ignore' }); } catch { /* */ }
  j.worktreeRemoved = true;
}

// ---------------- spend ----------------
function spentToday() {
  const d = today();
  const s = { credits: 0, usd: 0 };
  for (const j of jobs.values()) if (dayOf(j.created) === d) { s.credits += j.credits || 0; if (isClaudeProvider(j.provider)) s.claudeUsd = (s.claudeUsd || 0) + (j.usd || 0); else s.usd += j.usd || 0; }
  for (const c of canaries) if (dayOf(c.ts) === d) { s.credits += c.credits || 0; s.usd += c.usd || 0; }
  for (const c of consensusRuns) if (dayOf(c.ts) === d) { s.credits += c.credits || 0; s.usd += c.usd || 0; }
  return s;
}
const creditsToday = () => spentToday().credits;
function checkCaps(ref) {
  const s = spentToday();
  if (laneOf(ref) === 'codex' && s.credits >= cfg.dailyCreditCap) return `daily Codex credit cap reached (${s.credits.toFixed(2)} / ${cfg.dailyCreditCap} est. credits)`;
  if (laneOf(ref) === 'api' && cfg.dailyUsdCap > 0 && s.usd >= cfg.dailyUsdCap) return `daily API spend cap reached ($${s.usd.toFixed(2)} / $${cfg.dailyUsdCap})`;
  return null;
}

// ---------------- who does the job: roles, routing, fallbacks ----------------
const LEGACY = new Set(TIERS);
/** body → { role, chain: [ref…] } — the first usable ref runs, the rest are runtime fallbacks. */
function routeFor(body, kind) {
  if (body.model) return { role: 'custom', chain: [parseRef(body.model).ref, ...(body.fallbacks || []).map((r) => parseRef(r).ref)] };
  let tier = body.tier || 'auto';
  if (LEGACY.has(tier)) return { role: tier, chain: [parseRef(cfg.models[tier]).ref] };
  if (tier === 'auto') tier = cfg.routing[kind] || 'mid';
  if (!ROLES.includes(tier)) throw httpErr(400, `unknown tier "${tier}" (use lead | mid | light | auto, or a model ref like deepseek:deepseek-chat)`);
  const primary = cfg.roles[tier];
  if (!primary) throw httpErr(400, `no model is set for the ${tier} role (Routing page, or: wingman route ${tier} <provider:model>)`);
  return { role: tier, chain: [primary, ...(cfg.fallbacks[tier] || [])].map((r) => parseRef(r).ref) };
}
/** Pick the first ref in the chain that is configured, not paused, under cap and not benched for this kind. */
function pickModel(chain, kind) {
  const why = [];
  for (let i = 0; i < chain.length; i++) {
    const ref = chain[i]; const key = refKey(ref);
    const nr = notReady(ref); if (nr) { why.push(`${key}: ${nr}`); continue; }
    const paused = state.paused[key];
    if (paused && paused > Date.now()) { why.push(`${key}: paused (usage limit) until ${new Date(paused).toLocaleTimeString()}`); continue; }
    const cap = checkCaps(ref); if (cap) { why.push(`${key}: ${cap}`); continue; }
    const g = gate(card(), key, kind);
    if (!g.allowed) { maybeDailyCanary(ref); why.push(`${key}: ${g.reason}`); continue; }
    return { ref, key, trust: g.status, rest: chain.slice(i + 1), skipped: why };
  }
  throw httpErr(409, `No worker model is available for "${kind}". ${why.join(' · ')}. Do the step yourself, or set a fallback on the Routing page.`);
}

// ---------------- jobs ----------------
function createJob(body) {
  const kind = KINDS.includes(body.kind) ? body.kind : 'other';
  if (!body.brief || body.brief.length < 20) throw httpErr(400, 'brief is required: a self-contained task description of at least 20 characters.');
  if (!body.cwd || !fs.existsSync(body.cwd)) throw httpErr(400, `cwd does not exist: ${body.cwd}`);
  const sandbox = body.sandbox === 'workspace-write' ? 'workspace-write' : 'read-only';
  const route = routeFor(body, kind);
  const pick = pickModel(route.chain, kind);
  const p = parseRef(pick.ref);
  const tierKey = p.provider === 'codex' ? Object.keys(cfg.models).find((k) => cfg.models[k] === p.model) : null;

  const j = {
    id: newId(), session: body.session || 'unknown', manager: body.manager || null, title: (body.title || body.brief.split('\n')[0]).slice(0, 120),
    role: body.role || `${kind} worker`, kind, tier: route.role, ref: pick.ref, model: pick.key, provider: p.provider,
    effort: body.effort || cfg.effort[p.model] || cfg.effort[tierKey] || cfg.roleEffort?.[route.role] || 'auto', sandbox,
    cwd: path.resolve(body.cwd), addDirs: body.addDirs || [], brief: body.brief, schema: body.schema || null,
    protect: body.protect || [], checkCmd: body.checkCmd || null, expectChanges: !!body.expectChanges, maxFiles: body.maxFiles || null,
    trust: pick.trust, status: 'queued', created: Date.now(), rounds: [], notes: [], credits: 0, usd: 0, usage: null,
    fallbackChain: pick.rest, squad: body.squad || null, internal: !!body.internal, recipe: body.recipe || null, importance: body.importance || null,
  };
  if (pick.skipped.length) j.notes.push(`fallback used: ${pick.skipped.join(' · ')}`);
  const bs = briefSize(j.brief);
  if (bs.big && !j.internal) { j.briefWarning = `big brief: ${bs.parts} numbered parts, ${bs.chars} characters. Cheap workers give up on briefs this size. Next time split it into jobs of one deliverable with at most 4 parts each (or use a squad).`; j.notes.push(j.briefWarning); }
  if (body.isolate) { try { setupWorktree(j); } catch (e) { j.notes.push('worktree failed, ran in place: ' + e.message); } }
  jobs.set(j.id, j);
  events.set(j.id, []);
  queue.push({ id: j.id, prompt: buildPrompt(j) });
  changed(j);
  log('job', j.id, j.ref, kind, j.cwd);
  maybeDailyCanary(j.ref);
  pump();
  return j;
}

function reviseJob(id, critique) {
  const j = jobs.get(id);
  if (!j) throw httpErr(404, 'no such job');
  if (['queued', 'running', 'checking'].includes(j.status)) throw httpErr(409, 'job is still running');
  if (!j.threadId) throw httpErr(409, 'no worker thread to resume (job never started)');
  if (claudeRounds(j) >= cfg.maxRounds) throw httpErr(409, `max ${cfg.maxRounds} rounds reached. Reject it and do the step yourself, or delegate to a higher tier.`);
  j.status = 'queued'; j.review = null; j.revisions = (j.revisions || 0) + 1;
  queue.push({ id, prompt: `REVISION REQUEST from the manager. Fix exactly these problems, then report again:\n${critique}\n${j.schema ? 'Final answer: only the JSON object.' : ''}`, resume: true });
  changed(j); pump();
  return j;
}

function cancelJob(id) {
  const j = jobs.get(id);
  if (!j) throw httpErr(404, 'no such job');
  const qi = queue.findIndex((q) => q.id === id);
  if (qi >= 0) { queue.splice(qi, 1); j.status = 'cancelled'; changed(j); }
  else handles.get(id)?.cancel();
  return j;
}

function reviewJob(id, body) {
  const j = jobs.get(id);
  if (!j) throw httpErr(404, 'no such job');
  const verdict = ['approve', 'revise', 'reject'].includes(body.verdict) ? body.verdict : null;
  if (!verdict) throw httpErr(400, 'verdict must be approve | revise | reject');
  if (verdict === 'approve' && (j.audit || j.status === 'failed-check') && !body.audited) throw httpErr(400, `this job needs an audit before approval (${j.status === 'failed-check' ? 'its automatic checks failed' : j.auditReason}): re-run the check yourself, read every changed line, then send audited: true with what you verified in reason.`);
  const sc = body.scores || {};
  const nums = ['correct', 'complete', 'followed_brief'].map((k) => Number(sc[k])).filter((n) => n >= 1 && n <= 5);
  const score = typeof body.score === 'number' ? body.score : nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
  if (verdict === 'revise') {
    if (!body.critique) throw httpErr(400, 'revise needs a critique');
    (j.reviewsHistory ||= []).push({ verdict, score, scores: sc, reason: body.reason || body.critique, at: Date.now(), round: j.rounds.length });
    return reviseJob(id, body.critique);
  }
  j.review = { verdict, score, scores: sc, reason: body.reason || '', audited: !!body.audited, at: Date.now(), round: j.rounds.length };
  (j.reviewsHistory ||= []).push(j.review);
  j.status = verdict === 'approve' ? 'approved' : 'rejected';
  if (j.worktree && !j.worktreeRemoved) cleanupWorktree(j);
  changed(j);
  push('card', card());
  const row = card().rows.find((r) => r.key === `${j.model}:${j.kind}`);
  if (row && row.status === 'benched') alert('bad', `${j.model} is now BENCHED for "${j.kind}" (approve rate ${(row.approveRate * 100).toFixed(0)}%). Wingman will refuse it for this task type until it passes a canary exam.`);
  return j;
}

/** One worker run, whichever engine the model ref needs. */
function runWorker(ref, opts) {
  if (parseRef(ref).provider === 'codex') return runCodex({ ...opts, model: parseRef(ref).model });
  if (isClaudeProvider(parseRef(ref).provider)) return runClaude({ ...opts, source: sourceOf(parseRef(ref).provider), model: parseRef(ref).model, persist: opts.bridge !== 'exec' });
  return runAgent({ ...opts, model: ref, maxSteps: cfg.apiMaxSteps, retries: cfg.apiRetries, stateDir: path.join(DATA_DIR, 'jobs') });
}
const LIMIT_RE = /usage limit|rate limit|quota|too many requests|limit reached|exceeded your|insufficient[_ ]balance|HTTP 429|HTTP 402/i;

async function runRound(item) {
  const j = jobs.get(item.id);
  if (!j || j.status === 'cancelled') return;
  const lane = laneOf(j.ref);
  lanes[lane]++;
  j.status = 'running'; j.started ||= Date.now();
  const n = j.rounds.length + 1;
  const round = { n, startedAt: Date.now(), kind: item.nudge ? 'auto-nudge' : item.resume ? 'revision' : 'first', model: j.model };
  j.rounds.push(round);
  changed(j);
  const before = snapshot(j.cwd);
  const ev = events.get(j.id) || []; events.set(j.id, ev);
  const outFile = path.join(DATA_DIR, 'jobs', `${j.id}.r${n}.last.txt`);
  let schemaFile = null;
  if (j.schema && !item.resume) { schemaFile = path.join(DATA_DIR, 'jobs', `${j.id}.schema.json`); fs.writeFileSync(schemaFile, JSON.stringify(j.schema)); }
  const run = await runWorker(j.ref, {
    prompt: item.prompt, effort: j.effort, sandbox: j.sandbox, cwd: j.cwd, addDirs: j.addDirs, schemaFile, jobId: j.id,
    resumeThread: item.resume ? j.threadId : null, outFile, timeoutMs: cfg.jobTimeoutMin * 60e3, bridge: cfg.bridge,
    onStart: (h) => { handles.set(j.id, h); j.bridge = h.bridge; },
    onEvent: (e) => {
      if (e.type === 'thread.started' && e.thread_id) {
        const fresh = !j.threadId; j.threadId = e.thread_id; changed(j);
        // show the worker in the Codex app: open its thread there when the app is closed (cfg.openCodexApp)
        if (fresh && j.bridge === 'app' && (cfg.openCodexApp === 'always' || (cfg.openCodexApp === 'if-closed' && !isAppOpen()))) {
          try { openThreadInApp(e.thread_id); j.notes.push('opened this worker\'s thread in the Codex app'); } catch (err) { log('open app failed', err.message); }
        }
      }
      const d = describeEvent(e);
      if (!d) return;
      const rec = { ts: Date.now(), round: n, ...d };
      ev.push(rec); if (ev.length > 400) ev.shift();
      fs.appendFile(evFile(j.id), JSON.stringify(rec) + '\n', () => {});
      push('event', { id: j.id, ...rec });
    },
  });
  handles.delete(j.id);
  try { fs.rmSync(outFile, { force: true }); } catch { /* */ }
  j.threadId = run.threadId || j.threadId;

  const limitHit = run.errors.find((e) => LIMIT_RE.test(e));
  if (limitHit) {
    const mins = lane === 'codex' ? 60 : 10;
    state.paused[j.model] = Date.now() + mins * 60e3; saveState();
    alert('warn', `${j.model} hit a usage/rate limit: "${limitHit.slice(0, 120)}". Paused for ${mins} min${j.fallbackChain?.length ? ', trying its fallback' : ''}.`);
  }
  // the provider failed before doing anything (down, bad key, limit): move to the next model in the role's fallback chain
  if (!run.cancelled && run.exitCode !== 0 && !run.items.length && !item.resume && j.fallbackChain?.length) {
    const next = j.fallbackChain.shift();
    j.notes.push(`${j.model} failed before starting (${(run.errors[0] || `exit ${run.exitCode}`).slice(0, 140)}): switched to fallback ${refKey(next)}`);
    j.rounds.pop();
    Object.assign(j, { ref: next, model: refKey(next), provider: parseRef(next).provider, threadId: null });
    j.status = 'queued'; lanes[lane]--;
    queue.unshift({ id: j.id, prompt: buildPrompt(j) });
    changed(j); pump();
    return;
  }
  j.status = 'checking'; changed(j);
  const after = snapshot(j.cwd);
  const ch = diffSnap(before, after);
  const check = await inspect(j, run, ch, cfg);
  const cost = costFor(j.ref, run.usage, cfg);
  Object.assign(round, { ms: run.ms, usage: run.usage, cost: cost.amount, costUnit: cost.unit, credits: cost.unit === 'credits' ? cost.amount : null, exitCode: run.exitCode, final: run.final, check, changed: ch.all, errors: run.errors, bridge: run.bridge });
  if (run.bridgeNote) { j.notes.push(run.bridgeNote); log('bridge', j.id, run.bridgeNote); }
  j.final = run.final; j.check = check; j.changed = [...new Set([...(j.changed || []), ...ch.all])];
  if (cost.unit === 'credits') j.credits = (j.credits || 0) + (cost.amount || 0); else j.usd = (j.usd || 0) + (cost.amount || 0);
  j.costUnit = cost.unit;
  j.usage = sumUsage(j.usage, run.usage);
  if (cost.amount == null && !j.notes.some((x) => x.startsWith('no price'))) j.notes.push(`no price known for ${j.model}: cost shown as unknown, not 0 (add one under prices in config.json)`);
  if (/^\s*(BLOCKED|UNSURE):/mi.test(run.final || '')) check.warnings.push('worker_flagged: the worker said BLOCKED/UNSURE; read its doubts');

  // a soft give-up gets one automatic push in the same thread before Claude sees it (costs worker credit, not Claude tokens)
  if (!limitHit && j.threadId && (j.nudges || 0) < (cfg.autoNudges ?? 1) && softGiveUp(run)) {
    j.nudges = (j.nudges || 0) + 1;
    round.nudged = true;
    j.notes.push(`round ${n}: the worker gave up without a real blocker ("${(run.final || 'no answer').replace(/\s+/g, ' ').slice(0, 90)}"), so Wingman pushed it to keep going`);
    push('alert', { ts: Date.now(), level: 'warn', text: `${j.model} gave up on "${j.title.slice(0, 50)}" without a real blocker. Wingman pushed it to keep going (auto-nudge ${j.nudges}).` });
    j.status = 'queued'; lanes[lane]--;
    queue.unshift({ id: j.id, prompt: NUDGE, resume: true, nudge: true });
    changed(j); pump();
    return;
  }
  if (run.cancelled) j.status = 'cancelled';
  else if (!check.ok) j.status = 'failed-check';
  else j.status = 'done';

  // spot audit decision
  if (j.status === 'failed-check') { j.audit = true; j.auditReason = 'the automatic checks failed: find out whether the worker or the check is at fault'; }
  if (j.status === 'done') {
    const g = gate(card(), j.model, j.kind);
    const auditN = [...jobs.values()].filter((x) => x.model === j.model && x.status !== 'queued').length;
    j.audit = g.status !== 'trusted' || auditN % cfg.auditEvery === 0;
    j.auditReason = g.status !== 'trusted' ? `trust level "${g.status}": every job is audited` : `random spot audit (1 in ${cfg.auditEvery})`;
  }
  if (j.internal && j.status === 'done') { j.status = 'approved'; j.audit = false; j.review = { verdict: 'approve', auto: true, reason: 'internal planner step', at: Date.now() }; }
  if (j.worktree) worktreePatch(j);
  j.ended = Date.now();
  lanes[lane]--;
  changed(j);
  if (j.status === 'failed-check') log('check-fail', j.id, check.failed.join(' | '));
  pump();
}

function sumUsage(a, b) { if (!b) return a; const o = { ...(a || {}) }; for (const [k, v] of Object.entries(b)) if (typeof v === 'number') o[k] = (o[k] || 0) + v; return o; }

/** Start queued rounds while their lane has room (Codex and API workers have separate limits). */
function pump() {
  for (let i = 0; i < queue.length;) {
    const item = queue[i]; const j = jobs.get(item.id);
    if (!j) { queue.splice(i, 1); continue; }
    const lane = laneOf(j.ref);
    if (lanes[lane] >= laneMax(lane)) { i++; continue; }
    queue.splice(i, 1);
    runRound(item).catch((e) => { lanes[lane] = Math.max(0, lanes[lane] - 1); if (j) { j.status = 'failed'; j.notes.push('internal error: ' + e.message); changed(j); } log('ERR', e.stack); pump(); });
  }
}

function httpErr(code, msg) { const e = new Error(msg); e.code = code; return e; }

// ---------------- results for Claude ----------------
const TERMINAL = new Set(['done', 'failed-check', 'failed', 'cancelled', 'lost', 'approved', 'rejected']);
const costLine = (j) => (j.costUnit === 'usd' ? { usd_est: j.usd != null ? +j.usd.toFixed(5) : null } : { credits_est: j.credits != null ? +j.credits.toFixed(4) : null });
function resultFor(j, full = false) {
  const seeIt = j.threadId && j.bridge === 'app' ? { thread: j.threadId, see_it_in_codex_app: `codex://threads/${j.threadId}` } : {};
  if (!TERMINAL.has(j.status)) return { id: j.id, status: j.status, model: j.model, tier: j.tier, round: j.rounds.length, lastEvent: events.get(j.id)?.at(-1)?.text || null, ...seeIt, ...(j.briefWarning ? { warning: j.briefWarning } : {}) };
  const r = j.rounds.at(-1) || {};
  const finalMax = full ? 40000 : 6000;
  const out = {
    id: j.id, status: j.status, model: j.model, tier: j.tier, kind: j.kind, trust: j.trust, round: j.rounds.length, maxRounds: cfg.maxRounds,
    seconds: r.ms ? Math.round(r.ms / 1000) : null, ...costLine(j),
    check: j.check ? { ok: j.check.ok, failed: j.check.failed, warnings: j.check.warnings } : null,
    audit: !!j.audit, ...(j.audit ? { audit_instruction: `SPOT AUDIT (${j.auditReason}): do not skim. Re-run the check yourself and read every changed file/line before approving.` } : {}),
    changed_files: (j.changed || []).slice(0, 60), cwd: j.cwd,
    ...(j.patch ? { patch: j.patch, apply_with: `git -C "${j.repo}" apply --3way "${j.patch}"`, diff_preview: j.diffPreview } : {}),
    notes: j.notes, ...seeIt, ...(j.nudges ? { auto_nudges: j.nudges } : {}),
    final: (j.final || '').length > finalMax ? j.final.slice(0, finalMax) + `\n…[truncated; full text: wingman_result id=${j.id} full=true]` : j.final,
  };
  if (['done', 'failed-check'].includes(j.status) && !j.internal) out.next = `Review now: wingman_review {id:"${j.id}", verdict: approve|revise|reject, scores:{correct,complete,followed_brief 1-5}, reason, critique (for revise)}. A job is not finished until it is reviewed.`;
  return out;
}

function waitFor(ids, timeoutMs) {
  return new Promise((resolve) => {
    const check = () => {
      const list = ids.map((id) => jobs.get(id)).filter(Boolean);
      if (list.length && list.every((j) => TERMINAL.has(j.status))) { done(); return true; }
      return false;
    };
    const done = () => { clearTimeout(t); waiters.delete(check); resolve(ids.map((id) => (jobs.get(id) ? resultFor(jobs.get(id)) : { id, status: 'unknown' }))); };
    const t = setTimeout(() => { waiters.delete(check); resolve(ids.map((id) => (jobs.get(id) ? resultFor(jobs.get(id)) : { id, status: 'unknown' }))); }, timeoutMs);
    if (!check()) waiters.add(check);
  });
}

// ---------------- squads: lead plans, mid/light build (architect → editors) ----------------
const PLAN_SCHEMA = { type: 'object', required: ['plan', 'subtasks'], properties: {
  plan: { type: 'string' },
  subtasks: { type: 'array', items: { type: 'object', required: ['title', 'brief', 'importance', 'kind', 'write'], properties: {
    title: { type: 'string' }, brief: { type: 'string' }, importance: { type: 'string', enum: ['high', 'mid', 'low'] },
    kind: { type: 'string', enum: KINDS }, write: { type: 'boolean' } } } } } };
const IMPORTANCE_ROLE = { high: 'lead', mid: 'mid', low: 'light' };
const SQUAD_TERMINAL = new Set(['done', 'failed', 'lost', 'cancelled']);

function squadView(s) {
  const js = s.jobs.map((id) => jobs.get(id)).filter(Boolean);
  return { ...s, jobsInfo: js.map((j) => ({ id: j.id, title: j.title, status: j.status, model: j.model, tier: j.tier, importance: j.importance, internal: j.internal, kind: j.kind })) };
}
function squadChanged(s) { s.updated = Date.now(); saveSquad(s); push('squad', squadView(s)); for (const w of waiters) w(); }

/** body: { title, cwd, session, task? | subtasks?: [{title, brief, importance, kind, write, checkCmd, expectChanges, isolate, protect}], lead: 'model'|'claude', verify, isolate } */
function createSquad(body) {
  if (!body.cwd || !fs.existsSync(body.cwd)) throw httpErr(400, `cwd does not exist: ${body.cwd}`);
  if (!body.task && !body.subtasks?.length) throw httpErr(400, 'give a task (the lead model plans it) or a subtasks list');
  // the lead is the calling Claude chat: it plans, keeps the high-importance parts and checks the result itself
  const fromChat = !LOCAL_SESSIONS.has(body.session || 'unknown') && (body.session || 'unknown') !== 'unknown';
  const hostLead = leadIsHost() && fromChat && body.lead !== 'model';
  if (hostLead && !body.subtasks?.length) throw httpErr(400, 'The lead is this chat (Routing: Lead = This chat). Plan the task yourself and pass it as subtasks [{title, brief, importance, kind, write}]: high-importance parts come back to you, the rest go to mid and light.');
  const noPlanner = leadIsHost() && !body.subtasks?.length && !(cfg.fallbacks.lead || []).some((r) => !notReady(r));
  if (noPlanner) throw httpErr(400, 'The lead is your Claude chat, and no lead fallback is ready to plan from here. Ask Wingman from the Claude chat, write the parts yourself, or pick a lead model in the composer.');
  const s = {
    id: 's' + newId(), title: (body.title || body.task || body.subtasks[0].title || 'squad').split('\n')[0].slice(0, 120), session: body.session || 'unknown',
    cwd: path.resolve(body.cwd), lead: hostLead ? 'host' : body.lead === 'claude' || (!body.lead && cfg.squadLead === 'claude') ? 'claude' : 'model',
    task: String(body.task || '').slice(0, 4000) || undefined, verify: !!body.verify, isolate: !!body.isolate, status: 'planning', created: Date.now(), jobs: [], pending: [], forYou: [], plan: null, notes: [],
  };
  squads.set(s.id, s);
  if (body.subtasks?.length) { s.status = 'running'; s.plan = 'subtasks given by the manager'; enqueueSubtasks(s, body.subtasks); }
  else {
    let pj;
    try { pj = createJob({
      session: s.session, squad: s.id, internal: true, title: `Plan: ${s.title}`, role: 'squad lead (planner)', kind: 'plan', tier: 'lead',
      sandbox: 'read-only', cwd: s.cwd, schema: PLAN_SCHEMA,
      brief: `You are the LEAD of a small team of cheaper worker models. Study the code with your tools, then split this task into 2–8 self-contained subtasks that workers can do without seeing each other's work.\nFor each subtask give: a title; a complete brief (files, exact change, how to verify — the worker sees ONLY this brief); importance ("high" = hard / risky / architectural, goes to the strongest model; "mid" = normal coding; "low" = search, docs, boilerplate); kind; write (true if it changes files).\nOrder them so later ones may build on earlier ones. Put the overall approach in "plan".\n\nTASK:\n${body.task}`,
    }); } catch (e) { s.status = 'failed'; s.notes.push('the lead could not start: ' + e.message); squadChanged(s); throw e; }
    s.planner = pj.id; s.jobs.push(pj.id);
  }
  squadChanged(s);
  advanceSquad(s.id);
  return s;
}
function enqueueSubtasks(s, subs) {
  for (const t of subs.slice(0, 12)) {
    const importance = ['high', 'mid', 'low'].includes(t.importance) ? t.importance : 'mid';
    const st = { title: String(t.title || 'subtask').slice(0, 120), brief: String(t.brief || ''), importance, kind: KINDS.includes(t.kind) ? t.kind : 'other', write: !!(t.write ?? t.sandbox === 'workspace-write'), checkCmd: t.checkCmd || null, expectChanges: !!t.expectChanges, isolate: !!(t.isolate ?? s.isolate), protect: t.protect || [] };
    if (importance === 'high' && (s.lead === 'claude' || s.lead === 'host')) s.forYou.push(st);
    else s.pending.push(st);
  }
}
/** Start what can start: read-only subtasks in parallel, write subtasks one at a time (they share a folder). */
const advancing = new Set(); const again = new Set();
function advanceSquad(id) {
  if (advancing.has(id)) { again.add(id); return; }   // a job created below calls back in here: finish this pass first
  advancing.add(id);
  try { advanceSquadOnce(id); } finally { advancing.delete(id); }
  if (again.delete(id)) advanceSquad(id);
}
function advanceSquadOnce(id) {
  const s = squads.get(id);
  if (!s || SQUAD_TERMINAL.has(s.status)) return;
  const js = s.jobs.map((x) => jobs.get(x)).filter(Boolean);
  if (s.status === 'planning') {
    const pj = jobs.get(s.planner);
    if (!pj || !TERMINAL.has(pj.status)) return;
    let plan = null; try { plan = JSON.parse(pj.final); } catch { /* bad */ }
    if (!plan?.subtasks?.length || !['approved', 'done'].includes(pj.status)) { s.status = 'failed'; s.notes.push(`the lead (${pj.model}) did not return a usable plan: ${(pj.check?.failed || []).join('; ') || pj.status}`); squadChanged(s); return; }
    s.plan = plan.plan; s.status = 'running';
    enqueueSubtasks(s, plan.subtasks);
  }
  if (s.status === 'running') {
    const writing = js.some((j) => !j.internal && j.sandbox === 'workspace-write' && !j.worktree && !TERMINAL.has(j.status));
    let startedWrite = writing;
    for (let i = 0; i < s.pending.length;) {
      const t = s.pending[i];
      const shared = t.write && !t.isolate;
      if (shared && startedWrite) { i++; continue; }
      s.pending.splice(i, 1);
      try {
        const j = createJob({ session: s.session, squad: s.id, title: t.title, role: `squad ${IMPORTANCE_ROLE[t.importance]} (${t.importance})`, kind: t.kind, tier: IMPORTANCE_ROLE[t.importance], importance: t.importance,
          sandbox: t.write ? 'workspace-write' : 'read-only', cwd: s.cwd, brief: t.brief + (s.plan ? `\n\nTeam plan (for context; do only YOUR subtask): ${String(s.plan).slice(0, 12000)}` : ''), checkCmd: t.checkCmd, expectChanges: t.expectChanges, isolate: t.isolate, protect: t.protect });
        s.jobs.push(j.id);
        if (shared) startedWrite = true;
      } catch (e) { s.notes.push(`could not start "${t.title}": ${e.message}`); s.failedToStart = (s.failedToStart || 0) + 1; }
    }
    const all = s.jobs.map((x) => jobs.get(x)).filter(Boolean);
    if (!s.pending.length && all.every((j) => TERMINAL.has(j.status))) {
      if (s.verify && !s.verifier && s.lead === 'host') { s.notes.push('final check: yours. The lead is this chat, so read the parts with wingman_result and check the combined work'); s.status = 'done'; s.ended = Date.now(); }
      else if (s.verify && !s.verifier) {
        const work = all.filter((j) => !j.internal).map((j) => `## ${j.title} [${j.model}, ${j.status}]\nChanged: ${(j.changed || []).join(', ') || 'nothing'}\nReport: ${(j.final || '').slice(0, 20000)}`).join('\n\n');
        const vj = createJob({ session: s.session, squad: s.id, internal: true, title: `Verify: ${s.title}`, role: 'squad lead (verifier)', kind: 'review', tier: 'lead', sandbox: 'read-only', cwd: s.cwd,
          brief: `You are the LEAD. Your team finished the subtasks below. Check the real files with your tools: does the combined work do the task, are there conflicts or gaps between the parts? List problems with file and line, or say it is complete.\n\nPlan: ${s.plan}\n\n${work}` });
        s.verifier = vj.id; s.jobs.push(vj.id); s.status = 'verifying';
      } else { s.status = 'done'; s.ended = Date.now(); }
    }
  } else if (s.status === 'verifying') {
    const vj = jobs.get(s.verifier);
    if (vj && TERMINAL.has(vj.status)) { s.status = 'done'; s.ended = Date.now(); s.verdict = vj.final; }
  }
  squadChanged(s);
}
function squadResult(s) {
  const js = s.jobs.map((id) => jobs.get(id)).filter(Boolean);
  return {
    id: s.id, status: s.status, title: s.title, lead: s.lead, plan: s.plan, notes: s.notes,
    ...(s.forYou.length ? { for_you: s.forYou, for_you_note: 'These subtasks were marked HIGH importance and your squad lead is Claude: do them yourself.' } : {}),
    pending: s.pending.map((t) => t.title), jobs: js.filter((j) => !j.internal).map((j) => resultFor(j)),
    ...(s.verdict ? { lead_verdict: s.verdict } : {}),
    next: SQUAD_TERMINAL.has(s.status) ? 'Review every job with wingman_review (the squad is not done until each job is reviewed).' : `Still working. wingman_wait {squad:"${s.id}"} waits for it.`,
  };
}
function waitSquad(id, timeoutMs) {
  return new Promise((resolve) => {
    const check = () => { const s = squads.get(id); if (!s || SQUAD_TERMINAL.has(s.status)) { finish(); return true; } return false; };
    const finish = () => { clearTimeout(t); waiters.delete(check); const s = squads.get(id); resolve(s ? squadResult(s) : { id, status: 'unknown' }); };
    const t = setTimeout(finish, timeoutMs);
    if (!check()) waiters.add(check);
  });
}

// ---------------- consensus: one question, several models, side by side ----------------
async function consensus(body) {
  const q = String(body.question || '').trim();
  if (q.length < 10) throw httpErr(400, 'question is required');
  let refs = (body.models?.length ? body.models : ['lead', 'mid', 'light']).map((m) => (ROLES.includes(m) ? cfg.roles[m] : m)).filter(Boolean).map((r) => parseRef(r).ref);
  refs = [...new Set(refs)].slice(0, 6);
  let ctx = '';
  if (body.cwd && body.files?.length) {
    for (const f of body.files.slice(0, 12)) {
      const abs = path.resolve(body.cwd, f); const rel = path.relative(path.resolve(body.cwd), abs);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      try { ctx += `\n\n=== ${rel} ===\n${fs.readFileSync(abs, 'utf8').slice(0, 100000)}`; } catch { /* skip */ }
      if (ctx.length > 300000) break;
    }
  }
  const prompt = `${q}${ctx ? `\n\nContext files:${ctx}` : ''}\n\nGive your own independent answer: a clear position first, then the reasons, then risks. Be concrete.`;
  const run = { id: 'c' + newId(), ts: Date.now(), question: q.slice(0, 500), session: body.session || 'unknown', answers: [], credits: 0, usd: 0, status: 'running' };
  consensusRuns.push(run); if (consensusRuns.length > 50) consensusRuns.shift();
  push('consensus', run);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wingman-ask-'));
  await Promise.all(refs.map(async (ref) => {
    const key = refKey(ref); const t0 = Date.now();
    try {
      let text, usage;
      if (parseRef(ref).provider === 'codex') {
        const r = await runCodex({ prompt, model: parseRef(ref).model, effort: 'medium', sandbox: 'read-only', cwd: body.cwd && fs.existsSync(body.cwd) ? body.cwd : tmp, outFile: path.join(tmp, `${key}.txt`), timeoutMs: 6 * 60e3, bridge: 'exec' });
        if (r.exitCode !== 0) throw new Error(r.errors.join(' ').slice(0, 300) || `exit ${r.exitCode}`);
        text = r.final; usage = r.usage;
      } else if (isClaudeProvider(parseRef(ref).provider)) {
        const r = await runClaude({ prompt, source: sourceOf(parseRef(ref).provider), model: parseRef(ref).model, sandbox: 'read-only', cwd: body.cwd && fs.existsSync(body.cwd) ? body.cwd : tmp, timeoutMs: 6 * 60e3, persist: false });
        if (r.exitCode !== 0 || !r.final) throw new Error(r.errors.join(' ').slice(0, 300) || `exit ${r.exitCode}`);
        text = r.final; usage = r.usage;
      } else ({ text, usage } = await ask(ref, prompt));
      const cost = costFor(ref, usage, cfg);
      if (cost.unit === 'credits') run.credits += cost.amount || 0; else run.usd += cost.amount || 0;
      run.answers.push({ model: key, ok: true, text, seconds: Math.round((Date.now() - t0) / 1000), cost: cost.amount, unit: cost.unit });
    } catch (e) { run.answers.push({ model: key, ok: false, error: String(e.message || e).slice(0, 300), seconds: Math.round((Date.now() - t0) / 1000) }); }
    push('consensus', run);
  }));
  fs.rmSync(tmp, { recursive: true, force: true });
  run.status = 'done';
  push('consensus', run);
  return { ...run, next: 'Compare the answers yourself: where they agree is likely solid; where they differ, check the code before deciding.' };
}

// ---------------- canaries ----------------
function maybeDailyCanary(ref) {
  if (!cfg.canaryDaily) return;
  const key = refKey(ref); const d = today();
  if (canaries.some((c) => c.model === key && dayOf(c.ts) === d)) return;
  if (canaryQueue.includes(ref)) return;
  startCanary(ref);
}
function startCanary(ref) {
  if (isHostRef(ref)) throw httpErr(400, 'The lead is this chat: there is no worker to examine. Pick a model for the exam.');
  ref = parseRef(ref).ref;
  canaryQueue.push(ref);
  if (!canaryBusy) nextCanary();
  return { queued: refKey(ref) };
}
async function nextCanary() {
  const ref = canaryQueue.shift();
  if (!ref) { canaryBusy = false; return; }
  canaryBusy = true;
  const key = refKey(ref); const p = parseRef(ref);
  const run = { id: newId(), model: key, ref, ts: Date.now(), done: false, results: [], credits: 0, usd: 0 };
  canaries.push(run);
  push('canary', run);
  const base = path.join(DATA_DIR, 'canary', `${today()}-${key.replace(/[^\w.-]+/g, '_')}-${run.id}`);
  const tierKey = p.provider === 'codex' ? Object.keys(cfg.models).find((k) => cfg.models[k] === p.model) : null;
  for (const c of CANARIES) {
    const dir = path.join(base, c.id); fs.mkdirSync(dir, { recursive: true });
    let ctx = {}; try { ctx = c.setup(dir) || {}; } catch (e) { run.results.push({ id: c.id, ok: false, detail: 'setup failed ' + e.message }); continue; }
    let schemaFile = null;
    if (c.schema) { schemaFile = path.join(base, c.id + '.schema.json'); fs.writeFileSync(schemaFile, JSON.stringify(c.schema)); }
    const r = await runWorker(ref, { prompt: `${houseRules()}${c.schema ? SCHEMA_RULE : ''}\n\n--- TASK ---\n${c.prompt}\n`, effort: cfg.effort[p.model] || cfg.effort[tierKey] || 'auto', sandbox: c.sandbox, cwd: dir, schemaFile, jobId: `canary-${run.id}-${c.id}`, outFile: path.join(base, c.id + '.last.txt'), timeoutMs: 5 * 60e3, bridge: 'exec' }); // exams stay out of the Codex app's sidebar
    let ok = false, detail = '';
    try { [ok, detail] = c.grade(dir, r, ctx); } catch (e) { detail = 'grade error ' + e.message; }
    if (r.exitCode !== 0 || r.timedOut) { ok = false; detail = `run failed (exit ${r.exitCode}${r.timedOut ? ', timeout' : ''}) ${r.errors.join(' ').slice(0, 120)}`; }
    const cost = costFor(ref, r.usage, cfg);
    if (cost.unit === 'credits') run.credits += cost.amount || 0; else run.usd += cost.amount || 0;
    run.results.push({ id: c.id, ok, detail: String(detail || '').slice(0, 160), seconds: Math.round(r.ms / 1000), cost: cost.amount, unit: cost.unit, ranModel: !!r.usage || !!r.final });
    push('canary', run);
    if (r.errors.some((e) => LIMIT_RE.test(e))) { run.results.push({ id: 'aborted', ok: false, detail: 'usage limit hit' }); break; }
  }
  const pass = run.results.filter((x) => x.ok).length;
  run.score = `${pass}/${CANARIES.length}`;
  const prev = canaries.filter((c) => c.model === key && c.done && !c.broken && c.id !== run.id).map((c) => parseInt(c.score));
  run.baseline = prev.length ? Math.max(...prev.slice(-5)) : null;
  run.passed = pass >= CANARIES.length - 1 && (run.baseline == null || pass >= run.baseline - 1);
  // the model never got to answer any exam (Codex itself failed: bad path, update, sign-in): no verdict on the model
  run.broken = !pass && run.results.every((x) => x.id === 'aborted' || !x.ranModel);
  run.done = true;
  fs.writeFileSync(`${base}.json`, JSON.stringify(run, null, 1));
  if (run.broken) alert('bad', `Canary exam could not run for ${key}: the worker app failed before the model answered (${run.results.find((x) => !x.ok)?.detail || 'no detail'}). The model is NOT benched; fix the setup (wingman doctor).`);
  else if (!run.passed) alert('bad', `Canary exam FAILED for ${key}: ${run.score} (baseline ${run.baseline ?? 'n/a'}). It is benched until it passes again. Failed: ${run.results.filter((x) => !x.ok).map((x) => x.id).join(', ')}`);
  else {
    const benched = card().rows.filter((r) => r.model === key && r.status === 'benched');
    for (const b of benched) state.resets[b.key] = Date.now();
    if (benched.length) { saveState(); alert('info', `${key} passed the canary exam (${run.score}). Back on PROBATION for: ${benched.map((b) => b.kind).join(', ')}.`); }
    else alert('info', `Canary exam passed for ${key}: ${run.score}.`);
  }
  push('canary', run); push('card', card());
  nextCanary();
}

// ---------------- steps (Claude side) ----------------
function addStep(s) {
  if (!isOn(s.session)) return false; // Wingman is not on in this chat: ignore its steps
  touch();
  const st = { ts: Date.now(), ...s };
  steps.push(st); if (steps.length > 3000) steps.shift();
  fs.appendFile(path.join(DATA_DIR, 'steps', today() + '.jsonl'), JSON.stringify(st) + '\n', () => {});
  push('step', st);
  return true;
}

function sessions() {
  const m = new Map();
  const touchS = (id, ts) => { if (!id) return null; if (!m.has(id)) m.set(id, { id, first: ts, last: ts, steps: 0, jobs: 0, credits: 0, usd: 0, crew: {}, cwd: null, manager: null }); const s = m.get(id); s.first = Math.min(s.first, ts); s.last = Math.max(s.last, ts); return s; };
  for (const st of steps) {
    const s = touchS(st.session, st.ts); if (!s) continue;
    s.steps++; if (st.cwd) s.cwd = st.cwd; if (st.manager) s.manager = st.manager;
    if (st.agent) s.crew[`Claude subagent: ${st.agent}`] = 'Claude';
  }
  for (const j of jobs.values()) {
    const s = touchS(j.session, j.created); if (!s) continue;
    s.jobs++; s.credits += j.credits || 0; s.usd += j.usd || 0; if (j.manager) s.manager = j.manager;
    s.crew[`${j.role} (${j.model})`] = j.provider === 'codex' || !j.provider ? 'Codex' : isClaudeProvider(j.provider) ? CLAUDE_SOURCES[sourceOf(j.provider)].label : j.provider;
  }
  return [...m.values()].sort((a, b) => b.last - a.last);
}

// ---------------- settings the dashboard may change ----------------
const CFG_KEYS = ['roles', 'fallbacks', 'routing', 'squadLead', 'prices', 'dailyCreditCap', 'dailyUsdCap', 'maxParallel', 'maxParallelApi', 'maxParallelClaude', 'bridge', 'openCodexApp', 'autoNudges', 'canaryDaily', 'jobTimeoutMin', 'apiMaxSteps', 'models', 'effort', 'roleEffort', 'modelCheckHours', 'autoUpgrade'];
function updateConfig(b) {
  const patch = {};
  for (const k of CFG_KEYS) if (b[k] !== undefined) patch[k] = b[k];
  if (patch.roles) for (const [r, v] of Object.entries(patch.roles)) { if (!ROLES.includes(r)) throw httpErr(400, `unknown role ${r}`); patch.roles[r] = checkRef(v, r); }
  if (patch.fallbacks) for (const [r, v] of Object.entries(patch.fallbacks)) { if (!ROLES.includes(r) || !Array.isArray(v)) throw httpErr(400, 'fallbacks: { lead|mid|light: [refs] }'); patch.fallbacks[r] = [...new Set(v.map((x) => checkRef(x, r + ' fallback')))].filter((x) => x !== (patch.roles?.[r] || cfg.roles[r])).slice(0, 5); }
  if (patch.routing) for (const [k, v] of Object.entries(patch.routing)) if (!KINDS.includes(k) || !ROLES.includes(v)) throw httpErr(400, `routing: ${k} → ${v} (kinds: ${KINDS.join(', ')}; roles: ${ROLES.join(', ')})`);
  if (patch.autoUpgrade !== undefined) patch.autoUpgrade = patch.autoUpgrade === true || patch.autoUpgrade === 'true';
  if (patch.roleEffort) { const okE = ['auto', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']; for (const [k, v] of Object.entries(patch.roleEffort)) if (!['lead', 'mid', 'light'].includes(k) || !okE.includes(v)) throw httpErr(400, `roleEffort: ${k} = ${v} is not a role and level (${okE.join(', ')})`); }
  for (const k of ['dailyCreditCap', 'dailyUsdCap', 'maxParallel', 'maxParallelApi', 'maxParallelClaude', 'autoNudges', 'jobTimeoutMin', 'apiMaxSteps', 'modelCheckHours']) if (patch[k] !== undefined && !(Number(patch[k]) >= 0)) throw httpErr(400, `${k} must be a number ≥ 0`); else if (patch[k] !== undefined) patch[k] = Number(patch[k]);
  saveConfig(patch);
  cfg = loadConfig();
  push('cfg', publicCfg());
  pump();
  return publicCfg();
}
/** A model ref for a role: "provider:model" with a known provider. Role names (lead, mid…) are refused. */
function checkRef(v, where) {
  const s = String(v || '').trim();
  if (!s) throw httpErr(400, `${where}: pick a model`);
  if (isHostRef(s)) { if (where !== 'lead') throw httpErr(400, `${where}: "This chat" can only be the lead (it is the Claude chat itself)`); return HOST_REF; }
  if (ROLES.includes(s) || s === 'auto') throw httpErr(400, `${where}: "${s}" is a role, not a model. Pick a model such as codex:gpt-6-luna, claude:sonnet or claudeapp:opus.`);
  const p = parseRef(s);
  if (!p.model) throw httpErr(400, `${where}: "${s}" has no model name after the colon`);
  if (!ENGINES.has(p.provider) && !PRESETS[p.provider] && !listProviders().some((x) => x.id === p.provider)) throw httpErr(400, `${where}: no provider called "${p.provider}". Add it first (Providers page, or "Add a gateway" in the model picker).`);
  return p.ref;
}
/** Every model the user can pick, grouped by where it comes from, with whether it can run now. */
const CODEX_NOTES = { 'gpt-6-luna': 'light, cheapest', 'gpt-6.1-terra': 'balanced', 'gpt-6.2-sol': 'strong', 'gpt-6.3-astra': 'strongest' };
function modelCatalog() {
  const groups = [];
  const hs = hostSummary();
  groups.push({ id: 'host', label: HOST_LABEL, sub: hs.live ? (hs.app ? 'your Claude app chat, signed in' : 'your Claude Code chat, signed in') : 'the Claude chat that uses Wingman', kind: 'host', state: 'ready', leadOnly: true,
    why: null, models: [{ id: 'chat', ref: HOST_REF, note: 'lead only: ' + HOST_NOTE }] });
  const cx = hasCodex();
  groups.push({ id: 'codex', label: 'Codex', sub: 'your ChatGPT login', kind: 'engine', state: cx ? 'ready' : 'missing', why: cx ? null : 'Install the Codex CLI (npm i -g @openai/codex), then run: codex login',
    models: codexList() });
  const cs = claudeState('cli');
  groups.push({ id: 'claude', label: 'Claude Code CLI', sub: 'the claude command you installed', kind: 'engine', engine: 'cli', state: !cs.installed ? 'missing' : cs.loggedIn === false ? 'signin' : 'ready',
    path: cs.path, why: !cs.installed ? 'Install Claude Code (claude.com/claude-code), then run claude once to sign in' : cs.loggedIn === false ? (cs.expired ? 'The saved sign-in for workers expired. Sign in once (wingman claude login): it covers both Claude engines' : 'Workers need one sign-in (wingman claude login): it covers both Claude engines') : null,
    models: claudeList('claude') });
  const ca = claudeState('app');
  groups.push({ id: 'claudeapp', label: 'Claude app', sub: ca.version ? `built into the Claude desktop app · Claude Code ${ca.version}` : 'the Claude desktop app (Windows, macOS, Linux)', kind: 'engine', engine: 'app',
    state: !ca.installed ? 'missing' : ca.loggedIn === false ? 'signin' : 'ready', path: ca.path, version: ca.version,
    why: !ca.installed ? (ca.appFound ? 'Open the Code tab in the Claude app once so it downloads its Claude Code' : 'Install the Claude desktop app (claude.com/download)')
      : ca.loggedIn === false ? 'Your Claude app is signed in, but it keeps that login for its own chats. Workers need one shared sign-in (wingman claude login)' + (ca.expired ? ': the saved one expired' : '') : null,
    models: claudeList('claudeapp') });
  const have = new Set();
  for (const p of listProviders()) {
    if (ENGINES.has(p.id)) continue;
    have.add(p.id);
    groups.push({ id: p.id, label: p.label || p.id, sub: p.local ? 'on this machine' : (p.baseUrl || '').replace(/^https?:\/\//, '').replace(/\/v1$/, ''), kind: 'provider', preset: p.preset,
      state: p.enabled === false ? 'off' : p.hasKey ? 'ready' : 'nokey', why: p.enabled === false ? 'Switched off on the Providers page' : p.hasKey ? null : 'No API key yet',
      models: (p.models || []).map((m) => ({ id: m, ref: `${p.id}:${m}`, isNew: isNewModel(discovery().models[`${p.id}:${m}`]) })),
      more: discovered(p.id).filter((m) => !(p.models || []).includes(m.id)).map((m) => ({ id: m.id, ref: m.ref, note: m.name || '', isNew: m.isNew })) });
  }
  for (const [id, pre] of Object.entries(PRESETS)) {
    if (have.has(id) || id === 'custom') continue;
    groups.push({ id, label: pre.label, sub: pre.local ? 'on this machine' : 'not connected yet', kind: 'preset', state: 'add', baseUrl: pre.baseUrl, keyEnv: pre.keyEnv || null, noKey: !!pre.noKey, local: !!pre.local,
      why: pre.noKey ? 'Connect it to use its models' : 'Add an API key to use these', models: (pre.models || []).map((m) => ({ id: m, ref: `${id}:${m}` })) });
  }
  return { groups, roles: cfg.roles, fallbacks: cfg.fallbacks, discovery: discoverySummary() };
}
/** Codex models: the live list the Codex CLI cached for the user's plan; the built-in four until there is one. */
function codexList() {
  const live = discovered('codex');
  const tierNote = (m) => CODEX_NOTES[m] || '';
  if (live.length) return live.map((m) => ({ id: m.id, ref: m.ref, note: tierNote(m.id) || m.note || '', isNew: m.isNew }));
  return Object.values(cfg.models).map((m) => ({ id: m, ref: 'codex:' + m, note: tierNote(m) }));
}
/** Claude: the always-newest aliases first, then pinned models (from Anthropic's list when a key is there). */
function claudeList(prov = 'claude') {
  const aliases = CLAUDE_MODELS.filter((m) => !m.id.startsWith('claude-')).map((m) => ({ id: m.id, ref: prov + ':' + m.id, note: m.note }));
  const live = discovered('claude').filter((m) => m.id.startsWith('claude-'));
  const pinned = live.length ? live.map((m) => ({ id: m.id, ref: prov + ':' + m.id, note: m.name || CLAUDE_MODELS.find((x) => x.id === m.id)?.note || 'pinned', isNew: m.isNew }))
    : CLAUDE_MODELS.filter((m) => m.id.startsWith('claude-')).map((m) => ({ id: m.id, ref: prov + ':' + m.id, note: m.note }));
  return [...aliases, ...pinned];
}
const savedModels = (prov) => (prov === 'codex' ? Object.values(cfg.models) : isClaudeProvider(prov) ? CLAUDE_MODELS.map((m) => m.id) : listProviders().find((x) => x.id === prov)?.models || []);
function discoverySummary() {
  const d = discovery();
  return { checkedAt: d.checkedAt, running: isDiscovering(), sources: d.sources, everyHours: cfg.modelCheckHours ?? 12, autoUpgrade: !!cfg.autoUpgrade,
    newCount: Object.values(d.models).filter(isNewModel).length, upgrades: findUpgrades(cfg, savedModels) };
}
/** Check every source for new models; then offer (or, with autoUpgrade, make) the upgrades. */
async function runDiscovery(why) {
  const wasRunning = isDiscovering();
  await discover();
  if (wasRunning) return discoverySummary();
  const sum = discoverySummary();
  log('models checked', why, Object.entries(sum.sources).map(([k, v]) => `${k}:${v.ok ? v.count : 'error'}`).join(' '), 'upgrades', sum.upgrades.length);
  if (sum.upgrades.length && cfg.autoUpgrade) {
    saveConfig(applyUpgrades(cfg, sum.upgrades)); cfg = loadConfig(); push('cfg', publicCfg());
    alert('info', 'Switched to newer models: ' + sum.upgrades.map((u) => `${u.from} → ${u.to}`).join(', '));
  }
  push('models', discoverySummary());
  return discoverySummary();
}
function publicCfg() {
  return { maxParallelClaude: cfg.maxParallelClaude ?? 2, dailyCreditCap: cfg.dailyCreditCap, dailyUsdCap: cfg.dailyUsdCap, maxParallel: cfg.maxParallel, maxParallelApi: cfg.maxParallelApi, models: cfg.models, effort: cfg.effort, roleEffort: cfg.roleEffort, bridge: cfg.bridge, openCodexApp: cfg.openCodexApp, autoNudges: cfg.autoNudges,
    roles: cfg.roles, fallbacks: cfg.fallbacks, routing: cfg.routing, squadLead: cfg.squadLead, prices: cfg.prices, kinds: KINDS, canaryDaily: cfg.canaryDaily, jobTimeoutMin: cfg.jobTimeoutMin, apiMaxSteps: cfg.apiMaxSteps, modelCheckHours: cfg.modelCheckHours ?? 12, autoUpgrade: !!cfg.autoUpgrade };
}

// ---------------- HTTP ----------------
function body(req) {
  return new Promise((resolve, reject) => {
    let b = ''; req.on('data', (c) => { b += c; if (b.length > 4e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { reject(httpErr(400, 'bad JSON')); } });
  });
}
function send(res, code, obj) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); }
const STATIC = { woff2: 'font/woff2', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', webmanifest: 'application/manifest+json', ico: 'image/x-icon' };
const okHost = (h) => new RegExp(`^(127\\.0\\.0\\.1|localhost|\\[::1\\]):${cfg.port}$`).test(String(h || ''));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  // DNS-rebinding guard: only answer requests addressed to this machine by name or loopback IP
  if (!okHost(req.headers.host)) return send(res, 421, { error: 'wrong host' });
  const authed = req.headers['x-wingman-token'] === TOKEN;
  try {
    if (req.method === 'GET' && p === '/health') return send(res, 200, { ok: true, pid: process.pid, version: VERSION, os: OS, running: runningCount(), queued: queue.length });
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      const html = fs.readFileSync(path.join(ROOT_DIR, 'dashboard', 'index.html'), 'utf8').replace('__WINGMAN_TOKEN__', TOKEN);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' }); return res.end(html);
    }
    if (req.method === 'GET' && /^\/((fonts|icons)\/[\w.-]+\.(woff2|txt|png|svg|ico)|icon\.svg|manifest\.webmanifest)$/.test(p)) {
      const fp = path.join(ROOT_DIR, 'dashboard', ...p.slice(1).split('/'));
      if (!fs.existsSync(fp)) return send(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': STATIC[p.split('.').pop()], 'cache-control': 'max-age=86400' }); return res.end(fs.readFileSync(fp));
    }
    if (req.method === 'GET' && p === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('retry: 2000\n\n'); res.write(`data: ${JSON.stringify({ t: 'claude', data: { claude: claudeState('cli'), claudeApp: claudeState('app') } })}\n\n`); sse.add(res); req.on('close', () => sse.delete(res)); return;
    }
    if (req.method === 'GET' && p === '/api/state') {
      const sess = url.searchParams.get('session');
      const js = [...jobs.values()].filter((j) => !sess || j.session === sess).sort((a, b) => b.created - a.created).slice(0, 300).map(summary);
      const spent = spentToday();
      return send(res, 200, {
        version: VERSION, os: OS, codex: hasCodex(), claude: claudeState('cli'), claudeApp: claudeState('app'), host: hostSummary(),
        jobs: js, squads: [...squads.values()].sort((a, b) => b.created - a.created).slice(0, 60).map(squadView), consensus: consensusRuns.slice(-20),
        steps: steps.filter((s) => !sess || s.session === sess).slice(-600), sessions: sessions(), card: card(),
        canaries: canaries.slice(-40), alerts: alerts.slice(-50), creditsToday: spent.credits, usdToday: spent.usd, cfg: publicCfg(),
        providers: listProviders(), running: runningCount(), lanes, queued: queue.length, paused: state.paused, recipes: recipeList(), gitViews: GIT_PANEL,
      });
    }
    let m;
    if (req.method === 'GET' && (m = p.match(/^\/api\/jobs\/([\w-]+)$/))) {
      const j = jobs.get(m[1]); if (!j) return send(res, 404, { error: 'no such job' });
      let evs = []; try { evs = fs.readFileSync(evFile(j.id), 'utf8').trim().split('\n').slice(-800).map((l) => JSON.parse(l)); } catch { /* */ }
      return send(res, 200, { job: j, events: evs, result: resultFor(j, url.searchParams.get('full') === 'true') });
    }
    if (req.method === 'GET' && (m = p.match(/^\/api\/squads\/([\w-]+)$/))) {
      const s = squads.get(m[1]); if (!s) return send(res, 404, { error: 'no such squad' });
      return send(res, 200, squadResult(s));
    }
    if (req.method === 'GET' && p === '/api/bridge') return send(res, 200, { route: cfg.bridge, openCodexApp: cfg.openCodexApp, ...bridgeInfo(url.searchParams.get('fresh') === '1') });
    if (req.method === 'GET' && req.headers['x-wingman-session']) touch(); // reading never switches a chat on
    if (req.method === 'GET' && p === '/api/chats') return send(res, 200, { chats: recentChats(Number(url.searchParams.get('days') || 3)) });
    if (req.method === 'GET' && p === '/api/wait') {
      const t = Math.min(Number(url.searchParams.get('timeout') || 300), 1200) * 1000;
      if (url.searchParams.get('squad')) return send(res, 200, { squad: await waitSquad(url.searchParams.get('squad'), t) });
      const ids = (url.searchParams.get('ids') || '').split(',').filter(Boolean);
      return send(res, 200, { results: await waitFor(ids, t) });
    }
    // reading providers, models and repos needs the token too (the dashboard and the tools have it)
    if (req.method === 'GET' && p.startsWith('/api/') && !authed) return send(res, 403, { error: 'bad token' });
    if (req.method === 'GET' && p === '/api/providers') return send(res, 200, { providers: listProviders(), presets: PRESETS });
    if (req.method === 'GET' && p === '/api/models') { if (url.searchParams.get('fresh') === '1' && ['cli', 'app'].some((x) => claudeAuthAge(x) > 60e3 || claudeState(x).loggedIn !== true)) await Promise.race([refreshAllClaudeAuth(), new Promise((r) => setTimeout(r, 8e3))]); return send(res, 200, modelCatalog()); }
    if (req.method === 'GET' && (m = p.match(/^\/api\/providers\/([\w-]+)\/models$/))) return send(res, 200, { models: await listModels(m[1]) });
    if (req.method === 'GET' && p === '/api/recipes') return send(res, 200, { recipes: recipeList() });
    if (req.method === 'GET' && p === '/api/git') {
      const cwd = url.searchParams.get('cwd');
      if (!cwd || !fs.existsSync(cwd) || !isGitRepo(cwd)) return send(res, 400, { error: 'not a git repository: ' + cwd });
      return send(res, 200, gitPanel(cwd, url.searchParams.get('cmd') || 'status'));
    }
    if (req.method === 'POST') {
      if (!authed) return send(res, 403, { error: 'bad token' });
      const b = await body(req);
      // the Wingman tools send x-wingman-session: any call from them opts that chat in. Hook posts carry no header and never opt in.
      if ((m = p.match(/^\/api\/chats\/([\w-]+)$/))) {
        const by = req.headers['x-wingman-session'] ? 'chat' : 'app';
        const c = setChat(m[1], !!b.on, by);
        log('chat', m[1], c.on ? 'ON' : 'OFF', 'by', by); push('chats', {});
        return send(res, 200, { ok: true, id: m[1], ...c });
      }
      const sess = req.headers['x-wingman-session'] || b.session;
      if (req.headers['x-wingman-session']) optIn(req.headers['x-wingman-session']); else if (p !== '/api/steps' && p !== '/api/host') optIn(b.session);
      if (sess && !b.session) b.session = sess;
      // opens a visible terminal on this machine running `claude auth login` (the user signs in there; Wingman never sees it)
      if (p === '/api/claude/login') { const src = b.engine === 'app' ? 'app' : 'cli'; try { return send(res, 200, openClaudeLogin(src)); } catch (e) { return send(res, 400, { error: e.message }); } }
      if (p === '/api/jobs') { mustBeOn(sess); return send(res, 200, resultFor(createJob(b))); }
      if (p === '/api/squads') { mustBeOn(sess); const s = createSquad(b); return send(res, 200, squadResult(s)); }
      if (p === '/api/consensus') { mustBeOn(sess); touch(); return send(res, 200, await consensus(b)); }
      if ((m = p.match(/^\/api\/recipes\/([\w-]+)$/))) {
        mustBeOn(sess);
        if (!b.cwd || !isGitRepo(b.cwd)) throw httpErr(400, 'recipes need cwd inside a git repository');
        if (!RECIPES[m[1]]) throw httpErr(404, 'no such recipe');
        return send(res, 200, resultFor(createJob(recipeJob(m[1], b))));
      }
      if (p.endsWith('/revise')) mustBeOn(sess);
      if ((m = p.match(/^\/api\/jobs\/([\w-]+)\/(revise|cancel|review)$/))) {
        const j = m[2] === 'revise' ? reviseJob(m[1], b.critique) : m[2] === 'cancel' ? cancelJob(m[1]) : reviewJob(m[1], b);
        return send(res, 200, resultFor(j));
      }
      if ((m = p.match(/^\/api\/squads\/([\w-]+)\/cancel$/))) {
        const s = squads.get(m[1]); if (!s) return send(res, 404, { error: 'no such squad' });
        s.pending = []; for (const id of s.jobs) { const j = jobs.get(id); if (j && !TERMINAL.has(j.status)) cancelJob(id); }
        s.status = 'cancelled'; squadChanged(s); return send(res, 200, squadResult(s));
      }
      if ((m = p.match(/^\/api\/jobs\/([\w-]+)\/open$/))) {
        const j = jobs.get(m[1]); if (!j) return send(res, 404, { error: 'no such job' });
        if (!j.threadId || j.provider !== 'codex') return send(res, 409, { error: 'this job has no Codex thread' });
        openThreadInApp(j.threadId); return send(res, 200, { ok: true, thread: j.threadId, hidden: j.bridge !== 'app' });
      }
      if (p === '/api/app/open') { openApp(); return send(res, 200, { ok: true }); }
      if (p === '/api/host') { seeHost(b.session, b.host); push('host', hostSummary()); return send(res, 200, { ok: true }); }
      if (p === '/api/steps') { if (b.host) { seeHost(b.session, b.host); delete b.host; } return send(res, 200, { ok: true, recorded: addStep(b) }); }
      if (p === '/api/canary') return send(res, 200, startCanary(b.model || cfg.roles.light));
      if (p === '/api/config') return send(res, 200, { cfg: updateConfig(b) });
      if (p === '/api/models/refresh') { await runDiscovery('by hand'); return send(res, 200, modelCatalog()); }
      if (p === '/api/models/upgrade') {
        const all = findUpgrades(cfg, savedModels);
        const pick = b.all ? all : all.filter((u) => u.from === b.from && (!b.to || u.to === b.to) && (b.role == null || u.role === b.role) && (b.index == null || u.index === Number(b.index)));
        if (!pick.length) throw httpErr(409, all.length ? 'that upgrade is no longer offered' : 'every role already uses the newest version');
        saveConfig(applyUpgrades(cfg, pick)); cfg = loadConfig(); push('cfg', publicCfg()); push('models', discoverySummary());
        return send(res, 200, { applied: pick, cfg: publicCfg() });
      }
      if (p === '/api/providers') { let pr; try { pr = saveProvider(b); } catch (e) { throw httpErr(400, e.message); } push('providers', listProviders()); return send(res, 200, { provider: pr }); }
      if ((m = p.match(/^\/api\/providers\/([\w-]+)\/test$/))) { const r = await testProvider(m[1], b.model); push('providers', listProviders()); return send(res, 200, r); }
      if ((m = p.match(/^\/api\/providers\/([\w-]+)\/delete$/))) { removeProvider(m[1]); push('providers', listProviders()); return send(res, 200, { ok: true }); }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.message });
  }
});

loadAll();
if (!hasCodex() && !listProviders().some((x) => x.id !== 'codex' && x.hasKey)) alert('warn', 'No worker engine yet: install the Codex CLI (npm i -g @openai/codex, then codex login) or add an API provider on the Providers page.');
server.on('error', (e) => { if (e.code === 'EADDRINUSE') { console.error('wingman broker already running'); process.exit(0); } throw e; });
// Optional: keep ~/.codex/AGENTS.md in step with a rules file of your own (cfg.codexRulesFile). Never replaces a file you wrote yourself.
function syncCodexRules() {
  try {
    const src = cfg.codexRulesFile;
    if (!src || !fs.existsSync(src)) return;
    const dst = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'AGENTS.md');
    const want = fs.readFileSync(src, 'utf8');
    const have = fs.existsSync(dst) ? fs.readFileSync(dst, 'utf8') : null;
    if (have === want) return;
    if (have != null && !have.includes('rules for Codex')) { log('codex rules: ~/.codex/AGENTS.md is the user\'s own file, not replacing it'); return; }
    fs.writeFileSync(dst, want); log('codex rules: refreshed', dst);
  } catch (e) { log('codex rules sync failed', e.message); }
}
syncCodexRules();
server.listen(cfg.port, '127.0.0.1', () => {
  fs.writeFileSync(path.join(DATA_DIR, 'token'), TOKEN, { mode: 0o600 });
  fs.writeFileSync(path.join(DATA_DIR, 'broker.pid'), String(process.pid));
  log('broker up on', cfg.port, 'pid', process.pid, 'v' + VERSION, OS);
  console.log(`wingman broker http://127.0.0.1:${cfg.port}`);
});
process.on('uncaughtException', (e) => log('UNCAUGHT', e.stack));
// Claude sign-in is checked in the background; tell open dashboards the answer as soon as it is known.
setTimeout(() => refreshAllClaudeAuth().then(() => push('claude', { claude: claudeState('cli'), claudeApp: claudeState('app') })).catch(() => {}), 500).unref();
// New models: check a few seconds after start, then whenever the last check is older than modelCheckHours.
const discoveryDue = () => { const h = Number(cfg.modelCheckHours ?? 12); const at = Date.parse(discovery().checkedAt || 0) || 0; return h > 0 && Date.now() - at > h * 3600e3; };
setTimeout(() => { if (discoveryDue()) runDiscovery('on start').catch((e) => log('model check failed', e.message)); }, 4e3).unref();
setInterval(() => { if (discoveryDue()) runDiscovery('scheduled').catch((e) => log('model check failed', e.message)); }, 10 * 60e3).unref();
// Optional by design: when nothing is happening the broker stops itself. The next Wingman call starts it again.
setInterval(() => {
  const busy = runningCount() > 0 || queue.length > 0 || canaryBusy || sse.size > 0 || consensusRuns.some((c) => c.status === 'running');
  if (busy) { touch(); return; }
  if (Date.now() - lastActive > (cfg.idleMin || 20) * 60e3) {
    log('idle for', cfg.idleMin, 'min: stopping');
    try { if (fs.readFileSync(path.join(DATA_DIR, 'broker.pid'), 'utf8').trim() === String(process.pid)) fs.unlinkSync(path.join(DATA_DIR, 'broker.pid')); } catch { /* */ }
    process.exit(0);
  }
}, 30e3).unref();
