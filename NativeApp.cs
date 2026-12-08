using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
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

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        private void EnableDarkTitleBar()
        {
            try
            {
                int useDark = 1;
                if (DwmSetWindowAttribute(Handle, 20, ref useDark, sizeof(int)) != 0)
                {
                    DwmSetWindowAttribute(Handle, 19, ref useDark, sizeof(int));
                }
            }
            catch { }
        }

        public MainForm()
        {
            appDir = AppDomain.CurrentDomain.BaseDirectory;

            Text = "Terminator Panel";
            Size = new Size(1380, 880);
            MinimumSize = new Size(960, 620);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(18, 19, 22);
            EnableDarkTitleBar();

            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            webView = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(18, 19, 22)
            };
            Controls.Add(webView);

            Load += OnFormLoad;
            FormClosed += OnFormClosed;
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
                webView.CoreWebView2.NewWindowRequested += (s, args) =>
                {
                    args.Handled = true;
                    try { Process.Start(args.Uri); } catch { }
                };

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
            psi.EnvironmentVariables["PORT"] = "0";
            psi.EnvironmentVariables["TERMINATOR_DATA_DIR"] = dataDir;
            psi.EnvironmentVariables["TERMINATOR_APP_DIR"] = appDir;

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
