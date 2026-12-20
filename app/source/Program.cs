// Wingman desktop app: a native Windows window around the Wingman dashboard.
// It finds (or starts) the local Wingman broker, then shows http://127.0.0.1:<port>/ in WebView2.
// Closing the window quits the app; the broker then stops itself after its idle time.
using System.Diagnostics;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace WingmanApp;

static class Program
{
    [STAThread]
    static void Main()
    {
        using var mutex = new Mutex(true, @"Local\Wingman.App.Single", out bool first);
        using var showEvt = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\Wingman.App.Show");
        if (!first) { showEvt.Set(); return; } // already open: bring that window forward
        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm(showEvt));
    }
}

sealed class Paths
{
    public string Home = "", Data = "", Node = "";
    public int Port = 4777;
    public string Url => $"http://127.0.0.1:{Port}/";

    public static Paths Find()
    {
        var p = new Paths();
        p.Data = Environment.GetEnvironmentVariable("WINGMAN_DATA") is { Length: > 0 } d ? d : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".wingman");
        // Wingman's code folder: WINGMAN_HOME, else the first parent of the exe that holds src\broker.mjs
        var home = Environment.GetEnvironmentVariable("WINGMAN_HOME");
        if (string.IsNullOrEmpty(home))
        {
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            while (dir != null && !File.Exists(Path.Combine(dir.FullName, "src", "broker.mjs"))) dir = dir.Parent;
            home = dir?.FullName ?? "";
        }
        p.Home = home;
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(p.Data, "config.json")));
            if (doc.RootElement.TryGetProperty("port", out var port) && port.TryGetInt32(out var n)) p.Port = n;
        }
        catch { /* no config yet: default port */ }
        var candidates = new List<string>();
        if (Environment.GetEnvironmentVariable("WINGMAN_NODE") is { Length: > 0 } envNode) candidates.Add(envNode);
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(p.Data, "config.json")));
            if (doc.RootElement.TryGetProperty("nodePath", out var np) && np.ValueKind == JsonValueKind.String) candidates.Add(np.GetString()!);
        }
        catch { /* no nodePath set */ }
        // PATH as this process got it, then as saved for the user and the machine (a shortcut can start the app with an old PATH)
        foreach (var path in new[] { Environment.GetEnvironmentVariable("PATH"), Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.User), Environment.GetEnvironmentVariable("PATH", EnvironmentVariableTarget.Machine) })
            foreach (var dir in (Environment.ExpandEnvironmentVariables(path ?? "")).Split(';', StringSplitOptions.RemoveEmptyEntries))
                candidates.Add(Path.Combine(dir.Trim().Trim('"'), "node.exe"));
        candidates.AddRange(CommonNodeLocations());
        p.Node = candidates.FirstOrDefault(c => { try { return File.Exists(c); } catch { return false; } }) ?? "";
        return p;
    }

    // Where Node installers and version managers put node.exe on Windows
    static IEnumerable<string> CommonNodeLocations()
    {
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
               local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
               home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), progData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        yield return Path.Combine(pf, "nodejs", "node.exe");
        yield return Path.Combine(pf86, "nodejs", "node.exe");
        yield return Path.Combine(local, "Programs", "nodejs", "node.exe");
        if (Environment.GetEnvironmentVariable("NVM_SYMLINK") is { Length: > 0 } nvmLink) yield return Path.Combine(nvmLink, "node.exe");
        yield return Path.Combine(local, "Volta", "bin", "node.exe");
        yield return Path.Combine(pf, "Volta", "node.exe");
        yield return Path.Combine(home, "scoop", "apps", "nodejs", "current", "node.exe");
        yield return Path.Combine(home, "scoop", "apps", "nodejs-lts", "current", "node.exe");
        yield return Path.Combine(progData, "chocolatey", "bin", "node.exe");
        // version folders, newest first: nvm-windows, fnm
        foreach (var root in new[] { Environment.GetEnvironmentVariable("NVM_HOME") ?? Path.Combine(roaming, "nvm"), Path.Combine(roaming, "fnm", "node-versions"), Path.Combine(local, "fnm_multishells") })
        {
            string[] dirs;
            try { dirs = Directory.Exists(root) ? Directory.GetDirectories(root) : []; } catch { continue; }
            foreach (var d in dirs.OrderByDescending(x => VersionOf(Path.GetFileName(x))))
            {
                yield return Path.Combine(d, "node.exe");
                yield return Path.Combine(d, "installation", "node.exe");
            }
        }
    }

    static Version VersionOf(string name) => Version.TryParse(name.TrimStart('v', 'V'), out var v) ? v : new Version(0, 0);

    // Remember a node.exe the user picked: it goes into config.json as nodePath, other settings stay
    public void SaveNodePath(string node)
    {
        var file = Path.Combine(Data, "config.json");
        System.Text.Json.Nodes.JsonObject cfg;
        try { cfg = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(file)) as System.Text.Json.Nodes.JsonObject ?? new(); } catch { cfg = new(); }
        cfg["nodePath"] = node;
        Directory.CreateDirectory(Data);
        File.WriteAllText(file, cfg.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
    }
}

