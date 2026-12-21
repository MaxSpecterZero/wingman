// Wingman MCP server (stdio). Gives Claude tools to delegate steps to worker models (Codex or any OpenAI-compatible API) via the local broker.
import { VERSION, KINDS } from './config.mjs';
import { cfg, BASE as B, api as call0, token } from './client.mjs';
import { hostInfo } from './host.mjs';

const SESSION = process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || 'unknown';
const DASH = `${B}/?session=${SESSION}`;
const api = (method, p, body, timeoutMs = 30000) => call0(method, p, body, { timeoutMs, session: SESSION });

// Tell a running broker that this Claude chat is here (and whether the Claude app or a terminal started it), so the app
// can show the chat as the signed-in lead. Only harmless markers (host.mjs); never starts the broker, never opts the chat in.
const HOST = hostInfo();
async function beacon() {
  if (!HOST) return;
  try { await fetch(B + '/api/host', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wingman-token': token() }, body: JSON.stringify({ session: SESSION, host: HOST }), signal: AbortSignal.timeout(1500) }); } catch { /* broker not running: fine */ }
}
setInterval(beacon, 3 * 60e3).unref();

const TOOLS = [
  {
    name: 'wingman_delegate',
    description: `OPTIONAL: only when the user asked for Wingman in this chat. Hand ONE self-contained step to a cheaper worker model: a Codex model through the user's ChatGPT login, or any OpenAI-compatible API the user set up (DeepSeek, OpenAI, OpenRouter, Groq, Gemini, local Ollama…). Returns a job id immediately; the worker runs in the background while you continue. Then call wingman_wait, then ALWAYS wingman_review.
Pick WHO by importance (the user maps each role to a model on the Routing page; wingman_status shows the map):
- tier "auto" (default): the routing table picks the role from the kind.
- "light": search/grep/summarise files or logs, data reshaping, link/lint checks, first drafts of docs.
- "mid": boilerplate, tests, mechanical refactors from an exact spec, visual checks.
- "lead": judgement-heavy code from a clear spec, reviews, the important part of a feature.
- or name a model directly: model "deepseek:deepseek-chat", "codex:gpt-6-luna", "ollama:qwen3-coder".
If a role's model is down, rate-limited or benched, Wingman moves to that role's fallbacks by itself.
Keep yourself: understanding the user, planning, architecture, design and taste, ambiguous bugs, live sites, payments, deletions, and the final review.
Do not delegate tiny steps (under ~2 min or ~5k tokens): the handoff costs more than doing it yourself. For a bigger task split into parts, use wingman_squad.
The brief must stand alone: goal, exact files and folders, constraints, what "done" means, how to verify. The worker sees nothing of this chat.
Size it small: ONE deliverable with at most 4 numbered parts. Split larger work into several jobs (they run in parallel) and merge the answers yourself. If a worker gives up softly, Wingman pushes it once by itself before you see the result.
Use sandbox "read-only" unless it must write. For writes, point cwd at a scratch folder or a git repo with isolate:true. Never point it at the user's live project files without the user's OK.
Wing Inspector: every job gets automatic checks (did it finish, claimed vs actual changes, protected paths untouched, schema, check_cmd). Models that keep failing a task kind are benched automatically and refused.`,
    inputSchema: {
      type: 'object', required: ['brief', 'kind', 'cwd'],
      properties: {
        brief: { type: 'string', description: 'Self-contained task for the worker.' },
        kind: { type: 'string', enum: KINDS, description: 'Task shape, used for routing and the per-model scorecard.' },
        tier: { type: 'string', enum: ['auto', 'lead', 'mid', 'light', 'luna', 'terra', 'sol', 'astra'], default: 'auto', description: 'Role (lead/mid/light/auto) or a legacy Codex tier. When the Lead role is "This chat", lead jobs go to the lead fallbacks; with none ready, keep the step yourself.' },
        model: { type: 'string', description: 'Optional exact model ref "<provider>:<model>"; overrides tier.' },
        cwd: { type: 'string', description: 'Absolute working folder for the worker.' },
        sandbox: { type: 'string', enum: ['read-only', 'workspace-write'], default: 'read-only' },
        title: { type: 'string', description: 'Short label shown on the dashboard.' },
        role: { type: 'string', description: 'Role name on the dashboard, e.g. "Test writer".' },
        manager: { type: 'string', description: 'Your own model name, shown as the crew manager.' },
        schema: { type: 'object', description: 'Optional JSON Schema the final answer must match (use additionalProperties:false and list every property in required).' },
        check_cmd: { type: 'string', description: 'Optional shell command run in cwd after the worker; must exit 0 (tests, lint, build).' },
        protect: { type: 'array', items: { type: 'string' }, description: 'Glob paths (relative to cwd) the worker must not change.' },
        expect_changes: { type: 'boolean', description: 'true if the step must change files (fails the check if nothing changed).' },
        isolate: { type: 'boolean', description: 'git repos only: run in a throwaway worktree; you get a patch to apply after review.' },
        effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'] },
        add_dirs: { type: 'array', items: { type: 'string' }, description: 'Extra writable folders.' },
      },
    },
  },
  {
    name: 'wingman_wait',
    description: 'Block until the given jobs (ids) or a whole squad (squad) finish (no polling cost) and return compact results: status, check results, audit flag, changed files, final answer. If some are still running at timeout, call again.',
    inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, squad: { type: 'string', description: 'A squad id from wingman_squad.' }, timeout_s: { type: 'number', default: 240, description: 'max 600' } } },
  },
  {
    name: 'wingman_review',
    description: 'REQUIRED after every finished job: record your verdict after checking the REAL output and diff, not the worker\'s claims. approve = correct and complete; revise = send exact critique back to the same worker thread (max 2 revisions); reject = discard and do it yourself or use a higher tier. Scores 1-5 feed the Wing Inspector scorecard that benches weak models, so be strict and honest: score against what you yourself would have produced.',
    inputSchema: {
      type: 'object', required: ['id', 'verdict', 'scores', 'reason'],
      properties: {
        id: { type: 'string' }, verdict: { type: 'string', enum: ['approve', 'revise', 'reject'] },
        scores: { type: 'object', required: ['correct', 'complete', 'followed_brief'], properties: { correct: { type: 'number' }, complete: { type: 'number' }, followed_brief: { type: 'number' } } },
        reason: { type: 'string', description: 'One line: what you checked and found.' },
        critique: { type: 'string', description: 'For revise: exact problems to fix.' },
        audited: { type: 'boolean', description: 'true if you did the full spot-audit (re-ran checks, read every changed line).' },
      },
    },
  },
  { name: 'wingman_result', description: 'Full detail of one job (final answer, checks, changed files, patch path).', inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, full: { type: 'boolean' } } } },
  { name: 'wingman_cancel', description: 'Cancel a queued or running job (kills the worker process tree).', inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } },
  { name: 'wingman_status', description: 'Who does what (role → model map, fallbacks, providers that are ready), Wing Inspector scorecard (trust level per model x task kind), canary results, this session\'s jobs and squads, spend today (Codex credits and API dollars), alerts and paused models. Check it before you plan which steps to delegate.', inputSchema: { type: 'object', properties: {} } },
  { name: 'wingman_note', description: 'Log your own step or role on the live dashboard timeline, e.g. "Manager: planning", "Manager: reviewing job x". Cheap; use it at phase changes.', inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' }, role: { type: 'string' }, manager: { type: 'string' } } } },
  { name: 'wingman_switch', description: 'Switch Wingman on or off for THIS chat. Call with on: true only when the user asks in this chat to use Wingman ("use wingman", "wingman on"); call with on: false when they say "wingman off" / "stop using wingman", or when the task they turned it on for ("for this task only") is done. The user can also flip it in the Wingman app.', inputSchema: { type: 'object', required: ['on'], properties: { on: { type: 'boolean' } } } },
  { name: 'wingman_canary', description: 'Run the canary exam (small machine-graded tasks) for a role or model now. It also runs automatically on each model\'s first use per day. A failed exam benches the model.', inputSchema: { type: 'object', properties: { tier: { type: 'string', enum: ['lead', 'mid', 'light', 'luna', 'terra', 'sol', 'astra'] }, model: { type: 'string', description: 'Exact model ref, e.g. deepseek:deepseek-chat' } } } },
  {
    name: 'wingman_squad',
    description: `OPTIONAL (Wingman on only). Run a multi-part task as a SQUAD: the strongest model does the important work and cheaper ones do the rest (architect → editors).
Either give "task" (the lead model studies the code and splits it into subtasks marked high/mid/low importance), or give "subtasks" yourself, each with importance high (→ lead role), mid (→ mid role) or low (→ light role).
When the Lead role is "This chat" (host:chat, see wingman_status roles.lead), YOU are the lead: give "subtasks" (a "task" alone is refused), HIGH-importance parts come back to you as for_you, and with verify:true the final check is yours too.
lead: "claude" keeps every HIGH-importance subtask for you (returned as for_you) and only hands out mid/low ones; "model" gives high ones to the lead role's model (or its fallbacks when the lead is this chat).
Read-only subtasks run in parallel; subtasks that write share the folder and run one at a time (or set isolate on a git repo). verify:true makes the lead check the combined result at the end.
Returns a squad id at once: wingman_wait {squad} for the results, then wingman_review EVERY job.`,
    inputSchema: {
      type: 'object', required: ['cwd'],
      properties: {
        cwd: { type: 'string' }, title: { type: 'string' },
        task: { type: 'string', description: 'The whole task, for the lead to plan. Self-contained.' },
        subtasks: { type: 'array', items: { type: 'object', required: ['title', 'brief', 'importance'], properties: {
          title: { type: 'string' }, brief: { type: 'string', description: 'Self-contained brief for this part.' }, importance: { type: 'string', enum: ['high', 'mid', 'low'] },
          kind: { type: 'string', enum: KINDS }, write: { type: 'boolean' }, check_cmd: { type: 'string' }, expect_changes: { type: 'boolean' }, isolate: { type: 'boolean' } } } },
        lead: { type: 'string', enum: ['model', 'claude'], description: 'Who does the high-importance parts. Default: you when the Lead role is "This chat", else the lead model.' }, verify: { type: 'boolean' }, isolate: { type: 'boolean', description: 'Default isolate for writing subtasks (git repos).' },
      },
    },
  },
  {
    name: 'wingman_consensus',
    description: 'OPTIONAL (Wingman on only). Ask the same question to several models at once (roles like "lead","mid","light" or refs like "deepseek:deepseek-reasoner", up to 6) and get their independent answers side by side: second opinions on a design choice, a tricky bug theory, a risky change. Read-only; you can attach files from cwd. You weigh the answers.',
    inputSchema: { type: 'object', required: ['question'], properties: { question: { type: 'string' }, models: { type: 'array', items: { type: 'string' } }, cwd: { type: 'string' }, files: { type: 'array', items: { type: 'string' }, description: 'Paths relative to cwd to include (max 12, 60k chars).' } } },
  },
  {
    name: 'wingman_recipe',
    description: 'OPTIONAL (Wingman on only). One-call git / GitHub chores, run by the right role and checked like any job: review-diff (bug hunt on staged/uncommitted/branch changes), commit-message, pr-summary, changelog (since last tag), write-tests (isolated worktree), security-audit, explain-ci (latest failed GitHub Actions run via gh), explain-code, docs. cwd must be inside a git repo. Then wingman_wait and wingman_review.',
    inputSchema: { type: 'object', required: ['recipe', 'cwd'], properties: { recipe: { type: 'string', enum: ['review-diff', 'commit-message', 'pr-summary', 'changelog', 'write-tests', 'security-audit', 'explain-ci', 'explain-code', 'docs'] }, cwd: { type: 'string' }, base: { type: 'string', description: 'Base ref, e.g. origin/main or v1.2.0' }, extra: { type: 'string', description: 'Focus / file / run id' }, tier: { type: 'string', enum: ['lead', 'mid', 'light'] }, model: { type: 'string' } } },
  },
  { name: 'wingman_providers', description: 'List the worker providers the user set up (Codex, OpenAI-compatible APIs, local models), whether each has a key and is enabled, and their models. Keys are never shown. Setting providers up is the user\'s job (dashboard Providers page or the wingman CLI).', inputSchema: { type: 'object', properties: {} } },
];

