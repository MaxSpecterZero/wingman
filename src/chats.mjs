// Per-chat Wingman switch. Wingman works only in the chats (sessions) the user switched on:
// from the Wingman app, or by asking in the chat ("use wingman" / "wingman off").
// chats.json is the single record: { "<session id>": { on, by: 'app'|'chat', ts } }.
// The gate hook (src/gate.mjs) reads it on each prompt, so Claude learns about a switch made in the app.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';

export const CHATS_F = path.join(DATA_DIR, 'chats.json');

export function readChats() {
  try { return JSON.parse(fs.readFileSync(CHATS_F, 'utf8')) || {}; } catch { return {}; }
}
function writeChats(c) {
  const tmp = CHATS_F + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(c, null, 1));
  fs.renameSync(tmp, CHATS_F);
}
export function chatState(id) { return readChats()[id] || null; }
export function isOn(id) { return !!readChats()[id]?.on; }

/** Set a chat on or off. by: 'app' (the user in the Wingman app) or 'chat' (Claude, because the user asked in the chat). */
export function setChat(id, on, by) {
  if (!id || id === 'unknown') return null;
  const c = readChats();
  c[id] = { on: !!on, by, ts: Date.now() };
  // forget switches older than 30 days
  for (const [k, v] of Object.entries(c)) if (Date.now() - (v.ts || 0) > 30 * 864e5) delete c[k];
  writeChats(c);
  return c[id];
}

// ---------- recent Claude chats, for the app's list ----------
const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const cache = new Map(); // file -> { mtime, info }

function readSlice(f, start, len) {
  const fd = fs.openSync(f, 'r');
  try { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, start); return b.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); }
}
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((x) => x && x.type === 'text').map((x) => x.text).join(' ');
  return '';
}
function infoFor(f, size) {
  const head = readSlice(f, 0, Math.min(size, 200e3));
  const tail = size > 200e3 ? readSlice(f, Math.max(0, size - 300e3), Math.min(size, 300e3)) : head;
  let title = null, cwd = null, first = null;
  for (const chunk of [tail, head]) {
    const m = [...chunk.matchAll(/"type":"(?:custom-title|ai-title)","(?:customTitle|aiTitle)":"((?:[^"\\]|\\.)*)"/g)].pop();
    if (m && !title) { try { title = JSON.parse(`"${m[1]}"`); } catch { title = m[1]; } }
  }
  for (const line of head.split('\n')) {
    if (!line.startsWith('{')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!cwd && o.cwd) cwd = o.cwd;
    if (!first && o.type === 'user' && o.message && !o.isMeta) {
      const t = textOf(o.message.content).replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (t && !t.startsWith('Caveat:')) first = t;
    }
    if (cwd && first) break;
  }
  return { title: title || (first ? first.slice(0, 80) : 'Untitled chat'), cwd };
}

/** Claude chats touched in the last `days` days, newest first, with their Wingman switch. */
export function recentChats(days = 3, limit = 40) {
  const out = [];
  const since = Date.now() - days * 864e5;
  let dirs = []; try { dirs = fs.readdirSync(PROJECTS); } catch { return out; }
  for (const d of dirs) {
    let files = []; try { files = fs.readdirSync(path.join(PROJECTS, d)); } catch { continue; }
    for (const name of files) {
      if (!name.endsWith('.jsonl')) continue;
      const f = path.join(PROJECTS, d, name);
      let st; try { st = fs.statSync(f); } catch { continue; }
      if (st.mtimeMs < since) continue;
      out.push({ f, id: name.slice(0, -6), mtime: st.mtimeMs, size: st.size, scratch: d.includes('scratch-workspaces') });
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  const sw = readChats();
  return out.slice(0, limit).map((x) => {
    let c = cache.get(x.f);
    if (!c || c.mtime !== x.mtime) { try { c = { mtime: x.mtime, info: infoFor(x.f, x.size) } } catch { c = { mtime: x.mtime, info: { title: 'Unreadable chat', cwd: null } } } cache.set(x.f, c); }
    return { id: x.id, title: c.info.title, cwd: c.info.cwd, last: x.mtime, scratch: x.scratch, on: !!sw[x.id]?.on, by: sw[x.id]?.by || null };
  });
}
