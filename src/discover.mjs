// Model discovery: asks every source the user is signed in to which models it offers today, remembers when each model
// was first seen (so new ones can be marked), and spots newer versions of the models the roles use.
//   Codex (ChatGPT plan)  the model list the Codex CLI itself caches for the signed-in plan (~/.codex/models_cache.json).
//                         Only slug, display name, description and order are read; account fields are never touched.
//   Claude Code           the opus / sonnet / haiku aliases always run the newest model of that family. When an
//                         Anthropic key is available (a saved "anthropic" provider or ANTHROPIC_API_KEY) the exact
//                         pinned models come from Anthropic's /v1/models.
//   API providers         each connected endpoint's own GET /models.
// Zero dependencies. Results live in DATA_DIR/models-seen.json, on this machine only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, parseRef } from './config.mjs';
import { listProviders, listModels } from './providers.mjs';
import { CLAUDE_MODELS } from './claude.mjs';

const SEEN_F = () => path.join(DATA_DIR, 'models-seen.json');
const NEW_DAYS = 14;
const MAX_PER_PROVIDER = 600;

export const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

function readSeen() {
  try { const j = JSON.parse(fs.readFileSync(SEEN_F(), 'utf8')); return { checkedAt: j.checkedAt || null, sources: j.sources || {}, models: j.models || {} }; }
  catch { return { checkedAt: null, sources: {}, models: {} }; }
}
let seen = readSeen();
let running = null;

/** The models the Codex CLI cached for the signed-in ChatGPT plan, best first. null when there is no cache. */
export function codexModelsFromCache(home = codexHome()) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8'));
    const models = (Array.isArray(j.models) ? j.models : [])
      .filter((m) => m && typeof m.slug === 'string' && m.visibility !== 'hide' && m.supported_in_api !== false)
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
      .map((m) => ({ id: m.slug, name: String(m.display_name || m.slug).slice(0, 60), note: String(m.description || '').replace(/\s+/g, ' ').slice(0, 90) }));
    return models.length ? { models, at: typeof j.fetched_at === 'string' ? j.fetched_at : null } : null;
  } catch { return null; }
}

/** Pinned Claude models from Anthropic's /v1/models, newest first. Needs a key; returns null without one. */
async function claudePinned() {
  const prov = listProviders().find((p) => (p.preset === 'anthropic' || p.id === 'anthropic') && p.hasKey && p.enabled !== false);
  if (prov) return (await listModels(prov.id, { full: true })).filter((m) => /^claude-/.test(m.id));
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const r = await fetch('https://api.anthropic.com/v1/models?limit=100', { headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(20e3) });
  if (!r.ok) throw new Error(`Anthropic HTTP ${r.status}`);
  const j = await r.json();
  return (j.data || []).map((m) => ({ id: m.id, name: m.display_name || m.id, created: m.created_at || null })).filter((m) => /^claude-/.test(m.id));
}

/** Ask every source for its current models. Never throws; per-source errors are kept in `sources`. */
export function discover() {
  if (running) return running;
  running = (async () => {
    const prev = seen;
    const baseline = !prev.checkedAt;           // the first run only learns what exists; nothing is "new" yet
    const now = new Date().toISOString();
    const sources = {}, found = {};
    const add = (ref, info = {}) => { found[ref] = { name: info.name || null, note: info.note || null }; };

    const cx = codexModelsFromCache();
    if (cx) { for (const m of cx.models) add('codex:' + m.id, m); sources.codex = { ok: true, count: cx.models.length, at: cx.at || now, from: 'Codex CLI' }; }
    else sources.codex = { ok: false, count: 0, at: now, error: 'No model list from the Codex CLI yet. Run codex once (it saves the list your plan offers).' };

    for (const m of CLAUDE_MODELS) add('claude:' + m.id, { note: m.note });
    try {
      const pinned = await claudePinned();
      if (pinned) { for (const m of pinned) add('claude:' + m.id, { name: m.name }); sources.claude = { ok: true, count: pinned.length, at: now, from: 'Anthropic models list' }; }
      else sources.claude = { ok: true, count: CLAUDE_MODELS.length, at: now, from: 'aliases (opus, sonnet and haiku always run the newest)' };
    } catch (e) { sources.claude = { ok: false, count: CLAUDE_MODELS.length, at: now, error: String(e.message || e).slice(0, 200) }; }

    for (const p of listProviders()) {
      if (p.id === 'codex' || p.id === 'claude' || p.id === 'claudeapp' || p.enabled === false || !p.hasKey) continue;
      try {
        const list = (await listModels(p.id, { full: true })).slice(0, MAX_PER_PROVIDER);
        for (const m of list) add(`${p.id}:${m.id}`, { name: m.name && m.name !== m.id ? m.name : null });
        sources[p.id] = { ok: true, count: list.length, at: now, from: 'its /models list' };
      } catch (e) { sources[p.id] = { ok: false, count: 0, at: now, error: String(e.message || e).slice(0, 200) }; }
    }

    const models = {};
    for (const [ref, info] of Object.entries(found)) {
      const old = prev.models[ref];
      const src = parseRef(ref).provider;
      // a model is new when its source was checked before and the model was not in that list
      const isNew = !old && !baseline && !!prev.sources[src]?.ok;
      models[ref] = { firstSeen: old?.firstSeen || now, fresh: old ? !!old.fresh : isNew, ...info };
    }
    // a source that failed this time keeps what it had, so one network hiccup does not forget a list
    for (const [ref, m] of Object.entries(prev.models)) if (!models[ref] && sources[parseRef(ref).provider]?.ok === false) models[ref] = m;
    seen = { checkedAt: now, sources, models };
    try { fs.writeFileSync(SEEN_F(), JSON.stringify(seen, null, 1)); } catch { /* read-only data dir: keep it in memory */ }
    return seen;
  })().finally(() => { running = null; });
  return running;
}

