// Folder snapshot (size + mtime + small-file hash) to see what a worker REALLY changed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SKIP = new Set(['.git', 'node_modules', '.cache', '__pycache__', '.venv']);
const MAX_FILES = 40000;

export function snapshot(root) {
  const map = new Map();
  let truncated = false;
  const walk = (dir) => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (map.size >= MAX_FILES) { truncated = true; return; }
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p); continue; }
      if (!e.isFile()) continue;
      try {
        const st = fs.statSync(p);
        let h = '';
        if (st.size <= 2 * 1024 * 1024) h = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
        map.set(path.relative(root, p).replace(/\\/g, '/'), { size: st.size, mtime: st.mtimeMs, h });
      } catch { /* locked file */ }
    }
  };
  walk(root);
  return { root, map, truncated };
}

export function diffSnap(a, b) {
  const added = [], modified = [], deleted = [];
  for (const [k, v] of b.map) {
    const o = a.map.get(k);
    if (!o) added.push(k);
    else if (o.size !== v.size || (o.h && v.h ? o.h !== v.h : o.mtime !== v.mtime)) modified.push(k);
  }
  for (const k of a.map.keys()) if (!b.map.has(k)) deleted.push(k);
  return { added, modified, deleted, all: [...added, ...modified, ...deleted], truncated: a.truncated || b.truncated };
}

export function globToRe(g) {
  const s = g.replace(/\\/g, '/').replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*').replace(/\?/g, '.');
  return new RegExp('^' + s + '$', 'i');
}

/** Normalise a path a worker reported (abs or rel) to root-relative forward-slash form. */
export function relTo(root, p) {
  const abs = path.isAbsolute(p) ? p : path.join(root, p);
  return path.relative(root, abs).replace(/\\/g, '/');
}
