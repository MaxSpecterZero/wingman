# Wingman desktop app

Wingman ships one dashboard (`dashboard/index.html`, served by the broker on `http://127.0.0.1:4777/`) and three ways to open it as an app:

| OS | What you get | How |
|---|---|---|
| Windows | `Wingman.exe`, a native window (WinForms + WebView2) with the Wingman icon, dark title bar, single instance, remembered size | download the Windows release zip, or build from `source/` |
| macOS | `~/Applications/Wingman.app` (created by `wingman install`) that opens the dashboard in a chromeless Chrome/Edge/Brave window, or your browser | `wingman install` / `wingman app` |
| Linux | `~/.local/share/applications/wingman.desktop` launcher (app menu entry with icon), same chromeless window | `wingman install` / `wingman app` |

The dashboard is also an installable PWA: open it in Chrome or Edge and choose "Install Wingman".

If the broker isn't running, the app starts it. Closing the window only closes the app: running jobs keep going and the broker stops itself when idle.

## Windows app details
- **Needs:** Windows 10/11, the .NET 10 Desktop Runtime and WebView2 (built into Windows 11), and Node.js 20+.
- **Node:** `WINGMAN_NODE`, else `nodePath` in the Wingman config, else Program Files / LocalAppData / `PATH`.
- **Code folder:** the first parent of the exe that holds `src\broker.mjs`; `WINGMAN_HOME` overrides it.
- **Data:** `~\.wingman` (`WINGMAN_DATA` overrides it). The window position is kept in `app-window.json` there and the WebView cache in `app-webview\`.

## Rebuild (Windows)
```
cd app/source
dotnet publish -c Release -o ../out
```
The build is deterministic and has no debug symbols or local paths. `source/wingman.ico` (16–256 px) is generated from `dashboard/icon.svg` by `scripts/make-icons.mjs`.
