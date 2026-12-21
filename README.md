<p align="center"><img src="dashboard/icons/icon-192.png" width="96" height="96" alt="Wingman icon"></p>

<h1 align="center">Wingman</h1>

<p align="center"><b>Your lead AI keeps the hard parts. Cheaper models fly the rest, and every result gets checked.</b></p>

<p align="center">
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-ffb454?style=flat-square"></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-4fd6e8?style=flat-square">
  <img alt="zero dependencies" src="https://img.shields.io/badge/dependencies-0-4fd6e8?style=flat-square">
  <img alt="Windows, macOS, Linux" src="https://img.shields.io/badge/runs%20on-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-1b2436?style=flat-square">
  <img alt="MCP server" src="https://img.shields.io/badge/MCP-13%20tools-1b2436?style=flat-square">
</p>

<p align="center"><a href="https://maxspecterzero.github.io/wingman/"><b>Website</b></a> &nbsp;|&nbsp; <a href="https://github.com/MaxSpecterZero/wingman/releases/latest"><b>Download</b></a> &nbsp;|&nbsp; <a href="#install"><b>Install</b></a></p>

<p align="center"><img src="docs/mission.png" alt="The Mission page: brief the crew, pick the lead, mid and light models, follow every step" width="900"></p>

<p align="center"><img src="docs/deck.png" alt="The Deck: lead, mid and light roles in formation, jobs as flight strips" width="900"></p>

Wingman is a local crew manager for AI coding agents. The agent you already work with (Claude Code, Cursor, Windsurf, Gemini CLI, Codex…) stays the **lead**: it understands you, plans, does the hard parts and reviews every result. Through 13 MCP tools it hands self-contained steps to **worker models** that cost less: your ChatGPT plan through Codex, your Claude plan through Claude Code, or any OpenAI-compatible API (DeepSeek, OpenAI, OpenRouter, Groq, Gemini, Mistral, xAI, Together, a company gateway, or Ollama on your own machine).

Every job is checked automatically, scored by the lead, and fed into a scorecard that benches models that keep failing a kind of task. One small Node program, no dependencies, no cloud of its own: everything runs on `127.0.0.1`.

## What it does

- **Roles by importance.** Map *lead*, *mid* and *light* to any models you like. The important part of a task goes to the strongest model, middle work to a solid cheap coder, simple chores to the cheapest or a local model. Each role has fallbacks that take over when a model is down, rate-limited or benched.
- **Any OpenAI-compatible endpoint.** 20 presets plus custom URLs. Your ChatGPT login works through the Codex CLI and your Claude login through Claude Code; keys stay in a private local file and are never sent to the dashboard.
- **Always the newest models.** Wingman reads the model list your Codex plan offers, the Claude models, and the live `/models` list of every API you connected, every 12 hours or when you ask. New models get a *New* badge in the picker; when a newer version of a model a role uses appears (`gpt-6.2-sol` → `gpt-6.3-sol`, `claude-opus-5-5` → `claude-opus-6`), Routing offers a one-click switch, or switches by itself if you turn that on.
- **A model picker, not a text box.** Pick any model for any role or fallback from one searchable list grouped by where it runs, with its state (ready, needs sign-in, needs a key). Not connected yet? Connect a provider or a custom gateway from the same list.
- **Squads.** Give one task; the lead model reads the code and splits it into high, mid and low-importance parts, the parts run on the matching roles (read-only ones in parallel), and the lead verifies the combined result. Or keep every high-importance part for your own agent.
- **Ask several.** The same question to up to 6 models at once, answers side by side, for second opinions on a design or a bug theory.
- **Git and GitHub shortcuts.** Review the diff, write the commit message, draft the PR, changelog since the last tag, add tests in an isolated worktree, security audit, explain a failed GitHub Actions run, explain code, refresh docs. Each is a checked worker job.
- **The Wing Inspector.** Automatic checks on every job (it finished, claimed changes match the disk, read-only stayed read-only, protected files untouched, schema, your test command), a daily canary exam per model, and a trust scorecard per model and task kind: trusted, watch, benched, probation.
- **Mission home.** Type a task, pick the lead, mid and light models right in the composer, choose squad, one job or ask several, and follow every part as a foldable step row while it runs.
- **A real cockpit.** A dashboard and desktop app with jobs as flight strips, a command palette (`Ctrl K` / `⌘ K`), Vim-style navigation and keyboard review.
- **A CLI** with all of the above, `--json` output and shell completion for bash, zsh, fish and PowerShell.
- **Spend caps.** Daily caps for Codex credits and API dollars; costs are estimated per job from token usage and your price table.

