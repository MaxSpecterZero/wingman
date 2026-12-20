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
        candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"));
        candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe"));
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries))
            candidates.Add(Path.Combine(dir.Trim().Trim('"'), "node.exe"));
        p.Node = candidates.FirstOrDefault(File.Exists) ?? "";
        return p;
    }
}

sealed class MainForm : Form
{
    readonly Paths paths = Paths.Find();
    readonly WebView2 web = new() { Dock = DockStyle.Fill, Visible = false };
    readonly Panel splash = new() { Dock = DockStyle.Fill, BackColor = Bg };
    readonly PictureBox logo = new() { SizeMode = PictureBoxSizeMode.Zoom, Size = new Size(72, 72) };
    readonly Label status = new() { AutoSize = false, TextAlign = ContentAlignment.TopCenter, ForeColor = Color.FromArgb(150, 160, 178), Height = 44 };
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
        action.Location = new Point(cx - action.Width / 2, cy + 44);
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
        if (!await BrokerUp())
        {
            var err = StartBroker();
            if (err != null) { ShowSplash(err, "Try again", async () => await StartUp()); return; }
            for (int i = 0; i < 40 && !await BrokerUp(); i++) await Task.Delay(250);
            if (!await BrokerUp()) { ShowSplash($"The Wingman broker did not answer on port {paths.Port}.", "Try again", async () => await StartUp()); return; }
        }
        await OpenDashboard();
        watch.Start();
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
