// Claude Code hook -> Wingman timeline. Fire-and-forget: never blocks or fails Claude, prints nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostInfo } from './host.mjs';

if (process.env.WINGMAN_WORKER) process.exit(0); // a Wingman worker's own Claude run is not a chat to record
const DATA = process.env.WINGMAN_DATA || path.join(os.homedir(), '.wingman');
let port = 4777;
try { port = JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8')).port || port; } catch { /* default */ }

const short = (s, n = 140) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
function summarize(tool, i = {}) {
  if (!tool) return '';
  if (/^(Bash|PowerShell)$/.test(tool)) return short(i.description || i.command);
  if (/^(Read|Edit|Write|NotebookEdit)$/.test(tool)) return short(i.file_path || i.notebook_path);
  if (/^(Grep|Glob)$/.test(tool)) return short(`${i.pattern || ''} ${i.path ? 'in ' + i.path : ''}`);
  if (tool === 'WebFetch') return short(i.url);
  if (tool === 'WebSearch') return short(i.query);
  if (tool === 'Agent' || tool === 'Task') return short(`${i.subagent_type || 'agent'}: ${i.description || ''}`);
  if (tool === 'Skill') return short(i.skill);
  if (tool.startsWith('mcp__')) { const v = Object.values(i).find((x) => typeof x === 'string'); return short(v || '', 100); }
  return '';
}

// Optional by design: when Wingman is not running, do nothing at all (the broker only records chats that asked for Wingman).
if (!fs.existsSync(path.join(DATA, 'broker.pid'))) process.exit(0);

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', async () => {
  try {
    const e = JSON.parse(raw || '{}');
    const ev = e.hook_event_name;
    const step = { session: e.session_id, cwd: e.cwd, event: ev, agent: e.agent_type || null };
    if (ev === 'SessionStart' || ev === 'UserPromptSubmit') step.host = hostInfo() || undefined; // which app runs this chat (no secrets)
    if (ev === 'PreToolUse') { step.tool = e.tool_name; step.text = summarize(e.tool_name, e.tool_input); }
    else if (ev === 'PostToolUseFailure') { step.tool = e.tool_name; step.text = 'failed: ' + short(e.error, 120); }
    else if (ev === 'UserPromptSubmit') step.text = short(e.prompt, 160);
    else if (ev === 'SessionStart') { step.text = `session ${e.source || 'start'}`; if (e.model) step.manager = String(e.model); }
    else if (ev === 'SubagentStart') { step.text = `subagent started: ${e.agent_type || ''}`; }
    else if (ev === 'SubagentStop') { step.text = `subagent finished: ${e.agent_type || ''}`; }
    else if (ev === 'Stop') step.text = 'turn ended';
    else step.text = ev;
    const token = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
    await fetch(`http://127.0.0.1:${port}/api/steps`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wingman-token': token }, body: JSON.stringify(step), signal: AbortSignal.timeout(1500) });
  } catch { /* broker down or bad input: ignore */ }
  process.exit(0);
});
