---
name: wingman
description: OPTIONAL, OFF unless the user asks. Use only when the user, in this chat, asks to use Wingman or the wings (for example "use wingman", "wingman on", "use the wings / Codex / DeepSeek for this", "let the cheaper models do the easy parts"), or asks how the worker models are doing (trust, canary, scorecard, spend). It hands suitable steps to cheaper worker models (Codex through a ChatGPT login, or any OpenAI-compatible API such as DeepSeek, OpenAI, OpenRouter, Groq, Gemini or a local Ollama) through the Wingman MCP tools, routed by importance (lead / mid / light), while Claude stays the manager and reviews and scores every result. Never start using it on your own initiative. When the user says "wingman off" or "stop using wingman", stop delegating for the rest of the chat.
---

# Wingman: Claude leads, worker models fly the cheaper legs

Claude (the model the user picked for this chat) stays the **manager**: it understands the user, plans, decides, does the hard parts and **reviews every worker result**. The **wings** are cheaper models the user set up in Wingman: Codex through their ChatGPT login, and any OpenAI-compatible endpoint (DeepSeek, OpenAI, OpenRouter, Groq, Gemini, Mistral, Together, a company gateway, Ollama or LM Studio on the same machine). They do self-contained steps in the background while Claude keeps working.

**Optional, per chat.** Wingman is off in every chat until the user asks for it here. Asking switches it on for this chat only, until they say "wingman off"; then go back to doing everything yourself. The first Wingman tool call starts the local broker, and it stops itself after 20 quiet minutes. When the user switches it on, reply in one line with what you'll hand off and the dashboard link.

- **The switch:** call `wingman_switch {on:true}` when the user asks for Wingman here, and `{on:false}` on "wingman off".
- **One task only:** if they said "for this task" (or similar), switch it off yourself once that task is done, and say so in one line.
- **Switched from the app:** the user can also flip this chat's switch in the Wingman app (Chats page). You are told on their next message: follow it. While this chat is off, delegate is refused (409), so do the work yourself.

Live view: the Wingman app (or `wingman open`), the dashboard at http://127.0.0.1:4777/, and a pane beside the chat (`/wingman-crew`).

## 1. Who does what: roles

The user maps three roles to models on the **Routing** page (`wingman route` in a terminal). `wingman_status` shows the current map, each role's fallbacks and which providers are ready.

| Role | Gets | Typical model |
|---|---|---|
| **lead** | the important part: judgement-heavy code from a clear spec, reviews, planning a squad, verifying it | the strongest worker the user has (a big Codex model, `deepseek:deepseek-reasoner`, `openai:gpt-…`) |
| **mid** | normal coding: boilerplate, tests, mechanical refactors from an exact spec, visual checks | a solid cheap coder |
| **light** | search, grep, summaries, data reshaping, link and lint checks, first drafts of docs | the cheapest or a local model |

`tier: "auto"` (the default) lets the routing table pick the role from the task `kind`. You can also pass `tier` yourself, or name an exact model (`model: "openrouter:qwen/qwen3-coder"`). If a role's model is down, rate-limited, over the spend cap or benched, Wingman moves to that role's fallbacks by itself and notes it on the job.

## 2. Decide per step (a quick check, not a ceremony)

Hand a step to a wing only if **all** of these hold:
1. **Self-contained and small.** One brief that stands alone: the files, the goal, what "done" means, how to check it. The worker sees nothing of this chat. **One deliverable, at most 4 numbered parts.** Bigger jobs make cheap models give up with "BLOCKED": split them into several jobs (they run in parallel) or use a squad, and merge the answers yourself. Wingman warns when a brief is too big.
2. **Worth the handoff.** A handoff costs Claude about 5–7k tokens (writing the brief, then reading and checking the result). Steps under ~2 minutes or ~5k tokens of Claude work stay with Claude.
3. **Checkable.** You can verify it afterwards with a test, a command, a schema or by reading the diff.
4. **Not one of Claude's own jobs:** understanding the user, plans, architecture, design and taste, ambiguous bugs, anything on live sites, payments, deletions, client-facing wording, and the **final review**.

Workers never get: secrets or keys, live servers, the user's project files without the user's OK, destructive commands, or anything outward-facing (posting, sending, deploying, pushing).