## Install

Needs [Node.js 20+](https://nodejs.org). Git is recommended (worktrees, recipes); the [GitHub CLI](https://cli.github.com) is optional (PRs, issues, CI).

**macOS and Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/MaxSpecterZero/wingman/main/scripts/install.sh | sh
```

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/MaxSpecterZero/wingman/main/scripts/install.ps1 | iex
```

**Or by hand, anywhere**

```sh
git clone https://github.com/MaxSpecterZero/wingman ~/.wingman/app
node ~/.wingman/app/bin/wingman.mjs install          # Claude Code
node ~/.wingman/app/bin/wingman.mjs install --client all
```

`install` registers the MCP server with your agent, adds the skill and timeline hooks for Claude Code, and creates an app launcher (Start menu on Windows, `~/Applications/Wingman.app` on macOS, a `.desktop` entry on Linux). Supported clients: `claude`, `claude-desktop`, `cursor`, `windsurf`, `gemini`, `codex`, or `all`. `wingman install --off` removes it again; it backs up every settings file it touches.

Then check the setup:

```sh
wingman doctor
```

**Release downloads** (if you'd rather not use the one-liners): [Releases](https://github.com/MaxSpecterZero/wingman/releases/latest) has a package per system. Unpack it somewhere it can stay, then run the installer inside: `Install Wingman.cmd` on Windows (includes `Wingman.exe`, the native window), `Install Wingman.command` on macOS (right-click > Open the first time), `./install` on Linux. You can also run `scripts/install.sh` or `scripts\install.ps1` from a clone: both install from the folder they are in.

## Connect your models

```sh
wingman providers add deepseek            # asks for the key, hidden; then tests it
wingman providers add openrouter
wingman providers add ollama              # local, no key
wingman providers add gateway --base-url https://llm.example.com/v1 --key-env GATEWAY_KEY
wingman providers                         # list (keys are never printed)
```

Or use the **Providers** page in the app: pick a preset, paste a key, *Fetch models*, *Test*.

| Preset | Endpoint |
|---|---|
| `codex` | your ChatGPT plan through the [Codex CLI](https://github.com/openai/codex) (`codex login`) |
| `claude` | your Claude plan through the [Claude Code](https://github.com/anthropics/claude-code) CLI you installed (`claude auth login`): `claude:opus`, `claude:sonnet`, `claude:haiku` always run the newest of each |
| `claudeapp` | your Claude plan through the Claude Code built into the **Claude desktop app** (Windows, macOS, Linux): `claudeapp:opus`, `claudeapp:sonnet`, `claudeapp:haiku`. The app keeps that copy up to date itself |
| `openai`, `deepseek`, `openrouter`, `anthropic`, `gemini`, `groq`, `mistral`, `xai`, `together`, `fireworks`, `moonshot`, `qwen`, `cerebras`, `nvidia`, `zai`, `vercel` | their OpenAI-compatible APIs and gateways |
| `ollama`, `lmstudio`, `vllm`, `litellm` | local or self-hosted servers |
| `custom` | any `…/v1` URL that speaks `chat/completions` |

### Claude: CLI and desktop app, kept apart

Wingman treats the two ways you may have Claude Code as two separate engines, each with its own status, version, sign-in and group in the model picker:

- **Claude Code CLI** (`claude:`): the `claude` command you installed yourself.
- **Claude app** (`claudeapp:`): the Claude Code that the Claude desktop app downloads and updates by itself. Wingman finds it in the app's data folder: `%APPDATA%\Claude` or the Microsoft Store package on Windows, `~/Library/Application Support/Claude` on macOS, `~/.config/Claude` on Linux. Nothing else needs installing. If the app is there but its copy isn't downloaded yet, open the app's Code tab once.

The Claude app keeps its sign-in to itself: its own chats are signed in, but no other program (Wingman included) can borrow that login. Claude **workers** therefore need one sign-in of their own. Both engines share your `~/.claude` folder, so one sign-in covers both, and Wingman tells you when that saved sign-in has expired. Use the **Sign in workers** button on the Providers page or in the picker, or run:

```bash
wingman claude                 # both engines: found, version, signed in
wingman claude login --app     # opens a terminal to sign in (drop --app for the CLI)
```

Both engines share the Claude lane (`maxParallelClaude`) and the same safety rails. `WINGMAN_CLAUDE` and `WINGMAN_CLAUDE_APP` point at a specific program if you need to.

A key can be saved (kept in `secrets.json` in the data folder, readable only by you) or read from an environment variable (`--key-env`). Models are written as `<provider>:<model>`, for example `deepseek:deepseek-chat` or `ollama:qwen3-coder`.

### The Claude chat is the lead

When Wingman runs inside a Claude chat (the Claude app's Code tab or Claude Code in a terminal), that chat is already signed in and already understands your task, so it can be the lead itself:

```sh
wingman route lead host --fallback claude:opus    # "This chat" leads; Opus covers lead jobs sent from elsewhere
```

In the picker this is **This chat**, offered only for the lead role. With it:

- squads started from the chat (`wingman_squad`) are planned by the chat, which keeps the high-importance parts and does the final check itself; mid and light parts go to the crew;
- squads and lead jobs started from the app or a terminal go to the lead fallbacks, since the chat can't be called from outside;
- the Deck, Routing and Providers pages show which chat leads and whether it is signed in. Wingman learns this from the MCP server and hooks that run inside the chat: it reads only the app's name and version, never its tokens or account details.

### Newest models

```sh
wingman models              # every model you can pick, marked "new" when it just appeared
wingman models check        # ask Codex, Claude and every connected API for their lists now
wingman models upgrade      # move roles and fallbacks to newer versions (asks first; --all does not)
wingman models auto on      # switch to newer versions by themselves when they appear
```

Where the lists come from: the model list the Codex CLI keeps for your plan (only the models it shows, never its account fields), Claude Code's aliases (or Anthropic's `/v1/models` when you saved an Anthropic key or set `ANTHROPIC_API_KEY`), and each connected provider's `/models`. A source that is down keeps its last list. The first check only records what is there, so nothing is called new on day one. Aliases such as `opus` or `deepseek-chat` are never "upgraded": they already follow the newest.

## Who does what

```sh
wingman route                                                  # show the map
wingman route lead deepseek:deepseek-reasoner --fallback codex:gpt-6.2-sol
wingman route mid  openrouter:qwen/qwen3-coder
wingman route light ollama:qwen3:8b
wingman route kind tests light                                 # move a task kind to another role
```

| Role | Gets by default |
|---|---|
| **lead** | `review`, `feature`, `plan`, squad planning and verification |
| **mid** | `boilerplate`, `tests`, `refactor`, `visual`, `other` |
| **light** | `search`, `summarize`, `data`, `docs` |

A job can also name its role (`--tier lead`) or an exact model (`--model groq:llama-3.3-70b`).

### Workers at full ability

Mid and light workers are not cut-down versions of a model. Every worker thinks, searches and uses its skills the way that model does in your own chats:

- **Thinking.** Each role has a thinking level, set on the role card or with `wingman effort <role> <level>`. Mid and light default to `auto`: the reasoning effort your own Codex uses (`model_reasoning_effort` in `~/.codex/config.toml`, else the model's own default). Lead defaults to `high`. Levels: `auto`, `low`, `medium`, `high`, `xhigh`, `max`.
- **Knowledge.** Codex workers keep web search, multi-agent, goals and image generation. Claude Code workers load your own Claude setup (CLAUDE.md, skills, plugins, settings) and get WebSearch, WebFetch, Skill and TodoWrite in every job. API workers use the provider's own temperature and output limits, have no step cap, and keep everything they read until the history passes about 100k tokens.
- **What stays off** is only what acts outside the job folder: driving your browser or desktop (browser use, computer use), your connected apps, plugins and MCP connectors (mail, accounts, publishing), and offers to install tools. The sandbox still fences where a worker may write.

```sh
wingman effort                 # lead high · mid auto · light auto
wingman effort light xhigh     # make light workers think harder
```

## Use it

From your agent: say *"use wingman"* in a chat. Wingman is **off by default in every chat** and stays off until you ask; *"wingman off"* stops it. The agent then delegates with the MCP tools, waits, and reviews every result.

From a terminal:

```sh
wingman run "List every TODO in src/ with file and line" --kind search -w
wingman squad "Add rate limiting to the API, with tests" --verify -w
wingman ask "Is a queue or a cron better for these retries?" --models lead,deepseek:deepseek-reasoner --files src/retry.js
wingman jobs  ·  wingman job <id>  ·  wingman approve <id>  ·  wingman revise <id> "the test misses the empty case"
```

### Git and GitHub shortcuts

Run inside a repo. Each one is a checked worker job on the role that suits it.

| Command | Does |
|---|---|
| `wingman review [--base origin/main]` | bug-hunting review of staged, uncommitted or branch changes |
| `wingman commit [--yes]` | Conventional Commits message for what is staged (`--yes` commits with it) |
| `wingman pr [--create]` | PR title and description (`--create` opens it with `gh`) |
| `wingman changelog [--base v1.2.0]` | Keep a Changelog section since the last tag |
| `wingman tests` | adds tests for the change in an isolated worktree, returns a patch |
| `wingman audit` | security audit of the change |
| `wingman ci [run-id]` | explains the latest failed GitHub Actions run |
| `wingman explain [path]` | plain-language tour of a file, folder or repo |
| `wingman docs` | brings README and docs up to date (isolated) |
| `wingman git status\|log\|branches\|diffstat\|stash\|remotes\|tags\|contributors\|prs\|issues\|runs\|repo` | quick read-only views |

### Shell completion

```sh
wingman completion bash >> ~/.bashrc
wingman completion zsh  >> ~/.zshrc
wingman completion fish > ~/.config/fish/completions/wingman.fish
wingman completion powershell >> $PROFILE
```

## The app

`wingman app` opens the cockpit: a native window on Windows (`Wingman.exe`, WebView2), a chromeless Chrome, Edge or Brave window on macOS and Linux, or your browser. The dashboard is also an installable web app (*Install Wingman* in Chrome or Edge). It lives at `http://127.0.0.1:4777/` and is protected by a per-run token.

Pages: **Mission** (the home: composer and live step rows), **Deck** (the formation and live flight strips), **Jobs**, **Squads**, **Ask several**, **Git & GitHub**, **Providers**, **Routing**, **Inspector**, **Chats** (per-chat on/off switches).

| Keys | Action |
|---|---|
| `Ctrl K` / `⌘ K`, `/` | search and run any command |
| `N` · `Shift N` · `Shift S` | new mission · new job · new squad |
| `G` then `M D J S A G P R I C` | go to Mission, Deck, Jobs, Squads, Ask, Git, Providers, Routing, Inspector, Chats |
| `J` / `K`, `Enter` | next / previous strip, open it |
| `A` / `R` / `B` | approve, reject, send back (in an open job) |
| `Ctrl Enter` | send the form you are in |
| `?` · `Esc` | all shortcuts · close |

## How the workers are kept honest

1. **Automatic checks on every job:** it finished and answered without giving up; the schema matches; the changes it claims are the changes on disk (silent changes are flagged); read-only stayed read-only; protected paths are untouched; the diff size is sane; your `check_cmd` passes.
2. **The lead reviews every result** with approve, revise or reject and 1–5 scores against what it would have produced itself. *Revise* sends the critique back to the same worker conversation.
3. **Spot audits:** new and watch-level pairs are audited on every job, trusted pairs 1 in 8 at random. An audited approval must say what was verified.
4. **Canary exam:** six small machine-graded tasks on each model's first job of the day, scored against that model's own history, so silent downgrades and bad days get caught. An exam the worker app could not run at all (a Codex update, a sign-in problem) raises an alert but does not bench the model.
5. **Scorecard per model × task kind:**

   | Level | Rule | Effect |
   |---|---|---|
   | trusted | ≥85% approved first try, at least 5 jobs | normal use, audited 1 in 8 |
   | watch | below trusted | every job audited |
   | benched | <60% approved, or a failed canary | refused; the role's fallback takes over |
   | probation | after a passed re-exam | until 3 good reviews |

## MCP tools

| Tool | For |
|---|---|
| `wingman_delegate` | one self-contained step to a worker (role or model, sandbox, check command, protected paths, schema, isolated worktree) |
| `wingman_squad` | a multi-part task split by importance across lead, mid and light |
| `wingman_consensus` | the same question to several models, answers side by side |
| `wingman_recipe` | the git and GitHub shortcuts above |
| `wingman_wait`, `wingman_review`, `wingman_result`, `wingman_cancel` | the job loop |
| `wingman_status`, `wingman_providers`, `wingman_canary`, `wingman_note`, `wingman_switch` | state, providers (no keys), exams, timeline notes, per-chat on/off |

## Configuration

Settings live in `config.json` in the data folder (`~/.wingman`, or `WINGMAN_DATA`). Change them in the app, with `wingman config <key> <value>`, or by hand.

| Setting | Default | Meaning |
|---|---|---|
| `roles` | Codex models | model per role |
| `fallbacks` | none | models tried in order when a role's model fails |
| `routing` | see above | task kind → role |
| `squadLead` | `model` | `claude`: high-importance squad parts go back to your agent |
| `maxParallel` / `maxParallelApi` / `maxParallelClaude` | 2 / 4 / 2 | jobs at once (Codex / APIs / Claude Code) |
| `modelCheckHours` | 12 | how often to look for new models (`0` = only when you ask) |
| `autoUpgrade` | `false` | switch roles to newer versions of their models by themselves |
| `dailyCreditCap` / `dailyUsdCap` | 25 / 5 | stop new jobs for the day at this estimated spend |
| `prices` | `{}` | USD per million tokens, e.g. `{"deepseek:deepseek-chat": {"in": 0.28, "out": 0.42}}` |
| `roleEffort` | lead `high`, mid and light `auto` | thinking level per role (`auto` = as in your own Codex) |
| `effort` | `{}` | thinking level for one model, e.g. `{"gpt-6-luna": "high"}`; wins over `roleEffort` |
| `apiMaxSteps` | 0 | tool steps per API job (`0` = no limit; the job timeout and spend caps still apply) |
| `jobTimeoutMin` | 15 | per job |
| `idleMin` | 20 | the broker stops itself after this many quiet minutes |
| `canaryDaily` | `true` | daily exam per model |
| `auditEvery` | 8 | trusted pairs: 1 in N jobs audited |
| `port` | 4777 | dashboard and API port on 127.0.0.1 |

## Security and privacy

- Everything listens on `127.0.0.1` only. Requests need the per-run token; a host check blocks DNS-rebinding.
- API keys are stored in `secrets.json` (file mode 600 on macOS and Linux) and never leave the broker: not to the dashboard, not to the MCP tools, not to the workers.
- Workers run in the folder you give them. API workers get a tool set (list, read, search, read-only git; write and run only in write jobs) that cannot leave that folder. Write jobs in git repos can run in a throwaway worktree and come back as a patch.
- Workers never drive your browser or desktop and never get your connected apps or MCP connectors, so they cannot send, post or publish anything. Web search and fetch are read-only.
- Wingman sends your prompts only to the providers you set up. It has no telemetry. Checking for new models only asks those same providers for their model lists.

## Develop

```sh
git clone https://github.com/MaxSpecterZero/wingman && cd wingman
node bin/wingman.mjs doctor
npm test                       # offline suite, no model is called
node test/run-all.mjs --live   # also the tests that call real Codex models
```

The code is plain ES modules with no build step: `src/broker.mjs` (job server), `src/agent.mjs` (tool loop for API workers), `src/providers.mjs`, `src/codex.mjs`, `src/claude.mjs` (Claude Code worker: CLI and desktop-app engines), `src/discover.mjs` (newest-model discovery), `src/inspector.mjs`, `src/recipes.mjs`, `src/mcp.mjs`, `bin/wingman.mjs` (CLI), `dashboard/index.html` (the whole app UI). The Windows window is in `app/source` (C#, .NET 10); `scripts/make-icons.mjs` renders every icon from `dashboard/icon.svg`.

Ideas borrowed, with thanks, from the patterns of open projects in this space: architect and editor models working as a pair, gateways that put many providers behind one API, multi-model consensus tools for MCP, and agent CLIs with git workflows. No code was copied.

## Licence

[MIT](LICENSE) © Max Specter