async function call(name, a) {
  switch (name) {
    case 'wingman_delegate': {
      const r = await api('POST', '/api/jobs', { session: SESSION, brief: a.brief, kind: a.kind, tier: a.tier, model: a.model, cwd: a.cwd, sandbox: a.sandbox, title: a.title, role: a.role, manager: a.manager, schema: a.schema, checkCmd: a.check_cmd, protect: a.protect, expectChanges: a.expect_changes, isolate: a.isolate, effort: a.effort, addDirs: a.add_dirs });
      return { ...r, dashboard: DASH, next: `Worker started. Do other work, then wingman_wait {ids:["${r.id}"]}.` };
    }
    case 'wingman_wait': {
      const t = Math.min(Math.max(Number(a.timeout_s) || 240, 5), 600);
      if (a.squad) return api('GET', `/api/wait?squad=${encodeURIComponent(a.squad)}&timeout=${t}`, null, (t + 15) * 1000);
      return api('GET', `/api/wait?ids=${encodeURIComponent((a.ids || []).join(','))}&timeout=${t}`, null, (t + 15) * 1000);
    }
    case 'wingman_review': return api('POST', `/api/jobs/${a.id}/review`, { verdict: a.verdict, scores: a.scores, reason: a.reason, critique: a.critique, audited: a.audited });
    case 'wingman_result': return (await api('GET', `/api/jobs/${a.id}${a.full ? '?full=true' : ''}`)).result;
    case 'wingman_cancel': return api('POST', `/api/jobs/${a.id}/cancel`, {});
    case 'wingman_switch': { const r = await api('POST', `/api/chats/${encodeURIComponent(SESSION)}`, { on: !!a.on }); return { ok: true, chat: SESSION, on: r.on, note: r.on ? 'Wingman is ON for this chat until the user says "wingman off".' : 'Wingman is OFF for this chat. Do every step yourself.' }; }
    case 'wingman_note': await api('POST', '/api/steps', { session: SESSION, event: 'Note', role: a.role || 'Manager', text: a.text, manager: a.manager }); return { ok: true };
    case 'wingman_canary': { const s = await api('GET', '/api/state'); const ref = a.model || s.cfg.roles[a.tier] || (s.cfg.models[a.tier] && 'codex:' + s.cfg.models[a.tier]) || s.cfg.roles.light; return api('POST', '/api/canary', { model: ref }); }
    case 'wingman_squad': {
      const subs = a.subtasks?.map((t) => ({ ...t, checkCmd: t.check_cmd, expectChanges: t.expect_changes }));
      const r = await api('POST', '/api/squads', { session: SESSION, cwd: a.cwd, title: a.title, task: a.task, subtasks: subs, lead: a.lead, verify: a.verify, isolate: a.isolate });
      return { ...r, dashboard: DASH };
    }
    case 'wingman_consensus': return api('POST', '/api/consensus', { session: SESSION, question: a.question, models: a.models, cwd: a.cwd, files: a.files }, 8 * 60e3);
    case 'wingman_recipe': { const r = await api('POST', `/api/recipes/${encodeURIComponent(a.recipe)}`, { session: SESSION, cwd: a.cwd, base: a.base, extra: a.extra, tier: a.tier, model: a.model }); return { ...r, next: `Worker started. wingman_wait {ids:["${r.id}"]}, then wingman_review.` }; }
    case 'wingman_providers': { const r = await api('GET', '/api/providers'); return { providers: r.providers.map((p) => ({ id: p.id, label: p.label, enabled: p.enabled, ready: p.hasKey, key: p.keySource, models: p.models.slice(0, 20), lastTest: p.lastTest })) }; }
    case 'wingman_status': {
      const s = await api('GET', '/api/state');
      let bridge = null; try { bridge = await api('GET', '/api/bridge'); } catch { /* older broker */ }
      return {
        bridge: bridge && { route: bridge.route === 'app' ? 'Codex app-server: every Codex job is a thread in the Codex app' : 'plain codex exec (hidden from the Codex app)', engine: bridge.version, login: bridge.login, chatgpt_app_open: bridge.appOpen, error: bridge.error },
        dashboard: DASH, lead_is_you: /^host(:|$)/.test(s.cfg.roles?.lead || ''), roles: s.cfg.roles, fallbacks: s.cfg.fallbacks, routing: s.cfg.routing, squad_lead: s.cfg.squadLead,
        providers_ready: s.providers.filter((p) => p.enabled && p.hasKey).map((p) => p.id),
        credits_today_est: +s.creditsToday.toFixed(3), daily_credit_cap: s.cfg.dailyCreditCap, usd_today_est: +(s.usdToday || 0).toFixed(4), daily_usd_cap: s.cfg.dailyUsdCap, running: s.running, queued: s.queued, paused: s.paused,
        scorecard: s.card.rows.map((r) => ({ model: r.model, kind: r.kind, status: r.status, reviewed: r.reviewed, first_try: r.firstTryRate == null ? null : +(r.firstTryRate * 100).toFixed(0) + '%', avg_score: r.avgScore == null ? null : +r.avgScore.toFixed(2) })),
        canaries: Object.values(s.card.lastCanary).map((c) => ({ model: c.model, score: c.score, passed: c.passed, at: new Date(c.ts).toISOString() })),
        this_session_jobs: s.jobs.filter((j) => j.session === SESSION && !j.internal).slice(0, 20).map((j) => ({ id: j.id, title: j.title, model: j.model, tier: j.tier, status: j.status, reviewed: !!j.review })),
        this_session_squads: s.squads.filter((q) => q.session === SESSION).slice(0, 10).map((q) => ({ id: q.id, title: q.title, status: q.status })),
        unreviewed: s.jobs.filter((j) => j.session === SESSION && !j.internal && ['done', 'failed-check'].includes(j.status)).map((j) => j.id),
        alerts: s.alerts.slice(-5).map((x) => x.text),
      };
    }
    default: throw new Error('unknown tool ' + name);
  }
}

// ---- minimal MCP stdio JSON-RPC ----
const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (line) handle(line);
  }
});
process.stdin.on('end', () => process.exit(0));

async function handle(line) {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  try {
    if (method === 'initialize') { beacon(); }
    if (method === 'initialize') return write({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'wingman', version: VERSION }, instructions: 'Wingman is OPTIONAL and OFF unless the user asks for it in this chat ("use wingman", "wingman on", "use the wings"). Do not call these tools on your own initiative. When the user switches it on: load the wingman skill, then delegate suitable steps (wingman_delegate → wingman_wait → wingman_review). Every finished job must be reviewed. "wingman off" stops it for the chat.' } });
    if (method === 'ping') return write({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return write({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      try {
        const out = await call(params.name, params.arguments || {});
        return write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] } });
      } catch (e) {
        return write({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Wingman: ' + e.message }] } });
      }
    }
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
  } catch (e) { write({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } }); }
}
