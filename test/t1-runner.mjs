// Live test: Luna writes a file (workspace-write), then a resume round edits it.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runCodex, describeEvent } from '../src/codex.mjs';
import { snapshot, diffSnap } from '../src/snapshot.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-t1-'));
fs.writeFileSync(path.join(dir, 'keep.txt'), 'do not touch\n');
const before = snapshot(dir);
const r1 = await runCodex({
  prompt: 'Create a file named hello.txt in the current folder containing exactly the line: wings up\nDo not change any other file. Reply DONE.',
  model: 'gpt-6-luna', effort: 'low', sandbox: 'workspace-write', cwd: dir, outFile: path.join(dir, '..', path.basename(dir) + '-o1.txt'),
  timeoutMs: 180e3, onEvent: (e) => { const d = describeEvent(e); if (d) console.log('  ev', d.kind, '|', d.text.slice(0, 120)); },
});
const after = snapshot(dir);
console.log('R1', { exit: r1.exitCode, thread: r1.threadId, final: r1.final, usage: r1.usage, errors: r1.errors, ms: r1.ms, timedOut: r1.timedOut });
console.log('R1 changed', diffSnap(before, after));
console.log('R1 hello.txt =', JSON.stringify(fs.existsSync(path.join(dir, 'hello.txt')) ? fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8') : null));

const r2 = await runCodex({
  prompt: 'Revision: change hello.txt so it contains exactly the line: wings up twice\nReply DONE.',
  model: 'gpt-6-luna', effort: 'low', sandbox: 'workspace-write', cwd: dir, resumeThread: r1.threadId,
  outFile: path.join(dir, '..', path.basename(dir) + '-o2.txt'), timeoutMs: 180e3,
});
console.log('R2', { exit: r2.exitCode, thread: r2.threadId, final: r2.final, usage: r2.usage, errors: r2.errors, ms: r2.ms });
console.log('R2 hello.txt =', JSON.stringify(fs.existsSync(path.join(dir, 'hello.txt')) ? fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8') : null));
console.log('stderr tail:', r2.stderr.slice(-600));
