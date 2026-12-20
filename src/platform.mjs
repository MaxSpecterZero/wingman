// Platform layer: everything that differs between Windows, macOS and Linux lives here. Zero dependencies.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const OS = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
export const IS_WIN = OS === 'windows';
export const IS_MAC = OS === 'macos';

/** Find an executable on PATH (adds .exe/.cmd on Windows). Returns the full path or null. */
export function which(name) {
  const exts = IS_WIN ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase()) : [''];
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  for (const dir of (process.env[key] || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of IS_WIN && !path.extname(name) ? ['', ...exts] : ['']) {
      const p = path.join(dir.replace(/^"|"$/g, ''), name + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
    }
  }
  return null;
}

/** Kill a process and all its children. On POSIX the child must have been spawned with detached:true (own group). */
export function killTree(pid) {
  if (!pid) return;
  if (IS_WIN) { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* gone */ } return; }
  try { process.kill(-pid, 'SIGKILL'); } catch { /* not a group leader */ }
  try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
}

/** spawn() options that make killTree() work on every OS. */
export const treeOpts = () => (IS_WIN ? { windowsHide: true } : { detached: true });

/** Open a URL or custom-scheme link (codex://…) with the OS. */
export function openUrl(url) {
  const [cmd, args] = IS_WIN ? ['explorer.exe', [url]] : IS_MAC ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { windowsHide: true, detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

/** Is a process with this image name running? (best effort, false when unknown) */
export function isRunning(pattern) {
  try {
    if (IS_WIN) {
      const out = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      return new RegExp(pattern, 'i').test(out);
    }
    return spawnSync('pgrep', ['-if', pattern], { timeout: 5000 }).status === 0;
  } catch { return false; }
}

/** Chromium-family browsers that can open a page as a borderless "app" window (--app=URL). */
export function findAppBrowser() {
  const local = process.env.LOCALAPPDATA || '';
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const cands = IS_WIN
    ? [...pf.flatMap((p) => [path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(p, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')]), path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')]
    : IS_MAC
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Arc.app/Contents/MacOS/Arc']
      : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'].map(which);
  return cands.find((p) => p && fs.existsSync(p)) || null;
}

/** Open the dashboard as its own app window: Chromium --app mode with its own profile, else the default browser. */
export function openAppWindow(url, profileDir) {
  const b = findAppBrowser();
  if (!b) { openUrl(url); return 'browser'; }
  const args = [`--app=${url}`, '--window-size=1360,880', '--no-first-run', '--no-default-browser-check'];
  if (profileDir) { fs.mkdirSync(profileDir, { recursive: true }); args.push(`--user-data-dir=${profileDir}`); }
  spawn(b, args, { detached: true, stdio: 'ignore', windowsHide: false }).on('error', () => openUrl(url)).unref();
  return 'app';
}

/** The shell line the worker house rules describe. */
export function shellHint() {
  if (IS_WIN) return 'Tools on this Windows PC: PowerShell and node. Write text files as UTF-8 without a BOM (use node or [IO.File]::WriteAllText, never Set-Content/Out-File for code or JSON). Read big files in parts: `Get-Content <file> | Select-Object -Skip <n> -First 150`.';
  return `Tools on this ${IS_MAC ? 'macOS' : 'Linux'} machine: a POSIX shell (bash/zsh), coreutils and node. Read big files in parts: \`sed -n '<from>,<to>p' <file>\`.`;
}

export const home = () => os.homedir();
