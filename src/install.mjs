// Wingman installer for Windows, macOS and Linux. Zero dependencies.
//   wingman install                      Claude Code: MCP server, timeline hooks, skill, crew pane + app shortcut
//   wingman install --client cursor      also: claude-desktop | codex | gemini | windsurf | all
//   wingman install --off                remove Wingman from the client(s); files and data stay
// Every config file it touches is backed up first (<file>.bak-wingman-<time>) and only Wingman's own entries change.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT_DIR, DATA_DIR, VERSION, ensureDirs, saveConfig } from './config.mjs';
import { OS, IS_WIN, IS_MAC, which } from './platform.mjs';

const HOME = os.homedir();
const NODE = process.execPath;
const MCP = path.join(ROOT_DIR, 'src', 'mcp.mjs');
const fwd = (p) => p.replace(/\\/g, '/');
const say = (s) => console.log('  ' + s);
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
function backup(f) { if (fs.existsSync(f)) { const b = `${f}.bak-wingman-${stamp()}`; fs.copyFileSync(f, b); return b; } return null; }
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } }
function writeJson(f, o) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); }
const appData = () => (IS_WIN ? process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming') : IS_MAC ? path.join(HOME, 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'));

// ---------- Claude Code ----------
function claudeExe() {
  return which('claude') || [path.join(HOME, '.local', 'bin', IS_WIN ? 'claude.exe' : 'claude'), path.join(HOME, '.claude', 'local', 'claude')].find((p) => fs.existsSync(p)) || null;
}
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop'];
function claudeCode(off) {
  const exe = claudeExe();
  if (!exe) { say('Claude Code CLI not found: skipped (install it, then run `wingman install` again)'); return; }
  const run = (args) => execFileSync(exe, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  try { run(['mcp', 'remove', '--scope', 'user', 'wingman']); } catch { /* not there */ }
  if (!off) { run(['mcp', 'add', '--scope', 'user', 'wingman', '--', NODE, MCP]); say('MCP server "wingman" registered (user scope)'); } else say('MCP server removed');

  const SETTINGS = path.join(HOME, '.claude', 'settings.json');
  const bak = backup(SETTINGS);
  const s = readJson(SETTINGS);
  s.hooks ||= {};
  const isOurs = (h) => typeof h?.command === 'string' && /wingman[\\/]+src[\\/]+(hook|gate)\.mjs/.test(h.command);
  for (const ev of Object.keys(s.hooks)) {
    s.hooks[ev] = s.hooks[ev].map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length);
    if (!s.hooks[ev].length) delete s.hooks[ev];
  }
  if (!off) {
    const hook = `"${fwd(NODE)}" "${fwd(path.join(ROOT_DIR, 'src', 'hook.mjs'))}"`;
    const gate = `"${fwd(NODE)}" "${fwd(path.join(ROOT_DIR, 'src', 'gate.mjs'))}"`;
    for (const ev of HOOK_EVENTS) (s.hooks[ev] ||= []).push({ hooks: [{ type: 'command', command: hook, timeout: 5, async: true }] });
    s.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', command: gate, timeout: 5 }] });
  }
  if (!Object.keys(s.hooks).length) delete s.hooks;
  // the crew pane mod (Claude desktop app); it reads the data folder from data-dir.ts
  const MOD = path.join(ROOT_DIR, 'mod');
  fs.writeFileSync(path.join(MOD, 'hooks', 'data-dir.ts'), `// written by wingman install: where this machine keeps Wingman's data\nexport const DATA = ${JSON.stringify(fwd(DATA_DIR))}\n`);
  s.env ||= {};
  const dirs = (s.env.CLAUDE_CODE_PLUGIN_DIRS || '').split(path.delimiter).filter((d) => d && !/wingman[\\/]+mod$/i.test(d));
  if (!off) dirs.push(MOD);
  if (dirs.length) s.env.CLAUDE_CODE_PLUGIN_DIRS = dirs.join(path.delimiter); else delete s.env.CLAUDE_CODE_PLUGIN_DIRS;
  if (!Object.keys(s.env).length) delete s.env;
  writeJson(SETTINGS, s);
  say(off ? 'hooks and pane removed from ~/.claude/settings.json' : `timeline hooks (async, yours kept) + crew pane added to ~/.claude/settings.json${bak ? ' (backup: ' + path.basename(bak) + ')' : ''}`);

  const SKILL = path.join(HOME, '.claude', 'skills', 'wingman');
  if (!off) { fs.mkdirSync(SKILL, { recursive: true }); fs.copyFileSync(path.join(ROOT_DIR, 'skill', 'SKILL.md'), path.join(SKILL, 'SKILL.md')); say('skill installed: ~/.claude/skills/wingman'); }
  else { fs.rmSync(SKILL, { recursive: true, force: true }); say('skill removed'); }
}

