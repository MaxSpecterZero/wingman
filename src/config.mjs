// Wingman shared config + paths. Zero dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '2.3.0';
export const DATA_DIR = process.env.WINGMAN_DATA || path.join(os.homedir(), '.wingman');
export const NODE_EXE = process.execPath;
export const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(SRC_DIR, '..');

// Codex credits per 1M tokens (OpenAI Codex pricing page). Unknown model => null (never shown as 0).
export const RATES = {
  'gpt-6-luna':    { in: 2.5, cached: 0.25, out: 12.5 },
  'gpt-6.1-terra': { in: 25,  cached: 1.25, out: 125 },
  'gpt-6.2-sol':   { in: 50,  cached: 2.5,  out: 250 },
  'gpt-6.3-astra': { in: 200, cached: 10,   out: 1000 },
};

export const TIERS = ['luna', 'terra', 'sol', 'astra'];      // Codex tiers (ChatGPT login)
export const ROLES = ['lead', 'mid', 'light'];                // any provider: who does the important / middle / cheap work
export const KINDS = ['search', 'summarize', 'boilerplate', 'tests', 'refactor', 'data', 'docs', 'review', 'visual', 'feature', 'plan', 'other'];

const DEFAULTS = {
  port: 4777,
  maxParallel: 2,              // Codex workers at once
  maxParallelApi: 4,           // API-provider workers at once
  jobTimeoutMin: 15,
  checkTimeoutMin: 5,
  dailyCreditCap: 25,          // estimated Codex credits per day
  dailyUsdCap: 5,              // estimated USD per day across API providers (only where a price is known)
  auditEvery: 8,               // trusted pairs: 1 in N approved jobs gets a spot audit
  maxRounds: 3,                // first try + 2 revisions
  maxFilesChanged: 25,
  keepDays: 14,
  idleMin: 20,                 // the broker stops itself after this many quiet minutes
  canaryDaily: true,           // run the canary exam on first use of a model each day
  modelCheckHours: 12,         // ask Codex, Claude and every connected API for their newest models this often (0 = only by hand)
  autoUpgrade: false,          // true: switch roles to a newer version of the same model family as soon as one appears
  bridge: 'app',               // Codex route: 'app' (jobs show in the ChatGPT app) or 'exec' (hidden)
  openCodexApp: 'if-closed',   // 'if-closed' | 'always' | 'never'
  autoNudges: 1,
  apiMaxSteps: 0,              // tool-loop steps for API workers (0 = no limit; the job timeout and spend caps still apply)
  apiRetries: 3,               // retries per request (429 / 5xx / network), exponential backoff
  models: { luna: 'gpt-6-luna', terra: 'gpt-6.1-terra', sol: 'gpt-6.2-sol', astra: 'gpt-6.3-astra' },
  effort: {},                  // optional per-model override, e.g. { "gpt-6-luna": "high" }
  // reasoning effort per role. 'auto' = exactly what your own Codex uses (model_reasoning_effort in ~/.codex/config.toml,
  // else the model's own default), so workers think as hard as they do in your normal chats. Lead gets more, never less.
  roleEffort: { lead: 'high', mid: 'auto', light: 'auto' },
  // who does what: a model ref is "<provider>:<model>" (codex:gpt-6-luna, deepseek:deepseek-chat, ollama:qwen3:8b…)
  roles: { lead: 'codex:gpt-6.2-sol', mid: 'codex:gpt-6-luna', light: 'codex:gpt-6-luna' },
  fallbacks: { lead: [], mid: [], light: [] },   // tried in order when the role's model fails or is benched
  routing: { search: 'light', summarize: 'light', boilerplate: 'mid', tests: 'mid', refactor: 'mid', data: 'light', docs: 'light', review: 'lead', visual: 'mid', feature: 'lead', plan: 'lead', other: 'mid' },
  squadLead: 'model',          // 'model': the lead role's model plans squads; 'claude': important subtasks go back to Claude
  prices: {},                  // USD per 1M tokens per model ref, e.g. { "deepseek:deepseek-chat": { "in": 0.28, "cached": 0.028, "out": 0.42 } }
  overrides: {},               // e.g. { "gpt-6-luna:refactor": "benched" }
  nodePath: null,              // written by the installer: the node the desktop app uses
  codexRulesFile: null,        // optional: a file Wingman keeps in sync with ~/.codex/AGENTS.md
};