sealed class MainForm : Form
{
    Paths paths = Paths.Find();
    readonly WebView2 web = new() { Dock = DockStyle.Fill, Visible = false };
    readonly Panel splash = new() { Dock = DockStyle.Fill, BackColor = Bg };
    readonly PictureBox logo = new() { SizeMode = PictureBoxSizeMode.Zoom, Size = new Size(72, 72) };
    readonly Label status = new() { AutoSize = false, TextAlign = ContentAlignment.TopCenter, ForeColor = Color.FromArgb(150, 160, 178), Height = 64 };
    readonly LinkLabel action = new() { AutoSize = true, Visible = false, LinkBehavior = LinkBehavior.HoverUnderline, LinkColor = Color.FromArgb(255, 180, 84), ActiveLinkColor = Color.White };
    readonly System.Windows.Forms.Timer watch = new() { Interval = 15000 };
    static readonly Color Bg = Color.FromArgb(7, 8, 12);
    static readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(3) };
    readonly string windowFile;
    bool webReady;

    public MainForm(EventWaitHandle showEvt)
    {
        Text = "Wingman";
        BackColor = Bg;
        MinimumSize = new Size(380, 520);
        StartPosition = FormStartPosition.Manual;
        using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("wingman.ico")) if (s != null) Icon = new Icon(s);
        logo.Image = Icon?.ToBitmap();
        try { using var big = new Icon(Icon!, 256, 256); logo.Image = big.ToBitmap(); } catch { }
        status.Font = new Font("Segoe UI Variable Text", 10.5f);
        action.Font = new Font("Segoe UI Variable Text", 10.5f, FontStyle.Bold);
        splash.Controls.AddRange([logo, status, action]);
        splash.Resize += (_, _) => LayoutSplash();
        Controls.Add(web);
        Controls.Add(splash);
        windowFile = Path.Combine(paths.Data, "app-window.json");
        LoadWindowPos();

        new Thread(() => { while (showEvt.WaitOne()) BeginInvoke(BringForward); }) { IsBackground = true }.Start();
        watch.Tick += async (_, _) => await CheckBroker();
        Shown += async (_, _) => { ApplyDarkTitleBar(); await StartUp(); };
        FormClosing += (_, _) => SaveWindowPos();
        KeyPreview = true;
    }

    void LayoutSplash()
    {
        int cx = splash.ClientSize.Width / 2, cy = splash.ClientSize.Height / 2;
        logo.Location = new Point(cx - logo.Width / 2, cy - 90);
        status.Width = Math.Min(560, splash.ClientSize.Width - 40);
        status.Location = new Point(cx - status.Width / 2, cy + 2);
        action.Location = new Point(cx - action.Width / 2, cy + 70);
    }

    void ShowSplash(string text, string? link = null, Action? onLink = null)
    {
        status.Text = text;
        action.Visible = link != null;
        if (link != null)
        {
            action.Text = link;
            action.LinkClicked -= OnLink;
            linkHandler = onLink;
            action.LinkClicked += OnLink;
        }
        splash.Visible = true; splash.BringToFront(); web.Visible = false;
        LayoutSplash();
    }
    Action? linkHandler;
    void OnLink(object? s, LinkLabelLinkClickedEventArgs e) => linkHandler?.Invoke();

    async Task StartUp()
    {
        ShowSplash("Starting Wingman…");
        paths = Paths.Find(); // look again: Node may have been installed or chosen since the last try
        if (!await BrokerUp())
        {
            if (paths.Node == "")
            {
                ShowSplash("Wingman needs Node.js 20 or newer, and it isn't installed in a usual place.\nInstall it from nodejs.org, or show Wingman where your node.exe is.", "Choose node.exe…", ChooseNode);
                return;
            }
            var err = StartBroker();
            if (err != null) { ShowSplash(err, "Try again", async () => await StartUp()); return; }
            for (int i = 0; i < 40 && !await BrokerUp(); i++) await Task.Delay(250);
            if (!await BrokerUp()) { ShowSplash($"The Wingman broker did not answer on port {paths.Port}.", "Try again", async () => await StartUp()); return; }
        }
        await OpenDashboard();
        watch.Start();
    }

    async void ChooseNode()
    {
        using var dlg = new OpenFileDialog { Title = "Choose node.exe", Filter = "node.exe|node.exe|Programs (*.exe)|*.exe", CheckFileExists = true };
        if (dlg.ShowDialog(this) != DialogResult.OK) return;
        try { paths.SaveNodePath(dlg.FileName); }
        catch (Exception ex) { ShowSplash("Could not save the Node path: " + ex.Message, "Choose node.exe…", ChooseNode); return; }
        await StartUp();
    }

    async Task<bool> BrokerUp()
    {
        try
        {
            using (var tcp = new TcpClient())
            {
                var c = tcp.ConnectAsync("127.0.0.1", paths.Port);
                if (await Task.WhenAny(c, Task.Delay(400)) != c || !tcp.Connected) return false;
            }
            var r = await http.GetAsync(paths.Url + "health");
            return r.IsSuccessStatusCode;
        }
        catch { return false; }
    }

    string? StartBroker()
    {
        var broker = Path.Combine(paths.Home, "src", "broker.mjs");
        if (!File.Exists(broker)) return "Wingman's code folder was not found next to this app.\nSet WINGMAN_HOME to the wingman folder.";
        if (paths.Node == "") return "Node.js 20+ was not found.\nInstall it from nodejs.org, or set WINGMAN_NODE to node.exe.";
        try
        {
            var psi = new ProcessStartInfo(paths.Node) { WorkingDirectory = paths.Home, UseShellExecute = false, CreateNoWindow = true };
            psi.ArgumentList.Add(broker);
            psi.Environment["WINGMAN_DATA"] = paths.Data;
            var nodeDir = Path.GetDirectoryName(paths.Node)!;
            psi.Environment["PATH"] = nodeDir + ";" + (Environment.GetEnvironmentVariable("PATH") ?? "");
            Process.Start(psi); // the broker runs on its own and stops itself when idle
            return null;
        }
        catch (Exception ex) { return "Could not start the broker: " + ex.Message; }
    }

    async Task OpenDashboard()
    {
        if (!webReady)
        {
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(paths.Data, "app-webview"));
            await web.EnsureCoreWebView2Async(env);
            web.DefaultBackgroundColor = Bg;
            var s = web.CoreWebView2.Settings;
            s.IsStatusBarEnabled = false;
            s.AreDevToolsEnabled = false;
            s.IsZoomControlEnabled = true;
            s.IsPasswordAutosaveEnabled = false;
            s.IsGeneralAutofillEnabled = false;
            web.CoreWebView2.NewWindowRequested += (_, e) => { e.Handled = true; OpenExternal(e.Uri); };
            web.CoreWebView2.NavigationStarting += (_, e) =>
            {
                if (!e.Uri.StartsWith(paths.Url, StringComparison.OrdinalIgnoreCase)) { e.Cancel = true; OpenExternal(e.Uri); }
            };
            web.CoreWebView2.NavigationCompleted += (_, e) =>
            {
                if (e.IsSuccess) { web.Visible = true; web.BringToFront(); splash.Visible = false; }
                else ShowSplash("The dashboard did not load.", "Try again", async () => await StartUp());
            };
            web.CoreWebView2.DocumentTitleChanged += (_, _) => Text = web.CoreWebView2.DocumentTitle is { Length: > 0 } t && t != "Wingman" ? "Wingman · " + t : "Wingman";
            webReady = true;
        }
        web.CoreWebView2.Navigate(paths.Url + "#deck");
    }

    async Task CheckBroker()
    {
        if (!web.Visible) return;
        if (await BrokerUp()) return;
        watch.Stop();
        ShowSplash("Wingman's broker has stopped.", "Start it again", async () => await StartUp());
    }

    static void OpenExternal(string uri)
    {
        if (!uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase) && !uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return;
        try { Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true }); } catch { }
    }

    void BringForward()
    {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Show(); Activate(); TopMost = true; TopMost = false;
    }

    // ---- window position ----
    record WinPos(int X, int Y, int W, int H, bool Max);
    void LoadWindowPos()
    {
        var area = Screen.PrimaryScreen!.WorkingArea;
        Size = new Size(Math.Min(1360, area.Width - 80), Math.Min(880, area.Height - 60));
        Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
        try
        {
            var b = JsonSerializer.Deserialize<WinPos>(File.ReadAllText(windowFile));
            if (b == null) return;
            var r = new Rectangle(b.X, b.Y, b.W, b.H);
            if (Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(r)) && b.W >= MinimumSize.Width && b.H >= MinimumSize.Height)
            { Bounds = r; if (b.Max) WindowState = FormWindowState.Maximized; }
        }
        catch { }
    }
    void SaveWindowPos()
    {
        try
        {
            var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            Directory.CreateDirectory(paths.Data);
            File.WriteAllText(windowFile, JsonSerializer.Serialize(new WinPos(r.X, r.Y, r.Width, r.Height, WindowState == FormWindowState.Maximized)));
        }
        catch { }
    }

    // ---- Windows 11 title bar in the app's colours ----
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
    void ApplyDarkTitleBar()
    {
        int on = 1, caption = 0x000C0807 /* #07080c as BGR */, text = 0x00F4EEEA /* #eaeef4 */, border = 0x00261E1A;
        DwmSetWindowAttribute(Handle, 20, ref on, 4);       // DWMWA_USE_IMMERSIVE_DARK_MODE
        DwmSetWindowAttribute(Handle, 35, ref caption, 4);  // DWMWA_CAPTION_COLOR
        DwmSetWindowAttribute(Handle, 36, ref text, 4);     // DWMWA_TEXT_COLOR
        DwmSetWindowAttribute(Handle, 34, ref border, 4);   // DWMWA_BORDER_COLOR
    }
}