// ---------- other MCP clients ----------
const entry = () => ({ command: NODE, args: [MCP] });
function jsonClient(name, file, key = 'mcpServers') {
  return (off) => {
    if (!off && !fs.existsSync(path.dirname(file))) { say(`${name}: not found (${fwd(path.dirname(file))}), skipped`); return; }
    if (off && !fs.existsSync(file)) return;
    backup(file);
    const c = readJson(file);
    c[key] ||= {};
    if (off) delete c[key].wingman; else c[key].wingman = entry();
    writeJson(file, c);
    say(`${name}: ${off ? 'removed' : 'added'} (${fwd(file)})`);
  };
}
function codexClient(off) {
  const dir = process.env.CODEX_HOME || path.join(HOME, '.codex');
  const file = path.join(dir, 'config.toml');
  if (!off && !fs.existsSync(dir)) { say('Codex: ~/.codex not found, skipped'); return; }
  let t = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  backup(file);
  t = t.replace(/\n?\[mcp_servers\.wingman\][^[]*/g, '\n').replace(/\n{3,}/g, '\n\n');
  if (!off) t = t.trimEnd() + `\n\n[mcp_servers.wingman]\ncommand = ${JSON.stringify(NODE)}\nargs = [${JSON.stringify(MCP)}]\n`;
  fs.writeFileSync(file, t);
  say(`Codex CLI: ${off ? 'removed' : 'added'} (${fwd(file)})`);
}
const CLIENTS = {
  claude: claudeCode,
  'claude-desktop': jsonClient('Claude Desktop', path.join(appData(), 'Claude', 'claude_desktop_config.json')),
  cursor: jsonClient('Cursor', path.join(HOME, '.cursor', 'mcp.json')),
  windsurf: jsonClient('Windsurf', path.join(HOME, '.codeium', 'windsurf', 'mcp_config.json')),
  gemini: jsonClient('Gemini CLI', path.join(HOME, '.gemini', 'settings.json')),
  codex: codexClient,
};

// ---------- the Wingman app (desktop entry) ----------
const ICON_DIR = path.join(ROOT_DIR, 'dashboard', 'icons');
function appShortcut(off) {
  const launch = [NODE, path.join(ROOT_DIR, 'bin', 'wingman.mjs'), 'app'];
  if (IS_WIN) {
    const links = [path.join(appData(), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Wingman.lnk'), path.join(HOME, 'Desktop', 'Wingman.lnk')];
    if (off) { for (const l of links) fs.rmSync(l, { force: true }); say('app shortcuts removed'); return; }
    const exe = path.join(ROOT_DIR, 'app', 'Wingman.exe');
    const useExe = fs.existsSync(exe);
    const q = (x) => x.replace(/'/g, "''");
    const ico = useExe ? `${exe},0` : path.join(ICON_DIR, 'wingman.ico');
    const ps = links.map((l) => `$s=$w.CreateShortcut('${q(l)}');$s.TargetPath='${q(useExe ? exe : launch[0])}';${useExe ? '' : `$s.Arguments='"${q(launch[1])}" app';`}$s.WorkingDirectory='${q(ROOT_DIR)}';$s.IconLocation='${q(ico)}';$s.Description='Wingman: worker AIs under your lead AI';$s.Save()`).join(';');
    try { execFileSync('powershell.exe', ['-NoProfile', '-Command', '$w=New-Object -ComObject WScript.Shell;' + ps], { stdio: 'ignore', windowsHide: true }); say(`app shortcuts: Start menu + Desktop (${useExe ? 'Wingman.exe' : 'node launcher'})`); }
    catch (e) { say('could not make shortcuts: ' + e.message); }
    return;
  }
  if (IS_MAC) {
    const app = path.join(HOME, 'Applications', 'Wingman.app');
    fs.rmSync(app, { recursive: true, force: true });
    if (off) { say('~/Applications/Wingman.app removed'); return; }
    const mac = path.join(app, 'Contents', 'MacOS'); const res = path.join(app, 'Contents', 'Resources');
    fs.mkdirSync(mac, { recursive: true }); fs.mkdirSync(res, { recursive: true });
    fs.writeFileSync(path.join(mac, 'Wingman'), `#!/bin/sh\nexec ${launch.map((x) => JSON.stringify(x)).join(' ')}\n`, { mode: 0o755 });
    if (fs.existsSync(path.join(ICON_DIR, 'wingman.icns'))) fs.copyFileSync(path.join(ICON_DIR, 'wingman.icns'), path.join(res, 'wingman.icns'));
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Wingman</string><key>CFBundleDisplayName</key><string>Wingman</string>
<key>CFBundleIdentifier</key><string>dev.maxspecter.wingman</string><key>CFBundleVersion</key><string>${VERSION}</string>
<key>CFBundleShortVersionString</key><string>${VERSION}</string><key>CFBundleExecutable</key><string>Wingman</string>
<key>CFBundleIconFile</key><string>wingman</string><key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><false/><key>NSHighResolutionCapable</key><true/>
</dict></plist>
`);
    say('app: ~/Applications/Wingman.app (opens the dashboard as its own window)');
    return;
  }
  const desk = path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share'), 'applications', 'wingman.desktop');
  if (off) { fs.rmSync(desk, { force: true }); say('desktop entry removed'); return; }
  fs.mkdirSync(path.dirname(desk), { recursive: true });
  fs.writeFileSync(desk, `[Desktop Entry]
Type=Application
Name=Wingman
GenericName=AI worker crew
Comment=Worker AIs under your lead AI: jobs, squads, providers, git
Exec=${launch.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ')}
Icon=${path.join(ICON_DIR, 'icon-256.png')}
Terminal=false
Categories=Development;Utility;
Keywords=ai;agents;codex;deepseek;openai;mcp;
StartupWMClass=wingman
`, { mode: 0o755 });
  say(`app: ${desk.replace(HOME, '~')} (find "Wingman" in your app launcher)`);
}

export function install(argv) {
  const off = argv.includes('--off') || argv.includes('--uninstall');
  const ci = argv.indexOf('--client');
  const pick = ci >= 0 ? argv[ci + 1] : 'claude';
  const list = pick === 'all' ? Object.keys(CLIENTS) : String(pick).split(',');
  for (const c of list) if (!CLIENTS[c]) { console.error(`unknown client "${c}". Use: ${Object.keys(CLIENTS).join(', ')}, all`); process.exit(2); }
  ensureDirs();
  console.log(`Wingman ${VERSION} ${off ? 'uninstall' : 'install'} on ${OS} (data: ${DATA_DIR})`);
  if (off) {
    try { const pid = Number(fs.readFileSync(path.join(DATA_DIR, 'broker.pid'), 'utf8')); process.kill(pid); fs.unlinkSync(path.join(DATA_DIR, 'broker.pid')); say('broker stopped'); } catch { /* not running */ }
  }
  if (!off) { try { saveConfig({ nodePath: process.execPath }); say(`node: ${process.execPath} (the desktop app starts the broker with it)`); } catch (e) { say(`node path not saved (${e.message})`); } }
  for (const c of list) { try { CLIENTS[c](off); } catch (e) { say(`${c}: failed (${e.message})`); } }
  if (!argv.includes('--no-app')) appShortcut(off);
  console.log(off
    ? `\nWingman is removed from ${list.join(', ')}. Your data in ${DATA_DIR} was left in place.`
    : `\nDone. Wingman is OFF by default in every chat: say "use wingman" in a chat to switch it on there.\nOpen the app: wingman app   ·   health check: wingman doctor   ·   add a model: wingman providers add deepseek`);
}
