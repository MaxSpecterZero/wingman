// Providers: Codex (ChatGPT login) plus any OpenAI-compatible endpoint (OpenAI, DeepSeek, OpenRouter, Groq, Gemini,
// Mistral, xAI, local Ollama / LM Studio / vLLM, LiteLLM / Portkey gateways…). Zero dependencies.
// Settings live in <data>/providers.json; API keys live apart in <data>/secrets.json (mode 600) and never leave the broker.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, parseRef } from './config.mjs';

export const PRESETS = {
  openai:     { label: 'OpenAI',          baseUrl: 'https://api.openai.com/v1',                                  keyEnv: 'OPENAI_API_KEY',     models: ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.1', 'gpt-5-mini'] },
  deepseek:   { label: 'DeepSeek',        baseUrl: 'https://api.deepseek.com/v1',                                keyEnv: 'DEEPSEEK_API_KEY',   models: ['deepseek-chat', 'deepseek-reasoner'] },
  openrouter: { label: 'OpenRouter',      baseUrl: 'https://openrouter.ai/api/v1',                               keyEnv: 'OPENROUTER_API_KEY', models: ['deepseek/deepseek-chat', 'qwen/qwen3-coder', 'moonshotai/kimi-k2'], headers: { 'HTTP-Referer': 'https://github.com/MaxSpecterZero/wingman', 'X-Title': 'Wingman' } },
  anthropic:  { label: 'Anthropic',       baseUrl: 'https://api.anthropic.com/v1',                               keyEnv: 'ANTHROPIC_API_KEY',  models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] },
  gemini:     { label: 'Google Gemini',   baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',    keyEnv: 'GEMINI_API_KEY',     models: ['gemini-2.5-flash', 'gemini-2.5-pro'] },
  groq:       { label: 'Groq',            baseUrl: 'https://api.groq.com/openai/v1',                             keyEnv: 'GROQ_API_KEY',       models: ['llama-3.3-70b-versatile', 'qwen/qwen3-32b'] },
  mistral:    { label: 'Mistral',         baseUrl: 'https://api.mistral.ai/v1',                                  keyEnv: 'MISTRAL_API_KEY',    models: ['codestral-latest', 'mistral-large-latest'] },
  xai:        { label: 'xAI Grok',        baseUrl: 'https://api.x.ai/v1',                                        keyEnv: 'XAI_API_KEY',        models: ['grok-code-fast-1', 'grok-4'] },
  together:   { label: 'Together',        baseUrl: 'https://api.together.xyz/v1',                               keyEnv: 'TOGETHER_API_KEY',   models: [] },
  fireworks:  { label: 'Fireworks',       baseUrl: 'https://api.fireworks.ai/inference/v1',                      keyEnv: 'FIREWORKS_API_KEY',  models: [] },
  moonshot:   { label: 'Moonshot Kimi',   baseUrl: 'https://api.moonshot.ai/v1',                                 keyEnv: 'MOONSHOT_API_KEY',   models: ['kimi-k2-0905-preview'] },
  qwen:       { label: 'Qwen (DashScope)', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',    keyEnv: 'DASHSCOPE_API_KEY',  models: ['qwen3-coder-plus', 'qwen-plus'] },
  vercel:     { label: 'Vercel AI Gateway', baseUrl: 'https://ai-gateway.vercel.sh/v1',                        keyEnv: 'AI_GATEWAY_API_KEY', models: [] },
  cerebras:   { label: 'Cerebras',        baseUrl: 'https://api.cerebras.ai/v1',                                 keyEnv: 'CEREBRAS_API_KEY',   models: [] },
  nvidia:     { label: 'NVIDIA NIM',      baseUrl: 'https://integrate.api.nvidia.com/v1',                        keyEnv: 'NVIDIA_API_KEY',     models: [] },
  zai:        { label: 'Z.ai GLM',        baseUrl: 'https://api.z.ai/api/paas/v4',                               keyEnv: 'ZAI_API_KEY',        models: ['glm-4.6'] },
  ollama:     { label: 'Ollama (local)',  baseUrl: 'http://127.0.0.1:11434/v1', noKey: true, local: true,       models: [] },
  lmstudio:   { label: 'LM Studio (local)', baseUrl: 'http://127.0.0.1:1234/v1', noKey: true, local: true,      models: [] },
  vllm:       { label: 'vLLM (local)',    baseUrl: 'http://127.0.0.1:8000/v1', noKey: true, local: true,        models: [] },
  litellm:    { label: 'LiteLLM gateway', baseUrl: 'http://127.0.0.1:4000/v1',                                   keyEnv: 'LITELLM_API_KEY',    models: [] },
  custom:     { label: 'Custom (OpenAI-compatible)', baseUrl: '',                                                models: [] },
};

const PROV_F = () => path.join(DATA_DIR, 'providers.json');
const SECRET_F = () => path.join(DATA_DIR, 'secrets.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(f, v, mode) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2), mode ? { mode } : undefined);
  fs.renameSync(tmp, f);
  if (mode) try { fs.chmodSync(f, mode); } catch { /* windows */ }
}

export const ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;

/** All configured providers (no keys). Codex is always listed first. */
export function listProviders() {
  const user = readJson(PROV_F(), {});
  const secrets = readJson(SECRET_F(), {});
  const out = [{ id: 'codex', label: 'Codex (ChatGPT login)', kind: 'codex', baseUrl: null, enabled: user.codex?.enabled !== false, hasKey: true, keySource: 'ChatGPT login', models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'] }];
  for (const [id, p] of Object.entries(user)) {
    if (id === 'codex') continue;
    const preset = PRESETS[p.preset || id] || PRESETS.custom;
    const keyEnv = p.keyEnv || preset.keyEnv || null;
    out.push({
      id, kind: 'openai', preset: p.preset || (PRESETS[id] ? id : 'custom'), label: p.label || preset.label || id,
      baseUrl: p.baseUrl || preset.baseUrl, enabled: p.enabled !== false, keyEnv,
      hasKey: !!(secrets[id] || (keyEnv && process.env[keyEnv])) || !!(p.noKey ?? preset.noKey),
      keySource: secrets[id] ? 'saved' : keyEnv && process.env[keyEnv] ? `env ${keyEnv}` : (p.noKey ?? preset.noKey) ? 'none needed' : 'missing',
      models: p.models?.length ? p.models : preset.models || [], tools: p.tools !== false, local: !!preset.local,
      lastTest: p.lastTest || null,
    });
  }
  return out;
}

export function getProvider(id) { return listProviders().find((p) => p.id === id) || null; }

/** Add or change a provider. body: { id, preset?, label?, baseUrl?, apiKey?, keyEnv?, models?, enabled?, tools?, headers? } */
export function saveProvider(body) {
  const id = String(body.id || body.preset || '').toLowerCase();
  if (!ID_RE.test(id)) throw new Error('provider id: 2–32 chars, a–z 0–9 _ -');
  if (id === 'codex' && body.apiKey) throw new Error('Codex uses your ChatGPT login (codex login), not an API key');
  if (id === 'claude' || id === 'claudeapp') throw new Error(`"${id}" is a built-in Claude engine (your Claude login). For Claude by API key, use the Anthropic preset.`);
  const all = readJson(PROV_F(), {});
  const cur = all[id] || {};
  const preset = body.preset || cur.preset || (PRESETS[id] ? id : 'custom');
  const next = { ...cur, preset };
  for (const k of ['label', 'baseUrl', 'keyEnv', 'enabled', 'tools', 'noKey']) if (body[k] !== undefined) next[k] = body[k];
  if (Array.isArray(body.models)) next.models = body.models.map(String).filter(Boolean).slice(0, 200);
  if (body.headers && typeof body.headers === 'object') next.headers = Object.fromEntries(Object.entries(body.headers).filter(([k]) => /^[\w-]{1,64}$/.test(k)).map(([k, v]) => [k, String(v).slice(0, 500)]));
  if (id !== 'codex') {
    const base = next.baseUrl || PRESETS[preset]?.baseUrl;
    if (!base || !/^https?:\/\/[^\s]+$/i.test(base)) throw new Error('baseUrl must be an http(s) URL');
  }
  all[id] = next;
  writeJson(PROV_F(), all);
  if (body.apiKey !== undefined) setSecret(id, body.apiKey);
  return getProvider(id);
}

export function removeProvider(id) {
  const all = readJson(PROV_F(), {});
  delete all[id];
  writeJson(PROV_F(), all);
  setSecret(id, '');
}

function setSecret(id, key) {
  const s = readJson(SECRET_F(), {});
  if (key) s[id] = String(key).trim(); else delete s[id];
  writeJson(SECRET_F(), s, 0o600);
}

/** Full settings incl. the key — only for making requests inside the broker. */
function resolve(id) {
  const user = readJson(PROV_F(), {});
  const p = user[id];
  if (!p && !PRESETS[id]) throw new Error(`unknown provider "${id}" (add it on the Providers page or with: wingman providers add ${id})`);
  const cfg = p || { preset: id };
  const preset = PRESETS[cfg.preset || id] || PRESETS.custom;
  const keyEnv = cfg.keyEnv || preset.keyEnv;
  const key = readJson(SECRET_F(), {})[id] || (keyEnv ? process.env[keyEnv] : '') || '';
  const noKey = cfg.noKey ?? preset.noKey;
  if (!key && !noKey) throw new Error(`no API key for provider "${id}"${keyEnv ? ` (save one, or set ${keyEnv})` : ''}`);
  return { id, baseUrl: String(cfg.baseUrl || preset.baseUrl).replace(/\/+$/, ''), key, headers: { ...(preset.headers || {}), ...(cfg.headers || {}) }, tools: cfg.tools !== false, enabled: cfg.enabled !== false };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const redact = (s, key) => (key ? String(s).split(key).join('***') : String(s));

/** One HTTP request with retries on 429 / 5xx / network errors (exponential backoff, honours retry-after). */
async function request(p, pathname, { method = 'GET', body, signal, retries = 3, timeoutMs = 180e3 } = {}) {
  const url = p.baseUrl + pathname;
  const headers = { 'content-type': 'application/json', ...p.headers };
  if (p.key) headers.authorization = `Bearer ${p.key}`;
  // Anthropic's own endpoints (like /models) want x-api-key; its OpenAI-compatible chat accepts either
  if (p.key && /(^|\.)anthropic\.com$/.test(new URL(p.baseUrl).hostname)) Object.assign(headers, { 'x-api-key': p.key, 'anthropic-version': '2023-06-01' });
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort);
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
      const text = await r.text();
      if (r.ok) { try { return JSON.parse(text); } catch { throw new Error(`not JSON from ${p.id}: ${text.slice(0, 200)}`); } }
      last = new Error(`${p.id} HTTP ${r.status}: ${redact(text, p.key).replace(/\s+/g, ' ').slice(0, 400)}`);
      last.status = r.status;
      if (r.status !== 429 && r.status < 500) throw last;           // 4xx other than rate limit: don't retry
      const ra = Number(r.headers.get('retry-after'));
      if (attempt < retries) await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : 1000 * 2 ** attempt + Math.random() * 400);
    } catch (e) {
      if (signal?.aborted) { const a = new Error('cancelled'); a.cancelled = true; throw a; }
      if (e.status && e.status !== 429 && e.status < 500) throw e;
      last = e.name === 'AbortError' ? new Error(`${p.id}: no answer in ${Math.round(timeoutMs / 1000)} s`) : e;
      if (attempt < retries) await sleep(1000 * 2 ** attempt);
    } finally { clearTimeout(t); signal?.removeEventListener('abort', onAbort); }
  }
  throw last;
}

/** POST /chat/completions. Returns the raw response. */
export async function chat(providerId, payload, opts = {}) {
  const p = resolve(providerId);
  if (!p.enabled) throw new Error(`provider "${providerId}" is switched off`);
  return request(p, '/chat/completions', { method: 'POST', body: payload, signal: opts.signal, retries: opts.retries ?? 3, timeoutMs: opts.timeoutMs });
}

/** GET /models → ids (sorted), or with { full: true } [{ id, name, created }] in the endpoint's own order. */
export async function listModels(providerId, { full = false } = {}) {
  const p = resolve(providerId);
  const j = await request(p, '/models', { retries: 1, timeoutMs: 20e3 });
  const arr = Array.isArray(j) ? j : j.data || j.models || [];
  const clean = (x) => String(x).replace(/^models\//, '');
  if (full) return arr.map((m) => (typeof m === 'string' ? { id: clean(m) } : { id: clean(m.id || m.name || ''), name: m.display_name || m.displayName || m.name || null, created: m.created || m.created_at || null })).filter((m) => m.id);
  return arr.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean).map(clean).sort();
}

/** Check a provider: list models, then a 1-token chat. Saves the outcome. */
export async function testProvider(providerId, model) {
  const t0 = Date.now();
  if (providerId === 'codex') return { ok: false, error: 'Codex is checked by `wingman doctor` (it uses the Codex CLI login, not an endpoint)', ms: 0 };
  const out = { ok: false, models: null, chat: null, ms: 0, error: null };
  try { out.models = await listModels(providerId); } catch (e) { out.modelsError = String(e.message || e).slice(0, 300); }
  const m = model || getProvider(providerId)?.models?.[0] || out.models?.[0];
  if (m) {
    try {
      const r = await chat(providerId, { model: m, messages: [{ role: 'user', content: 'Reply with the single word: ready' }], max_tokens: 8, temperature: 0 }, { retries: 0, timeoutMs: 45e3 });
      out.chat = { model: m, reply: String(r.choices?.[0]?.message?.content || '').trim().slice(0, 60) };
      out.ok = true;
    } catch (e) { out.error = String(e.message || e).slice(0, 300); }
  } else out.error = out.modelsError || 'no model to test (add one)';
  out.ms = Date.now() - t0;
  const all = readJson(PROV_F(), {});
  if (all[providerId]) { all[providerId].lastTest = { at: Date.now(), ok: out.ok, ms: out.ms, error: out.error }; writeJson(PROV_F(), all); }
  return out;
}

/** Can this model ref run right now? ('codex' needs the CLI; API providers need a key) */
export function refReady(ref) {
  const { provider } = parseRef(ref);
  if (provider === 'codex') return true;
  const p = getProvider(provider);
  return !!(p && p.enabled && p.hasKey);
}
