// The Claude chat that is using Wingman ("the host"). Its Claude app or Claude Code keeps its own sign-in to itself:
// no other program, not even a child process, can borrow it. So Wingman never tries to. Instead the chat itself is the
// lead (it plans, keeps the hard parts and checks the result), and Claude *workers* run on the shared CLI sign-in.
//
// hostInfo() reads only harmless markers the host sets for its own tools: which app started the chat and its version.
// It never reads tokens, account ids or any secret value.

export const HOST_PROVIDER = 'host';
export const HOST_REF = 'host:chat';
export const isHostRef = (ref) => /^host(:|$)/.test(String(ref || ''));

/** What started this process's Claude chat, or null when it does not run inside one. */
export function hostInfo(env = process.env) {
  if (env.WINGMAN_WORKER) return null;               // a Wingman worker is not a host
  const entry = env.CLAUDE_CODE_ENTRYPOINT || null;
  const appVersion = env.CLAUDE_CODE_DESKTOP_APP_VERSION || null;
  if (!entry && !appVersion && !env.CLAUDECODE) return null;
  const clean = (v) => (v ? String(v).replace(/[^\w.\-+ ]/g, '').slice(0, 40) : null);
  return {
    kind: appVersion ? 'app' : 'cli',                 // the Claude desktop app, or Claude Code in a terminal / IDE
    entry: clean(entry),
    appVersion: clean(appVersion),
    ownLogin: !!(env.CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH || appVersion), // the host signs in for itself
  };
}

export const HOST_LABEL = 'This chat';
export const HOST_NOTE = 'the Claude chat that uses Wingman: it plans, keeps the important parts and checks the result itself';