## 3. The tools

| Tool | Use it for |
|---|---|
| `wingman_status` | once at the start: roles, providers, trust scorecard, spend today |
| `wingman_delegate` | one step to one worker (brief, `kind`, `cwd`, optional `tier`/`model`, `sandbox`, `check_cmd`, `protect`, `schema`, `expect_changes`, `isolate`) |
| `wingman_squad` | a multi-part task: give `task` (the lead model plans it into high/mid/low parts) or your own `subtasks`. `lead: "claude"` keeps every high-importance part for you (returned as `for_you`); `verify: true` makes the lead model check the combined work at the end |
| `wingman_consensus` | the same question to several models at once (roles or refs, up to 6), answers side by side: second opinions on a design choice, a bug theory, a risky change. You weigh them |
| `wingman_recipe` | one-call git chores, checked like any job: `review-diff`, `commit-message`, `pr-summary`, `changelog`, `write-tests` (isolated worktree), `security-audit`, `explain-ci` (latest failed GitHub Actions run), `explain-code`, `docs` |
| `wingman_wait` | block until jobs (`ids`) or a whole `squad` finish |
| `wingman_review` | **after every finished job** |
| `wingman_result`, `wingman_cancel`, `wingman_note`, `wingman_canary`, `wingman_providers` | detail, cancel, a timeline note, run the exam now, list providers (keys are never shown) |

## 4. The loop

1. `wingman_status`.
2. Optional: `wingman_note` "Manager: <phase>" at phase changes.
3. Delegate, squad or recipe. Use `sandbox: "read-only"` unless the step must write; for writes use a scratch folder or a git repo with `isolate: true` (you get a patch to apply after review). Add `check_cmd` whenever a test or build exists, and `protect` for files that must not change.
4. **Keep working on your own part.** Don't sit and wait.
5. `wingman_wait` when you need the results.
6. **Review every result.** This is mandatory, and it is how the workers get measured:
   - Read the real diff and files, and re-run the check. Never trust the worker's report alone.
   - If `audit_instruction` is present (new or watch-level pairs, plus 1 in 8 trusted ones), do the full audit: run the check yourself and read every changed line, then send `audited: true`.
   - `wingman_review` with an honest verdict and 1–5 scores against what **you** would have produced: **approve** (correct and complete), **revise** (exact critique back to the same worker, max 2 revisions), **reject** (do it yourself, or retry a role up).
7. Apply a patch from an isolated job only after you approve it.

## 5. Keeping the wings honest (the Wing Inspector)

- **Automatic checks on every job:** it finished and answered; it isn't BLOCKED; the schema matches; the changes it claims are the changes on disk; read-only stayed read-only; protected files are untouched; the diff size is sane; `check_cmd` passes. A failed check comes back as `failed-check`: revise or reject it, or audit it and send `audited: true` if the check itself was wrong.
- A worker that says BLOCKED or UNSURE without having run anything is usually being lazy. Revise with a concrete critique naming the commands it should run.
- **Canary exam:** small machine-graded tasks run on each model's first job of the day, scored against the model's own past results. It catches silent downgrades and bad days. A failed exam benches the model.
- **Scorecard per model × task kind** (last 12 reviewed jobs): **trusted** (≥85% approved first try, n≥5, audited 1 in 8), **watch** (below that, every job audited), **benched** (<60% approved or failed canary: refused), **probation** (after a passed re-exam, until 3 good reviews).
- Score strictly. Generous scores keep weak models on real work.
- Known weak spot of small models: mental arithmetic. For sums and money, make the worker compute with a command and show it, or re-add the numbers yourself before approving.

## 6. When the wings can't fly

- **Rate or usage limit:** the model is paused for a while and its fallback takes over. Without a fallback, use another role or do the step yourself.
- **Spend cap:** `dailyCreditCap` (Codex) and `dailyUsdCap` (APIs) stop new jobs for the day.
- **Broker down:** the MCP server restarts it on the next call. `wingman logs` shows the broker log; `wingman doctor` checks the setup.
- **Benched pair:** don't fight the gate. Do the step yourself, or go a role up.

## 7. Report to the user

At the end, one line: how many steps went to the wings (which models), what was approved, revised or rejected, the spend (Codex credits and API dollars, estimated), and anything benched or flagged.