export function ensureDirs() {
  for (const d of ['', 'jobs', 'steps', 'canary', 'worktrees', 'logs', 'squads']) fs.mkdirSync(path.join(DATA_DIR, d), { recursive: true });
}

const CONFIG_F = () => path.join(DATA_DIR, 'config.json');
export function readUserConfig() { try { return JSON.parse(fs.readFileSync(CONFIG_F(), 'utf8')); } catch { return {}; } }

export function loadConfig() {
  ensureDirs();
  const f = CONFIG_F();
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ port: DEFAULTS.port }, null, 2));
  const user = readUserConfig();
  // 2.1 and older saved a fixed effort per model family that capped mid and light at "medium": drop it when it is untouched
  const old = JSON.stringify(user.effort) === '{"luna":"medium","terra":"medium","sol":"medium","astra":"high"}' || user.apiMaxSteps === 60;
  if (old) {
    if (JSON.stringify(user.effort) === '{"luna":"medium","terra":"medium","sol":"medium","astra":"high"}') delete user.effort;
    if (user.apiMaxSteps === 60) delete user.apiMaxSteps;
    try { fs.writeFileSync(f + '.tmp', JSON.stringify(user, null, 2)); fs.renameSync(f + '.tmp', f); } catch { /* read-only: the in-memory fix still applies */ }
  }
  const merged = { ...DEFAULTS, ...user };
  for (const k of ['models', 'effort', 'roleEffort', 'roles', 'fallbacks', 'routing']) merged[k] = { ...DEFAULTS[k], ...(user[k] || {}) };
  return merged;
}

/** Change some settings in config.json (keeps everything else the user wrote). */
export function saveConfig(patch) {
  const cur = readUserConfig();
  const next = { ...cur, ...patch };
  for (const k of ['models', 'effort', 'roleEffort', 'roles', 'fallbacks', 'routing', 'prices', 'overrides']) if (patch[k]) next[k] = { ...(cur[k] || {}), ...patch[k] };
  const tmp = CONFIG_F() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, CONFIG_F());
  return next;
}

/** "deepseek:deepseek-chat" -> { provider:'deepseek', model:'deepseek-chat' }. A bare name is a Codex model. */
export function parseRef(ref) {
  const s = String(ref || '');
  const i = s.indexOf(':');
  if (i <= 0 || /^gpt-[\w.-]+$/.test(s)) return { provider: 'codex', model: s, ref: `codex:${s}` };
  return { provider: s.slice(0, i), model: s.slice(i + 1), ref: s };
}
/** Short label for UI and scorecards: Codex models keep their plain name (back-compat with old ledgers). */
export const refKey = (ref) => { const p = parseRef(ref); return p.provider === 'codex' ? p.model : p.ref; };

/** Estimated cost of one run: { amount, unit: 'credits'|'usd' } (amount null when no price is known). */
export function costFor(ref, u, cfg) {
  const p = parseRef(ref);
  if (!u) return { amount: null, unit: p.provider === 'codex' ? 'credits' : 'usd' };
  if (p.provider === 'codex') return { amount: creditsFor(p.model, u), unit: 'credits' };
  if (typeof u.cost === 'number') return { amount: u.cost, unit: 'usd' };          // OpenRouter and some gateways report it
  const r = cfg?.prices?.[p.ref];
  if (!r) return { amount: p.provider === 'ollama' || p.provider === 'lmstudio' ? 0 : null, unit: 'usd' };
  const cached = u.cached_input_tokens || 0;
  const fresh = Math.max(0, (u.input_tokens || 0) - cached);
  return { amount: (fresh * (r.in || 0) + cached * (r.cached ?? r.in ?? 0) + (u.output_tokens || 0) * (r.out || 0)) / 1e6, unit: 'usd' };
}

export function creditsFor(model, u) {
  const r = RATES[model];
  if (!r || !u) return null;
  const cached = u.cached_input_tokens || 0;
  const fresh = Math.max(0, (u.input_tokens || 0) - cached);
  const out = (u.output_tokens || 0) + (u.reasoning_output_tokens || 0);
  return (fresh * r.in + cached * r.cached + out * r.out) / 1e6;
}

export const dayOf = (ts) => { const d = new Date(Number(ts) || 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }; // local date
export const today = () => dayOf(Date.now());
export const newId = () => Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 5);

/** A copy of the environment with this Node's folder first on PATH (Windows keys are case-insensitive: keep the real key). */
export function envWithNode() {
  const env = { ...process.env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = `${path.dirname(process.execPath)}${path.delimiter}${env[key] || ''}`;
  return env;
}
