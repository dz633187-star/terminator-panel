using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TerminatorApp
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }

    public class MainForm : Form
    {
        private WebView2 webView;
        private Process nodeProc;
        private string appDir;
        private string authToken;
        private string currentTheme = "dark";
        private string currentBackdrop = "none";
        private int currentOpacity = 100;

        private const int WM_NCCALCSIZE = 0x0083;
        private const int WM_NCHITTEST = 0x0084;
        private const int WM_NCLBUTTONDOWN = 0x00A1;
        private const int HTCAPTION = 2;
        private const int HTLEFT = 10;
        private const int HTRIGHT = 11;
        private const int HTTOP = 12;
        private const int HTTOPLEFT = 13;
        private const int HTTOPRIGHT = 14;
        private const int HTBOTTOM = 15;
        private const int HTBOTTOMLEFT = 16;
        private const int HTBOTTOMRIGHT = 17;
        private const int SM_CXFRAME = 32;
        private const int SM_CYFRAME = 33;
        private const int SM_CXPADDEDBORDER = 92;
        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        private const int DWMWCP_ROUND = 2;
        private const int DWMWA_SYSTEMBACKDROP_TYPE = 38;
        private const int DWMSBT_NONE = 1;
        private const int DWMSBT_MAINWINDOW = 2;
        private const int DWMSBT_TRANSIENTWINDOW = 3;
        private const int DWMSBT_TABBEDWINDOW = 4;
        private const int WS_SYSMENU = 0x00080000;
        private const int WS_THICKFRAME = 0x00040000;
        private const int WS_MINIMIZEBOX = 0x00020000;
        private const int WS_MAXIMIZEBOX = 0x00010000;

        [StructLayout(LayoutKind.Sequential)]
        private struct RECT
        {
            public int left;
            public int top;
            public int right;
            public int bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct NCCALCSIZE_PARAMS
        {
            public RECT rgrc0;
            public RECT rgrc1;
            public RECT rgrc2;
            public IntPtr lppos;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MARGINS
        {
            public int left;
            public int right;
            public int top;
            public int bottom;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("dwmapi.dll")]
        private static extern int DwmExtendFrameIntoClientArea(IntPtr hWnd, ref MARGINS pMarInset);

        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        private static extern int GetSystemMetrics(int nIndex);

        private void EnableDwmStyling()
        {
            ApplyWindowAppearance(currentTheme, currentBackdrop, currentOpacity);
        }

        private void ApplyWindowAppearance(string theme, string backdrop, int opacityPercent)
        {
            currentTheme = string.IsNullOrEmpty(theme) ? "dark" : theme;
            currentBackdrop = string.IsNullOrEmpty(backdrop) ? "none" : backdrop;
            if (opacityPercent < 60) opacityPercent = 60;
            if (opacityPercent > 100) opacityPercent = 100;
            currentOpacity = opacityPercent;

            bool isGlass = currentBackdrop == "acrylic" || currentBackdrop == "mica" || currentBackdrop == "mica-alt";

            try
            {
                int useDark = currentTheme == "light" ? 0 : 1;
                if (DwmSetWindowAttribute(Handle, 20, ref useDark, sizeof(int)) != 0)
                {
                    DwmSetWindowAttribute(Handle, 19, ref useDark, sizeof(int));
                }
                int cornerPref = DWMWCP_ROUND;
                DwmSetWindowAttribute(Handle, DWMWA_WINDOW_CORNER_PREFERENCE, ref cornerPref, sizeof(int));

                if (isGlass)
                {
                    MARGINS m = new MARGINS { left = -1, right = -1, top = -1, bottom = -1 };
                    DwmExtendFrameIntoClientArea(Handle, ref m);

                    int sbType = DWMSBT_MAINWINDOW;
                    if (currentBackdrop == "acrylic") sbType = DWMSBT_TRANSIENTWINDOW;
                    else if (currentBackdrop == "mica-alt") sbType = DWMSBT_TABBEDWINDOW;
                    DwmSetWindowAttribute(Handle, DWMWA_SYSTEMBACKDROP_TYPE, ref sbType, sizeof(int));
                }
                else
                {
                    int sbNone = DWMSBT_NONE;
                    DwmSetWindowAttribute(Handle, DWMWA_SYSTEMBACKDROP_TYPE, ref sbNone, sizeof(int));
                    MARGINS m = new MARGINS { left = 0, right = 0, top = 1, bottom = 0 };
                    DwmExtendFrameIntoClientArea(Handle, ref m);
                }
            }
            catch { }

            if (isGlass)
            {
                BackColor = Color.Black;
                if (webView != null) webView.DefaultBackgroundColor = Color.Transparent;
                Opacity = 1.0;
            }
            else
            {
                Color solidColor = Color.FromArgb(18, 19, 22);
                if (currentTheme == "oled") solidColor = Color.Black;
                else if (currentTheme == "light") solidColor = Color.FromArgb(243, 244, 246);

                BackColor = solidColor;
                if (webView != null) webView.DefaultBackgroundColor = solidColor;
                Opacity = currentOpacity / 100.0;
            }
            Invalidate(true);
        }

        public MainForm()
        {
            appDir = AppDomain.CurrentDomain.BaseDirectory;

            Text = "Terminator Panel";
            FormBorderStyle = FormBorderStyle.Sizable;
            Size = new Size(1380, 880);
            MinimumSize = new Size(960, 620);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(18, 19, 22);
            Padding = new Padding(4);
            EnableDwmStyling();

            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(18, 19, 22)
            };
            Controls.Add(webView);

            Load += OnFormLoad;
            Resize += OnFormResize;
            FormClosed += OnFormClosed;
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.Style = (cp.Style | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX) & ~WS_SYSMENU;
                return cp;
            }
        }

        private void OnFormResize(object sender, EventArgs e)
        {
            bool isMax = WindowState == FormWindowState.Maximized;
            Padding = isMax ? Padding.Empty : new Padding(4);
            if (webView != null && webView.CoreWebView2 != null)
            {
                try
                {
                    webView.CoreWebView2.PostWebMessageAsString(isMax ? "window:maximized" : "window:normal");
                }
                catch { }
            }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero)
            {
                if (WindowState == FormWindowState.Maximized)
                {
                    NCCALCSIZE_PARAMS ncParams = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
                    int padX = GetSystemMetrics(SM_CXFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
                    int padY = GetSystemMetrics(SM_CYFRAME) + GetSystemMetrics(SM_CXPADDEDBORDER);
                    ncParams.rgrc0.left += padX;
                    ncParams.rgrc0.top += padY;
                    ncParams.rgrc0.right -= padX;
                    ncParams.rgrc0.bottom -= padY;
                    Marshal.StructureToPtr(ncParams, m.LParam, false);
                }
                m.Result = IntPtr.Zero;
                return;
            }

            if (m.Msg == WM_NCHITTEST)
            {
                base.WndProc(ref m);
                if (WindowState == FormWindowState.Normal && (int)m.Result == 1)
                {
                    int raw = m.LParam.ToInt32();
                    int screenX = (short)(raw & 0xFFFF);
                    int screenY = (short)((raw >> 16) & 0xFFFF);
                    Point pt = PointToClient(new Point(screenX, screenY));
                    const int grip = 6;
                    bool left = pt.X <= grip;
                    bool right = pt.X >= ClientSize.Width - grip;
                    bool top = pt.Y <= grip;
                    bool bottom = pt.Y >= ClientSize.Height - grip;

                    if (top && left) m.Result = (IntPtr)HTTOPLEFT;
                    else if (top && right) m.Result = (IntPtr)HTTOPRIGHT;
                    else if (bottom && left) m.Result = (IntPtr)HTBOTTOMLEFT;
                    else if (bottom && right) m.Result = (IntPtr)HTBOTTOMRIGHT;
                    else if (left) m.Result = (IntPtr)HTLEFT;
                    else if (right) m.Result = (IntPtr)HTRIGHT;
                    else if (top) m.Result = (IntPtr)HTTOP;
                    else if (bottom) m.Result = (IntPtr)HTBOTTOM;
                }
                return;
            }

            base.WndProc(ref m);
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string msg = null;
            try { msg = e.TryGetWebMessageAsString(); } catch { return; }
            if (string.IsNullOrEmpty(msg)) return;

            if (msg == "win:drag")
            {
                ReleaseCapture();
                SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTCAPTION, IntPtr.Zero);
            }
            else if (msg == "win:minimize")
            {
                WindowState = FormWindowState.Minimized;
            }
            else if (msg == "win:maximize")
            {
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
            }
            else if (msg == "win:close")
            {
                Close();
            }
            else if (msg == "win:getstate")
            {
                bool isMax = WindowState == FormWindowState.Maximized;
                try { webView.CoreWebView2.PostWebMessageAsString(isMax ? "window:maximized" : "window:normal"); } catch { }
            }
            else if (msg.StartsWith("win:appearance:"))
            {
                string payload = msg.Substring("win:appearance:".Length);
                string[] parts = payload.Split('|');
                string t = parts.Length > 0 ? parts[0] : currentTheme;
                string b = parts.Length > 1 ? parts[1] : currentBackdrop;
                int op = currentOpacity;
                if (parts.Length > 2) int.TryParse(parts[2], out op);
                ApplyWindowAppearance(t, b, op);
            }
            else if (msg == "theme:oled")
            {
                ApplyWindowAppearance("oled", currentBackdrop, currentOpacity);
            }
            else if (msg == "theme:light")
            {
                ApplyWindowAppearance("light", currentBackdrop, currentOpacity);
            }
            else if (msg == "theme:dark")
            {
                ApplyWindowAppearance("dark", currentBackdrop, currentOpacity);
            }
        }

        private async void OnFormLoad(object sender, EventArgs e)
        {
            try
            {
                string serverUrl = await Task.Run(() => StartBackend());
                string userDataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "TerminatorPanel",
                    "webview2"
                );
                Directory.CreateDirectory(userDataDir);

                var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
                await webView.EnsureCoreWebView2Async(env);

                webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
                webView.CoreWebView2.NewWindowRequested += (s, args) =>
                {
                    args.Handled = true;
                    try { Process.Start(args.Uri); } catch { }
                };

                await webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                    "window.__PANEL_TOKEN__ = '" + authToken + "';"
                );

                webView.Source = new Uri(serverUrl);
            }
            catch (Exception ex)
            {
                MessageBox.Show("Не удалось запустить панель: " + ex.Message, "Terminator Panel", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        }

        private string StartBackend()
        {
            string nodeExe = Path.Combine(appDir, "node.exe");
            if (!File.Exists(nodeExe)) nodeExe = "node.exe";

            string dataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "terminator-dashboard",
                "data"
            );
            Directory.CreateDirectory(dataDir);

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "\"" + Path.Combine(appDir, "server.js") + "\"",
                WorkingDirectory = appDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            byte[] tokenBytes = new byte[32];
            using (var rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(tokenBytes);
            }
            authToken = BitConverter.ToString(tokenBytes).Replace("-", "").ToLowerInvariant();

            psi.EnvironmentVariables["PORT"] = "0";
            psi.EnvironmentVariables["TERMINATOR_DATA_DIR"] = dataDir;
            psi.EnvironmentVariables["TERMINATOR_APP_DIR"] = appDir;
            psi.EnvironmentVariables["TERMINATOR_AUTH_TOKEN"] = authToken;

            nodeProc = Process.Start(psi);
            string url = null;
            for (int i = 0; i < 40; i++)
            {
                string line = nodeProc.StandardOutput.ReadLine();
                if (line == null) break;
                var m = Regex.Match(line, @"http://127\.0\.0\.1:\d+");
                if (m.Success)
                {
                    url = m.Value;
                    break;
                }
            }
            return url ?? "http://127.0.0.1:3080";
        }

        private void OnFormClosed(object sender, FormClosedEventArgs e)
        {
            try
            {
                if (nodeProc != null && !nodeProc.HasExited)
                {
                    nodeProc.Kill();
                }
            }
            catch { }
        }
    }
}
