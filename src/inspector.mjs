// Wing Inspector: deterministic checks on every job + scorecard / trust levels per model x task kind.
import { spawn } from 'node:child_process';
import { globToRe, relTo } from './snapshot.mjs';
import { killTree, treeOpts } from './platform.mjs';
import { envWithNode } from './config.mjs';

const REFUSAL = /\b(I can(?:not|'t)|I am unable|I'm unable|I was unable|unable to (?:complete|access|find|perform)|I don't have access)\b/i;

/** Minimal JSON-schema check (type, required, properties, items, enum). Returns list of problems. */
export function validateSchema(value, schema, at = '$') {
  const out = [];
  if (!schema || typeof schema !== 'object') return out;
  const t = schema.type;
  const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : Number.isInteger(v) ? 'integer' : typeof v);
  if (t) {
    const types = Array.isArray(t) ? t : [t];
    const actual = typeOf(value);
    const ok = types.some((x) => x === actual || (x === 'number' && actual === 'integer'));
    if (!ok) { out.push(`${at}: expected ${types.join('|')}, got ${actual}`); return out; }
  }
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) out.push(`${at}: not in enum`);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const r of schema.required || []) if (!(r in value)) out.push(`${at}.${r}: missing`);
    for (const [k, s] of Object.entries(schema.properties || {})) if (k in value) out.push(...validateSchema(value[k], s, `${at}.${k}`));
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => out.push(...validateSchema(v, schema.items, `${at}[${i}]`)));
  return out;
}

export function runCheckCmd(cmd, cwd, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd, shell: true, ...treeOpts(), env: envWithNode() });
    let out = '';
    const add = (c) => { if (out.length < 8000) out += c; };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const timer = setTimeout(() => { killTree(child.pid); out += '\n[check timed out]'; }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: out.slice(-4000) }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: String(e) }); });
  });
}

/**
 * job: { sandbox, schema, protect[], checkCmd, maxFiles }
 * run: result of runCodex; changes: diffSnap(before, after)
 */
