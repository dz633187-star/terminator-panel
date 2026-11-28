using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Win32;

namespace TerminatorUninstall
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new UninstallForm());
        }
    }

    public class UninstallForm : Form
    {
        private CheckBox chkRemoveData;
        private Button btnUninstall;
        private string installDir;

        private static string ResolveInstallDir()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\TerminatorPanel"))
                {
                    if (key != null)
                    {
                        string regPath = key.GetValue("InstallLocation") as string;
                        if (!string.IsNullOrWhiteSpace(regPath))
                        {
                            return Path.GetFullPath(regPath).TrimEnd('\\');
                        }
                    }
                }
            }
            catch { }

            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "TerminatorPanel"
            );
        }

        private static bool IsSafeAppFolder(string dir)
        {
            if (string.IsNullOrWhiteSpace(dir)) return false;
            string norm = Path.GetFullPath(dir).TrimEnd('\\').ToLowerInvariant();
            string[] forbidden = new[]
            {
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads"),
                Path.GetPathRoot(norm) ?? ""
            };
            foreach (string f in forbidden)
            {
                if (!string.IsNullOrEmpty(f) && norm == Path.GetFullPath(f).TrimEnd('\\').ToLowerInvariant())
                    return false;
            }
            return File.Exists(Path.Combine(dir, "Terminator Panel.exe")) && File.Exists(Path.Combine(dir, "server.js"));
        }

        public UninstallForm()
        {
            installDir = ResolveInstallDir();

            Color bg = Color.FromArgb(18, 19, 22);
            Color panel = Color.FromArgb(25, 27, 32);
            Color fg = Color.FromArgb(236, 238, 242);
            Color muted = Color.FromArgb(139, 146, 160);
            Color danger = Color.FromArgb(239, 68, 68);

            Text = "Удаление Terminator Panel";
            Size = new Size(460, 250);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            BackColor = bg;
            ForeColor = fg;
            Font = new Font("Segoe UI", 9.5f);

            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Controls.Add(new Label
            {
                Text = "Удалить Terminator Panel?",
                Font = new Font("Segoe UI", 12.5f, FontStyle.Bold),
                Location = new Point(22, 20),
                AutoSize = true
            });

            Controls.Add(new Label
            {
                Text = "Будут удалены файлы приложения из:\n" + installDir + "\nи ярлыки на рабочем столе / в меню Пуск.",
                ForeColor = muted,
                Location = new Point(22, 52),
                Size = new Size(405, 54)
            });

            chkRemoveData = new CheckBox
            {
                Text = "Также удалить сохранённые пароли и локальные данные",
                Checked = false,
                Location = new Point(22, 118),
                AutoSize = true
            };
            Controls.Add(chkRemoveData);

            var btnCancel = new Button
            {
                Text = "Отмена",
                Location = new Point(225, 162),
                Size = new Size(95, 32),
                FlatStyle = FlatStyle.Flat,
                BackColor = panel
            };
            btnCancel.Click += (s, e) => Close();
            Controls.Add(btnCancel);

            btnUninstall = new Button
            {
                Text = "Удалить",
                Location = new Point(330, 162),
                Size = new Size(95, 32),
                FlatStyle = FlatStyle.Flat,
                BackColor = danger,
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold)
            };
            btnUninstall.Click += OnUninstallClick;
            Controls.Add(btnUninstall);
        }

        private void OnUninstallClick(object sender, EventArgs e)
        {
            btnUninstall.Enabled = false;
            try
            {
                foreach (var p in Process.GetProcessesByName("Terminator Panel"))
                {
                    try { p.Kill(); p.WaitForExit(2000); } catch { }
                }

                string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Terminator Panel.lnk");
                if (File.Exists(desktopLnk)) File.Delete(desktopLnk);

                string startLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Windows\Start Menu\Programs\Terminator Panel.lnk");
                if (File.Exists(startLnk)) File.Delete(startLnk);

                string taskbarLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Terminator Panel.lnk");
                if (File.Exists(taskbarLnk)) File.Delete(taskbarLnk);

                try
                {
                    Registry.CurrentUser.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\TerminatorPanel", false);
                }
                catch { }

                if (chkRemoveData.Checked)
                {
                    string dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "terminator-dashboard");
                    if (Directory.Exists(dataDir)) Directory.Delete(dataDir, true);
                }

                if (Directory.Exists(installDir) && IsSafeAppFolder(installDir))
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = "cmd.exe",
                        Arguments = "/c timeout /t 2 /nobreak >nul & rmdir /s /q \"" + installDir + "\"",
                        WindowStyle = ProcessWindowStyle.Hidden,
                        CreateNoWindow = true,
                        UseShellExecute = false
                    };
                    Process.Start(psi);
                }

                MessageBox.Show("Terminator Panel удалён с вашего компьютера.", "Удаление завершено", MessageBoxButtons.OK, MessageBoxIcon.Information);
                Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show("Ошибка при удалении: " + ex.Message, "Ошибка", MessageBoxButtons.OK, MessageBoxIcon.Error);
                btnUninstall.Enabled = true;
            }
        }
    }
}
