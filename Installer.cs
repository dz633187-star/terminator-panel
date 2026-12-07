using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace TerminatorSetup
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }
    }

    public class SetupForm : Form
    {
        private TextBox txtDir;
        private CheckBox chkDesktop;
        private CheckBox chkTaskbar;
        private CheckBox chkImport;
        private TextBox txtImport;
        private Button btnBrowseImport;
        private CheckBox chkLaunch;
        private Label lblStatus;
        private ProgressBar pbInstall;
        private Button btnInstall;

        public SetupForm()
        {
            Color bg = Color.FromArgb(18, 19, 22);
            Color panel = Color.FromArgb(25, 27, 32);
            Color fg = Color.FromArgb(236, 238, 242);
            Color muted = Color.FromArgb(139, 146, 160);
            Color amber = Color.FromArgb(245, 158, 11);

            Text = "Установка Terminator Panel";
            Size = new Size(520, 420);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            BackColor = bg;
            ForeColor = fg;
            Font = new Font("Segoe UI", 9.5f);

            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var title = new Label
            {
                Text = "Terminator Panel — Установщик",
                Font = new Font("Segoe UI", 13f, FontStyle.Bold),
                Location = new Point(20, 18),
                AutoSize = true
            };
            Controls.Add(title);

            var sub = new Label
            {
                Text = "Панель управления сервером (SSH, Docker, Сайты, SFTP, Пароли)",
                ForeColor = muted,
                Location = new Point(22, 46),
                AutoSize = true
            };
            Controls.Add(sub);

            Controls.Add(new Label { Text = "Папка установки:", Location = new Point(22, 82), AutoSize = true });

            txtDir = new TextBox
            {
                Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TerminatorPanel"),
                Location = new Point(22, 104),
                Size = new Size(375, 25),
                BackColor = panel,
                ForeColor = fg
            };
            Controls.Add(txtDir);

            var btnBrowseDir = new Button
            {
                Text = "Обзор...",
                Location = new Point(405, 103),
                Size = new Size(80, 26),
                FlatStyle = FlatStyle.Flat,
                BackColor = panel
            };
            btnBrowseDir.Click += (s, e) =>
            {
                using (var fbd = new FolderBrowserDialog { SelectedPath = txtDir.Text })
                {
                    if (fbd.ShowDialog() == DialogResult.OK) txtDir.Text = fbd.SelectedPath;
                }
            };
            Controls.Add(btnBrowseDir);

            chkDesktop = new CheckBox { Text = "Создать ярлык на рабочем столе", Checked = true, Location = new Point(22, 145), AutoSize = true };
            Controls.Add(chkDesktop);

            chkTaskbar = new CheckBox { Text = "Закрепить на панели задач Windows", Checked = true, Location = new Point(22, 174), AutoSize = true };
            Controls.Add(chkTaskbar);

            chkImport = new CheckBox { Text = "Импортировать пароли из файла (.json):", Checked = false, Location = new Point(22, 204), AutoSize = true };
            Controls.Add(chkImport);

            txtImport = new TextBox { Enabled = false, Location = new Point(42, 230), Size = new Size(355, 25), BackColor = panel, ForeColor = fg };
            Controls.Add(txtImport);

            btnBrowseImport = new Button
            {
                Text = "Выбрать...",
                Enabled = false,
                Location = new Point(405, 229),
                Size = new Size(80, 26),
                FlatStyle = FlatStyle.Flat,
                BackColor = panel
            };
            btnBrowseImport.Click += (s, e) =>
            {
                using (var ofd = new OpenFileDialog { Filter = "JSON files (*.json)|*.json" })
                {
                    if (ofd.ShowDialog() == DialogResult.OK) txtImport.Text = ofd.FileName;
                }
            };
            Controls.Add(btnBrowseImport);

            chkImport.CheckedChanged += (s, e) =>
            {
                txtImport.Enabled = chkImport.Checked;
                btnBrowseImport.Enabled = chkImport.Checked;
            };

            chkLaunch = new CheckBox { Text = "Запустить Terminator Panel после установки", Checked = true, Location = new Point(22, 268), AutoSize = true };
            Controls.Add(chkLaunch);

            lblStatus = new Label { Text = "Готово к установке", ForeColor = muted, Location = new Point(22, 300), Size = new Size(465, 20) };
            Controls.Add(lblStatus);

            pbInstall = new ProgressBar
            {
                Location = new Point(22, 324),
                Size = new Size(463, 8),
                Minimum = 0,
                Maximum = 100,
                Value = 0,
                Style = ProgressBarStyle.Continuous
            };
            Controls.Add(pbInstall);

            btnInstall = new Button
            {
                Text = "Установить",
                Location = new Point(365, 340),
                Size = new Size(120, 32),
                FlatStyle = FlatStyle.Flat,
                BackColor = amber,
                ForeColor = Color.FromArgb(17, 19, 23),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold)
            };
            btnInstall.Click += OnInstallClick;
            Controls.Add(btnInstall);
        }

        private void SetStatus(string text)
        {
            lblStatus.Text = text;
            Application.DoEvents();
        }

        private static void CreateShortcut(string shortcutPath, string targetDir)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            dynamic shell = Activator.CreateInstance(shellType);
            dynamic lnk = shell.CreateShortcut(shortcutPath);
            string exePath = Path.Combine(targetDir, "Terminator Panel.exe");
            lnk.TargetPath = exePath;
            lnk.WorkingDirectory = targetDir;
            lnk.IconLocation = exePath + ",0";
            lnk.Description = "Terminator Server Control Panel";
            lnk.Save();
            Marshal.FinalReleaseComObject(lnk);
            Marshal.FinalReleaseComObject(shell);
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            btnInstall.Enabled = false;
            string dest = txtDir.Text.Trim();
            try
            {
                SetStatus("Остановка запущенных процессов...");
                foreach (var p in Process.GetProcessesByName("Terminator Panel"))
                {
                    try { p.Kill(); p.WaitForExit(2000); } catch { }
                }
                foreach (var p in Process.GetProcessesByName("node"))
                {
                    try
                    {
                        string exe = p.MainModule != null ? p.MainModule.FileName : "";
                        if (exe.StartsWith(dest, StringComparison.OrdinalIgnoreCase))
                        {
                            p.Kill();
                            p.WaitForExit(2000);
                        }
                    }
                    catch { }
                }

                SetStatus("Распаковка файлов в " + dest + "...");
                Directory.CreateDirectory(dest);

                string tempZip = Path.Combine(Path.GetTempPath(), "TerminatorPanel_" + Guid.NewGuid().ToString("N") + ".zip");
                using (Stream resStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("TerminatorPanel.zip"))
                using (FileStream fs = new FileStream(tempZip, FileMode.Create, FileAccess.Write))
                {
                    resStream.CopyTo(fs);
                }

                using (ZipArchive archive = ZipFile.OpenRead(tempZip))
                {
                    int totalEntries = archive.Entries.Count;
                    int doneEntries = 0;
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string fullPath = Path.GetFullPath(Path.Combine(dest, entry.FullName));
                        if (string.IsNullOrEmpty(entry.Name))
                        {
                            Directory.CreateDirectory(fullPath);
                        }
                        else
                        {
                            Directory.CreateDirectory(Path.GetDirectoryName(fullPath));
                            entry.ExtractToFile(fullPath, true);
                        }
                        doneEntries++;
                        if (totalEntries > 0 && doneEntries % 25 == 0)
                        {
                            pbInstall.Value = Math.Min(90, (doneEntries * 90) / totalEntries);
                            Application.DoEvents();
                        }
                    }
                }
                pbInstall.Value = 95;
                File.Delete(tempZip);

                if (chkImport.Checked && File.Exists(txtImport.Text))
                {
                    string dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "terminator-dashboard", "data");
                    Directory.CreateDirectory(dataDir);
                    File.Copy(txtImport.Text, Path.Combine(dataDir, "passwords.json"), true);
                }

                string startMenuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Windows\Start Menu\Programs");
                string startShortcut = Path.Combine(startMenuDir, "Terminator Panel.lnk");
                CreateShortcut(startShortcut, dest);

                try
                {
                    using (var key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\TerminatorPanel"))
                    {
                        key.SetValue("DisplayName", "Terminator Panel");
                        key.SetValue("DisplayVersion", "1.3.2");
                        key.SetValue("Publisher", "dz633187-star");
                        key.SetValue("InstallLocation", dest);
                        key.SetValue("DisplayIcon", Path.Combine(dest, "Terminator Panel.exe"));
                        key.SetValue("UninstallString", "\"" + Path.Combine(dest, "Uninstall.exe") + "\"");
                        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    }
                }
                catch { }

                if (chkDesktop.Checked)
                {
                    string desktopShortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Terminator Panel.lnk");
                    CreateShortcut(desktopShortcut, dest);
                }

                if (chkTaskbar.Checked)
                {
                    SetStatus("Закрепление на панели задач...");
                    string taskbarDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar");
                    if (Directory.Exists(taskbarDir))
                    {
                        CreateShortcut(Path.Combine(taskbarDir, "Terminator Panel.lnk"), dest);
                    }
                    try
                    {
                        var ps = new ProcessStartInfo
                        {
                            FileName = "powershell.exe",
                            Arguments = "-NoProfile -WindowStyle Hidden -Command \"$s=New-Object -ComObject Shell.Application; $f=$s.Namespace('" + startMenuDir.Replace("'", "''") + "'); $i=$f.ParseName('Terminator Panel.lnk'); $v=$i.Verbs()|Where-Object{$_.Name -match 'taskbar|панел'}|Select-Object -First 1; if($v){$v.DoIt()}\"",
                            WindowStyle = ProcessWindowStyle.Hidden,
                            CreateNoWindow = true,
                            UseShellExecute = false
                        };
                        using (Process p = Process.Start(ps)) { p.WaitForExit(4000); }
                    }
                    catch { }
                }

                SetStatus("Установка завершена!");
                MessageBox.Show("Terminator Panel успешно установлен!", "Готово", MessageBoxButtons.OK, MessageBoxIcon.Information);

                if (chkLaunch.Checked)
                {
                    Process.Start(Path.Combine(dest, "Terminator Panel.exe"));
                }
                Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show("Ошибка: " + ex.Message, "Ошибка установки", MessageBoxButtons.OK, MessageBoxIcon.Error);
                btnInstall.Enabled = true;
            }
        }
    }
}
