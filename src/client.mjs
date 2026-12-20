// Small client for the local broker, shared by the MCP server and the CLI: starts the broker when needed, sends the token.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR, SRC_DIR, loadConfig } from './config.mjs';

export const cfg = loadConfig();
export const BASE = `http://127.0.0.1:${cfg.port}`;

export async function health() {
  try { const r = await fetch(BASE + '/health', { signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch { return null; }
}
export async function ensureBroker() {
  if (await health()) return;
  const child = spawn(process.execPath, [path.join(SRC_DIR, 'broker.mjs')], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env } });
  child.unref();
  // up to 30 s: a cold start on a slow or freshly booted machine (virus scan of node.exe) can take well over 10 s
  for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 250)); if (await health()) return; }
  throw new Error('Wingman broker did not start. Check ' + path.join(DATA_DIR, 'logs', 'broker.log'));
}
export const token = () => fs.readFileSync(path.join(DATA_DIR, 'token'), 'utf8').trim();

/** Call the broker. session: the Claude chat id (MCP) or 'cli' / 'app'. */
export async function api(method, p, body, { timeoutMs = 30000, session = 'cli' } = {}) {
  await ensureBroker();
  const r = await fetch(BASE + p, {
    method, headers: { 'content-type': 'application/json', 'x-wingman-token': token(), 'x-wingman-session': session },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs),
  });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
