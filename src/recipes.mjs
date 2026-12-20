// Recipes: ready-made worker jobs for everyday git / GitHub chores. Each one gathers its own context (diff, log, CI log)
// and becomes a normal Wingman job, so it is checked, scored and reviewed like any other. Zero dependencies.
import { execFileSync } from 'node:child_process';

const DIFF_CAP = 60000;
const sh = (cmd, args, cwd, cap = DIFF_CAP) => {
  try {
    const out = execFileSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60e3 });
    return out.length > cap ? out.slice(0, cap) + `\n… [${out.length - cap} more chars cut]` : out;
  } catch (e) { return `(${cmd} ${args.join(' ')} failed: ${String(e.stderr || e.message).trim().slice(0, 300)})`; }
};
const git = (cwd, ...a) => sh('git', ['--no-pager', ...a], cwd);
const defaultBase = (cwd) => {
  for (const b of ['origin/main', 'origin/master', 'main', 'master']) { try { execFileSync('git', ['rev-parse', '--verify', '-q', b], { cwd, stdio: 'ignore', windowsHide: true }); return b; } catch { /* next */ } }
  return 'HEAD~1';
};
const lastTag = (cwd) => { try { return execFileSync('git', ['describe', '--tags', '--abbrev=0'], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
/** The change under review: staged if anything is staged, else working tree, else base...HEAD. */
function changeSet(cwd, base) {
  const staged = git(cwd, 'diff', '--cached');
  if (staged.trim() && !staged.startsWith('(')) return { label: 'staged changes', diff: staged, stat: git(cwd, 'diff', '--cached', '--stat') };
  const wt = git(cwd, 'diff');
  if (wt.trim() && !wt.startsWith('(') && !base) return { label: 'uncommitted changes', diff: wt, stat: git(cwd, 'diff', '--stat') };
  const b = base || defaultBase(cwd);
  return { label: `${b}...HEAD`, diff: git(cwd, 'diff', `${b}...HEAD`), stat: git(cwd, 'diff', '--stat', `${b}...HEAD`) };
}

const FINDINGS = { type: 'object', required: ['summary', 'findings'], properties: {
  summary: { type: 'string' },
  findings: { type: 'array', items: { type: 'object', required: ['severity', 'file', 'line', 'issue', 'fix'], properties: {
    severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] }, file: { type: 'string' }, line: { type: 'integer' }, issue: { type: 'string' }, fix: { type: 'string' } } } } } };

export const RECIPES = {
  'review-diff': {
    label: 'Review my diff', icon: 'eye', role: 'lead', kind: 'review', sandbox: 'read-only', schema: FINDINGS,
    about: 'Bug-hunting review of staged / uncommitted / branch changes, findings with file:line and a fix.',
    build: ({ cwd, base }) => { const c = changeSet(cwd, base); return `Review the ${c.label} in this repository for real bugs: wrong logic, missed edge cases, broken error handling, security holes, races, API misuse. Read the surrounding code with your tools before you judge a line. Ignore style nits. Report each finding with severity, file, line, the issue and a concrete fix. If there is nothing real, return an empty findings list.\n\nFiles:\n${c.stat}\n\nDiff:\n${c.diff}`; },
  },
  'commit-message': {
    label: 'Write commit message', icon: 'commit', role: 'light', kind: 'docs', sandbox: 'read-only',
    schema: { type: 'object', required: ['subject', 'body'], properties: { subject: { type: 'string' }, body: { type: 'string' } } },
    about: 'Conventional-commit subject + body for what is staged (or the working tree).',
    build: ({ cwd }) => { const c = changeSet(cwd, null); return `Write a git commit message for the ${c.label} below. Subject: Conventional Commits style (feat|fix|docs|refactor|test|chore|perf|build|ci)(optional scope): imperative, max 72 chars. Body: what changed and why, wrapped at 72, bullets allowed. Match the tone of recent commits:\n${git(cwd, 'log', '--oneline', '-12')}\n\nFiles:\n${c.stat}\n\nDiff:\n${c.diff}`; },
  },
  'pr-summary': {
    label: 'PR description', icon: 'pr', role: 'mid', kind: 'docs', sandbox: 'read-only',
    about: 'Title + description (summary, changes, testing, risks) for this branch against its base.',
    build: ({ cwd, base }) => { const b = base || defaultBase(cwd); return `Write a pull-request title and description for the changes ${b}...HEAD. Sections: Summary (2–3 sentences), Changes (bullets, grouped), How to test, Risks / follow-ups. Be concrete; read code with your tools when the diff is unclear. Output Markdown, first line "# <title>".\n\nCommits:\n${git(cwd, 'log', '--oneline', `${b}..HEAD`)}\n\nFiles:\n${git(cwd, 'diff', '--stat', `${b}...HEAD`)}\n\nDiff:\n${git(cwd, 'diff', `${b}...HEAD`)}`; },
  },
  changelog: {
    label: 'Changelog since last tag', icon: 'list', role: 'light', kind: 'docs', sandbox: 'read-only',
    about: 'Keep-a-Changelog section (Added / Changed / Fixed / Removed) from the commits since the last tag.',
    build: ({ cwd, base }) => { const from = base || lastTag(cwd); const range = from ? `${from}..HEAD` : 'HEAD'; return `Write a "Keep a Changelog" style section for the commits in ${range} (since ${from || 'the start'}). Group under Added / Changed / Fixed / Removed / Security; skip empty groups; one line per user-visible change, merge related commits, leave out pure chores. Output Markdown only.\n\nCommits:\n${git(cwd, 'log', '--no-merges', '--pretty=format:%h %s%n%b', range).slice(0, 40000)}`; },
  },
  'write-tests': {
    label: 'Write tests', icon: 'flask', role: 'mid', kind: 'tests', sandbox: 'workspace-write', isolate: true, expectChanges: true,
    about: 'Adds tests for the changed code using the project\'s own test framework, then runs them (in a throwaway worktree).',
    build: ({ cwd, base, extra }) => { const c = changeSet(cwd, base); return `Add focused tests for the code changed below, using the test framework and folder layout this project already uses (find them first). Cover the main path and the edge cases the change introduces. Do not change non-test code. Run the tests and report the exact command and its result.${extra ? `\nExtra instructions: ${extra}` : ''}\n\nFiles:\n${c.stat}\n\nDiff:\n${c.diff}`; },
  },
  'security-audit': {
    label: 'Security audit', icon: 'shield', role: 'lead', kind: 'review', sandbox: 'read-only', schema: FINDINGS,
    about: 'Looks for injection, path traversal, secrets in code, unsafe deserialisation, auth gaps, SSRF, risky deps.',
    build: ({ cwd, extra }) => `Audit this repository for security problems: command / SQL / template injection, path traversal, secrets or keys committed in code, unsafe deserialisation or eval, missing auth checks, SSRF, open redirects, weak crypto, risky dependency versions. Search the code with your tools (start with entry points, request handlers, shell calls, file paths built from input). Only report what you can point to in the code, with file and line.${extra ? `\nFocus: ${extra}` : ''}\n\nTracked files:\n${git(cwd, 'ls-files').slice(0, 12000)}`,
  },
  'explain-ci': {
    label: 'Explain failing CI', icon: 'alert', role: 'mid', kind: 'review', sandbox: 'read-only',
    about: 'Reads the latest failed GitHub Actions log (gh) and explains the cause with a fix.',
    build: ({ cwd, extra }) => { const id = extra && /^\d+$/.test(extra) ? extra : null; const runs = sh('gh', ['run', 'list', '--status', 'failure', '--limit', '1', '--json', 'databaseId,displayTitle,workflowName,headBranch'], cwd, 4000); let rid = id; try { rid ||= JSON.parse(runs)[0]?.databaseId; } catch { /* no gh */ } const logs = rid ? sh('gh', ['run', 'view', String(rid), '--log-failed'], cwd, 50000) : '(no failed run found, or gh is not installed / logged in)'; return `A CI run failed. Find the root cause from the log below, look at the code it points to with your tools, and explain: 1) what failed, 2) why, 3) the exact fix (file, change). Say "flaky / infra" only with evidence.\n\nRun: ${runs}\n\nFailed steps log:\n${logs}`; },
  },
  'explain-code': {
    label: 'Explain this code', icon: 'book', role: 'light', kind: 'summarize', sandbox: 'read-only',
    about: 'Plain-language tour of a file or folder: what it does, main flow, entry points, gotchas.',
    build: ({ cwd, extra }) => `Explain ${extra || 'this repository'} to a developer who is new to it: what it does, the main flow, entry points, key files and data structures, and anything surprising. Read the code with your tools; cite file:line. Keep it under 600 words.`,
  },
  docs: {
    label: 'Update README/docs', icon: 'doc', role: 'mid', kind: 'docs', sandbox: 'workspace-write', isolate: true, expectChanges: true,
    about: 'Brings the README / docs in line with the current code (in a throwaway worktree).',
    build: ({ cwd, extra }) => `Update the README and docs of this repository so they match the current code: install steps, commands, options, examples. Check every claim against the code with your tools. Keep the existing tone and structure; change only what is out of date or missing.${extra ? `\nFocus: ${extra}` : ''}\n\nRecent commits:\n${git(cwd, 'log', '--oneline', '-20')}`,
  },
};

export function recipeList() {
  return Object.entries(RECIPES).map(([id, r]) => ({ id, label: r.label, icon: r.icon, role: r.role, kind: r.kind, write: r.sandbox === 'workspace-write', about: r.about }));
}

/** Turn a recipe into a createJob() body. */
export function recipeJob(id, { cwd, base, extra, tier, model, session }) {
  const r = RECIPES[id];
  if (!r) throw new Error(`unknown recipe "${id}" (have: ${Object.keys(RECIPES).join(', ')})`);
  if (base && !/^[\w./~^@{}-]{1,100}$/.test(base)) throw new Error('bad base ref');
  return {
    title: `${r.label}${extra ? ` · ${String(extra).slice(0, 40)}` : ''}`, role: `${id} recipe`, kind: r.kind, tier: tier || r.role, model,
    sandbox: r.sandbox, isolate: !!r.isolate, expectChanges: !!r.expectChanges, schema: r.schema || null, cwd, session, recipe: id,
    brief: r.build({ cwd, base, extra }),
  };
}

// ---------- read-only git / gh panel for the dashboard ----------
const GIT_CMDS = {
  status: ['git', ['status', '--short', '--branch']],
  log: ['git', ['log', '--graph', '--pretty=format:%h%d %s · %an, %ar', '-40']],
  branches: ['git', ['branch', '-a', '-vv', '--sort=-committerdate']],
  diffstat: ['git', ['diff', '--stat', 'HEAD']],
  stash: ['git', ['stash', 'list']],
  remotes: ['git', ['remote', '-v']],
  tags: ['git', ['tag', '--sort=-creatordate', '-n1']],
  contributors: ['git', ['shortlog', '-sne', 'HEAD']],
  prs: ['gh', ['pr', 'list', '--limit', '20', '--json', 'number,title,author,headRefName,updatedAt,isDraft,url']],
  issues: ['gh', ['issue', 'list', '--limit', '20', '--json', 'number,title,author,labels,updatedAt,url']],
  runs: ['gh', ['run', 'list', '--limit', '15', '--json', 'databaseId,displayTitle,workflowName,status,conclusion,headBranch,createdAt,url']],
  repo: ['gh', ['repo', 'view', '--json', 'nameWithOwner,description,url,stargazerCount,forkCount,defaultBranchRef,visibility']],
};
export const GIT_PANEL = Object.keys(GIT_CMDS);
export function gitPanel(cwd, cmd) {
  const c = GIT_CMDS[cmd];
  if (!c) throw new Error(`unknown git view "${cmd}"`);
  const [bin, args] = c;
  const out = bin === 'git' ? git(cwd, ...args) : sh(bin, args, cwd, 200000);
  if (bin === 'gh') { try { return { cmd, json: JSON.parse(out) }; } catch { return { cmd, text: out }; } }
  return { cmd, text: out };
}
