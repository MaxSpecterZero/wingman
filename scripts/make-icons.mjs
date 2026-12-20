#!/usr/bin/env node
// Rebuild every app icon from dashboard/icon.svg:
//   dashboard/icons/icon-{16..1024}.png, wingman.ico (Windows), wingman.icns (macOS),
//   app/source/wingman.ico (embedded in Wingman.exe).
// Needs @resvg/resvg-js once:  npm i --no-save @resvg/resvg-js   (not a runtime dependency)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(process.cwd(), 'noop.js'));
let Resvg;
try { ({ Resvg } = require('@resvg/resvg-js')); } catch {
  try { ({ Resvg } = await import('@resvg/resvg-js')); } catch {
    console.error('Install the renderer first:  npm i --no-save @resvg/resvg-js'); process.exit(1);
  }
}

const svg = fs.readFileSync(path.join(ROOT, 'dashboard', 'icon.svg'), 'utf8');
const out = path.join(ROOT, 'dashboard', 'icons');
fs.mkdirSync(out, { recursive: true });

const png = {};
for (const s of [16, 24, 32, 48, 64, 128, 180, 192, 256, 512, 1024]) {
  png[s] = new Resvg(svg, { fitTo: { mode: 'width', value: s } }).render().asPng();
}
for (const s of [192, 256, 512]) fs.writeFileSync(path.join(out, `icon-${s}.png`), png[s]);
fs.writeFileSync(path.join(out, 'apple-touch-icon.png'), png[180]);

// ICO with PNG-compressed entries (Windows Vista and later).
function ico(sizes) {
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let offset = head.length; const bodies = [];
  sizes.forEach((s, i) => {
    const b = png[s], e = 6 + 16 * i;
    head.writeUInt8(s >= 256 ? 0 : s, e); head.writeUInt8(s >= 256 ? 0 : s, e + 1);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(b.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += b.length; bodies.push(b);
  });
  return Buffer.concat([head, ...bodies]);
}
// ICNS with PNG entries.
function icns() {
  const types = [['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]];
  const parts = types.map(([t, s]) => { const h = Buffer.alloc(8); h.write(t, 0, 'ascii'); h.writeUInt32BE(png[s].length + 8, 4); return Buffer.concat([h, png[s]]); });
  const body = Buffer.concat(parts), h = Buffer.alloc(8);
  h.write('icns', 0, 'ascii'); h.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([h, body]);
}
const icoBuf = ico([16, 24, 32, 48, 64, 128, 256]);
fs.writeFileSync(path.join(out, 'wingman.ico'), icoBuf);
fs.writeFileSync(path.join(ROOT, 'app', 'source', 'wingman.ico'), icoBuf);
fs.writeFileSync(path.join(out, 'wingman.icns'), icns());
console.log('icons written to', path.relative(ROOT, out), 'and app/source/wingman.ico');