export const discovery = () => seen;
export const isDiscovering = () => !!running;

/** Models found by discovery for one provider id, best/newest first for Codex, otherwise as listed. */
export function discovered(provider) {
  const out = [];
  for (const [ref, m] of Object.entries(seen.models)) {
    const p = parseRef(ref);
    if (p.provider !== provider) continue;
    out.push({ id: p.model, ref, name: m.name, note: m.note, isNew: isNewModel(m) });
  }
  return out;
}
export function isNewModel(m) { return !!m?.fresh && Date.now() - Date.parse(m.firstSeen) < NEW_DAYS * 864e5; }

// ---- "is there a newer one?" ----
// A model id is split into a family (words, sizes like 70b) and a version (bare numbers). gpt-6.2-sol and gpt-6.3-sol
// are one family; gpt-6-luna < gpt-6.1-luna; claude-opus-5-5 < claude-opus-6; dates (8+ digits) break ties.
export function familyOf(id) {
  // "qwen3" counts as qwen + 3, so qwen3-coder → qwen4-coder is found; short ones like o3 or 4o stay names
  const toks = String(id).toLowerCase().split(/[-.:_/\s]+/).filter(Boolean).flatMap((t) => { const m = t.match(/^([a-z]{3,})(\d+)$/); return m ? [m[1], m[2]] : [t]; });
  const fam = [], ver = []; let date = 0, inNum = false;
  for (const t of toks) {
    if (/^\d{8,}$/.test(t)) { date = Number(t); continue; }
    if (/^\d+$/.test(t)) { ver.push(Number(t)); if (!inNum) fam.push('#'); inNum = true; continue; }
    fam.push(t); inNum = false;
  }
  return { family: fam.join('-'), ver, date, versioned: ver.length > 0 || date > 0 };
}
function cmpVer(a, b) {
  for (let i = 0; i < Math.max(a.ver.length, b.ver.length); i++) { const d = (a.ver[i] || 0) - (b.ver[i] || 0); if (d) return d; }
  return a.date - b.date;
}
/** The newest model in `candidates` (ids) of the same family as `id`, if newer than it. */
export function newerThan(id, candidates) {
  const me = familyOf(id);
  if (!me.versioned) return null;                      // aliases like "sonnet" already mean the newest
  let best = null;
  for (const c of candidates) {
    if (c === id) continue;
    const f = familyOf(c);
    if (f.family !== me.family || !f.versioned || cmpVer(f, me) <= 0) continue;
    if (!best || cmpVer(f, familyOf(best)) > 0) best = c;
  }
  return best;
}

/** Newer models for every role and fallback. `extra(provider)` adds ids the caller knows (saved provider models). */
export function findUpgrades(cfg, extra = () => []) {
  const out = [];
  const pool = (prov) => [...new Set([...discovered(prov).map((m) => m.id), ...extra(prov)])];
  const check = (ref, role, index) => {
    const p = parseRef(ref);
    if (!p.model) return;
    const to = newerThan(p.model, pool(p.provider));
    if (to) out.push({ role, index, from: p.ref, to: `${p.provider}:${to}`, name: seen.models[`${p.provider}:${to}`]?.name || null });
  };
  for (const [role, ref] of Object.entries(cfg.roles || {})) check(ref, role, -1);
  for (const [role, list] of Object.entries(cfg.fallbacks || {})) (list || []).forEach((ref, i) => check(ref, role, i));
  return out;
}

/** Apply upgrades to a copy of roles/fallbacks. `pick` filters which ones (default all). */
export function applyUpgrades(cfg, ups) {
  const roles = { ...cfg.roles }, fallbacks = Object.fromEntries(Object.entries(cfg.fallbacks || {}).map(([k, v]) => [k, [...(v || [])]]));
  for (const u of ups) {
    if (u.index < 0) { if (roles[u.role] === u.from) roles[u.role] = u.to; }
    else if (fallbacks[u.role]?.[u.index] === u.from) fallbacks[u.role][u.index] = u.to;
  }
  for (const r of Object.keys(fallbacks)) fallbacks[r] = [...new Set(fallbacks[r])].filter((x) => x !== roles[r]);
  return { roles, fallbacks };
}
