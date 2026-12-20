// Wingman gate: a quick UserPromptSubmit hook. When the user switches Wingman on or off for a chat
// in the Wingman app, this tells Claude in that chat at the next prompt. In every other case it prints nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.env.WINGMAN_WORKER) process.exit(0); // a Wingman worker's own Claude run is not a chat to record
const DATA = process.env.WINGMAN_DATA || path.join(os.homedir(), '.wingman');
const CHATS = path.join(DATA, 'chats.json');
if (!fs.existsSync(CHATS)) process.exit(0);

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  try {
    const e = JSON.parse(raw || '{}');
    const id = e.session_id;
    const sw = JSON.parse(fs.readFileSync(CHATS, 'utf8'))[id];
    if (!id || !sw || sw.by !== 'app') return process.exit(0);
    const toldDir = path.join(DATA, 'told');
    const toldF = path.join(toldDir, id.replace(/[^\w-]/g, '_'));
    const now = `${sw.on}:${sw.ts}`;
    let told = ''; try { told = fs.readFileSync(toldF, 'utf8'); } catch { /* never told */ }
    if (told === now) return process.exit(0);
    fs.mkdirSync(toldDir, { recursive: true });
    fs.writeFileSync(toldF, now);
    const msg = sw.on
      ? 'Wingman: the user switched Wingman ON for this chat in the Wingman app. Load the wingman skill and hand suitable self-contained steps to the worker models (wingman_delegate → wingman_wait → wingman_review). Say so in one line.'
      : 'Wingman: the user switched Wingman OFF for this chat in the Wingman app. Do not start new wingman jobs here; finish reviewing any job already done, then do all work yourself.';
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: msg } }));
  } catch { /* never block the prompt */ }
  process.exit(0);
});