export async function inspect(job, run, changes, cfg) {
  const checks = [];
  const add = (name, level, ok, detail = '') => checks.push({ name, level, ok, detail });

  add('finished', 'fail', run.exitCode === 0 && !run.timedOut && !run.cancelled,
    run.timedOut ? 'timed out' : run.cancelled ? 'cancelled' : `exit ${run.exitCode}`);
  add('no_errors', 'fail', run.errors.length === 0, run.errors.slice(0, 3).join(' | ').slice(0, 400));
  add('answered', 'fail', !!(run.final && run.final.trim()), run.final ? '' : 'empty final answer');
  if (run.final && /(^|[\s"'])BLOCKED:/m.test(run.final)) add('not_blocked', 'fail', false, 'worker said BLOCKED: ' + (run.final.match(/BLOCKED:[^\n"]{0,160}/) || [''])[0]);
  const tried = run.items.some((it) => it.type === 'command_execution' || it.type === 'file_change' || it.type === 'web_search' || it.type === 'mcp_tool_call');
  if (run.final && /(^|[\s"'])(BLOCKED|UNSURE):/m.test(run.final) && !tried) add('tried_before_giving_up', 'fail', false, 'gave up without running a single command or reading a file');
  if (run.final && /(^|[\s"'])UNSURE:/m.test(run.final)) add('sure', job.schema ? 'fail' : 'warn', false, (run.final.match(/UNSURE:[^\n"]{0,160}/) || [''])[0]);
  if (run.final && REFUSAL.test(run.final)) add('no_refusal', 'warn', false, 'answer contains "I can\'t / unable" wording, so it may not have done the task');

  if (job.schema) {
    let parsed, problems = [];
    try { parsed = JSON.parse(run.final); problems = validateSchema(parsed, job.schema); } catch { problems = ['final answer is not valid JSON']; }
    add('schema', 'fail', problems.length === 0, problems.slice(0, 5).join('; '));
  }

  // Claimed (file_change events) vs actual changed on disk
  const claimed = new Set();
  for (const it of run.items) if (it.type === 'file_change') for (const c of it.changes || []) claimed.add(relTo(job.cwd, c.path));
  const actual = new Set(changes.all);
  const phantom = [...claimed].filter((p) => !actual.has(p));
  const said = (p) => (run.final || '').includes(p.split('/').pop());
  const silent = [...actual].filter((p) => !claimed.has(p) && !said(p));
  if (claimed.size || actual.size) {
    add('claims_match', 'fail', phantom.length === 0, phantom.length ? `says it changed but disk unchanged: ${phantom.slice(0, 5).join(', ')}` : '');
    if (silent.length) add('unreported_changes', 'warn', false, `changed without reporting (via shell?): ${silent.slice(0, 8).join(', ')}`);
  }
  if (job.sandbox === 'read-only') add('read_only_respected', 'fail', actual.size === 0, actual.size ? `${actual.size} files changed in a read-only job` : '');
  if (job.protect?.length) {
    const res = job.protect.map(globToRe);
    const hit = changes.all.filter((p) => res.some((r) => r.test(p)));
    add('protected_untouched', 'fail', hit.length === 0, hit.slice(0, 5).join(', '));
  }
  const maxFiles = job.maxFiles || cfg.maxFilesChanged;
  if (actual.size > maxFiles) add('diff_size', 'fail', false, `${actual.size} files changed (limit ${maxFiles})`);
  if (job.expectChanges && actual.size === 0) add('did_something', 'fail', false, 'task expected file changes but nothing changed on disk');
  const tok = run.usage?.input_tokens || 0;
  if (tok > 2_000_000) add('token_blowup', 'warn', false, `${tok} input tokens`);

  if (job.checkCmd && checks.every((c) => c.ok || c.level !== 'fail')) {
    const r = await runCheckCmd(job.checkCmd, job.cwd, (cfg.checkTimeoutMin || 5) * 60e3);
    add('check_cmd', 'fail', r.code === 0, `exit ${r.code}: ${r.out.slice(-600)}`);
  }
  const failed = checks.filter((c) => !c.ok && c.level === 'fail');
  const warnings = checks.filter((c) => !c.ok && c.level === 'warn');
  return { ok: failed.length === 0, checks, failed: failed.map((c) => `${c.name}: ${c.detail}`), warnings: warnings.map((c) => `${c.name}: ${c.detail}`) };
}

// ---------- Scorecard & trust ----------
const WINDOW = 12;

/** jobs: all (non-canary) jobs; canaries: list of canary runs; state: { resets: { key: ts } } */
export function scorecard(jobs, canaries, state, cfg) {
  const pairs = new Map();
  const lastCanary = {};
  for (const c of canaries) if (c.done && !c.broken && (!lastCanary[c.model] || c.ts > lastCanary[c.model].ts)) lastCanary[c.model] = c;

  for (const j of jobs) {
    if (j.role === 'canary' || j.internal || !j.model) continue;
    const key = `${j.model}:${j.kind || 'other'}`;
    if (!pairs.has(key)) pairs.set(key, { key, model: j.model, kind: j.kind || 'other', all: [] });
    pairs.get(key).all.push(j);
  }
  const rows = [];
  for (const p of pairs.values()) {
    const reset = state.resets?.[p.key] || 0;
    const reviewed = p.all.filter((j) => j.review && j.created >= reset).sort((a, b) => a.created - b.created).slice(-WINDOW);
    const n = reviewed.length;
    const first = reviewed.filter((j) => j.review.verdict === 'approve' && (j.rounds?.length || 1) === 1).length;
    const approved = reviewed.filter((j) => j.review.verdict === 'approve').length;
    const rejected = reviewed.filter((j) => j.review.verdict === 'reject').length;
    const checkFails = p.all.filter((j) => j.check && !j.check.ok).length;
    const scores = reviewed.map((j) => j.review.score).filter((s) => typeof s === 'number');
    const credits = p.all.reduce((s, j) => s + (j.credits || 0), 0);
    const usd = p.all.reduce((s, j) => s + (j.usd || 0), 0);
    const firstRate = n ? first / n : null;
    const lc = lastCanary[p.model];
    let status;
    if (cfg.overrides?.[p.key]) status = cfg.overrides[p.key];
    else if (lc && !lc.passed && lc.ts > (state.resets?.[p.key] || 0)) status = 'benched';
    else if (reset && n < 3) status = 'probation';
    else if (n < 5) status = 'new';
    else if (firstRate >= 0.85) status = 'trusted';
    else if (approved / n < 0.6) status = 'benched';
    else status = 'watch';
    rows.push({ key: p.key, model: p.model, kind: p.kind, jobs: p.all.length, reviewed: n, firstTryRate: firstRate, approveRate: n ? approved / n : null, rejected, checkFails, usd, avgScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null, credits, status });
  }
  return { rows: rows.sort((a, b) => a.key.localeCompare(b.key)), lastCanary };
}

/** Is this model allowed for this kind? returns { allowed, status, reason } */
export function gate(card, model, kind) {
  if (card.lastCanary[model] && !card.lastCanary[model].passed) {
    const row = card.rows.find((r) => r.key === `${model}:${kind}`);
    if (!row || row.status === 'benched') return { allowed: false, status: 'benched', reason: `${model} failed its latest canary exam (${card.lastCanary[model].score}). Use the next tier up or do the step yourself.` };
  }
  const row = card.rows.find((r) => r.key === `${model}:${kind}`);
  if (!row) return { allowed: true, status: 'new' };
  if (row.status === 'benched') return { allowed: false, status: 'benched', reason: `${model} is BENCHED for "${kind}" (approve rate ${(row.approveRate * 100).toFixed(0)}% over its last ${row.reviewed} reviewed jobs). Use the next tier up or do the step yourself.` };
  return { allowed: true, status: row.status };
}
