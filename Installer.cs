using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace TerminatorSetup
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool isUpdate = false;
            string argDir = null;

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i] ?? "";
                if (string.Equals(a, "--update", StringComparison.OrdinalIgnoreCase))
                {
                    isUpdate = true;
                }
                else if (string.Equals(a, "--dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    argDir = args[++i];
                }
                else if (a.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase))
                {
                    argDir = a.Substring("--dir=".Length);
                }
            }

            string targetDir = InstallCore.ResolveTargetDir(argDir);
            if (isUpdate)
            {
                Application.Run(new UpdateProgressForm(targetDir));
            }
            else
            {
                Application.Run(new SetupForm(targetDir));
            }
        }
    }

    internal static class InstallCore
    {
        public const string AppVersion = "1.7.0";

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        public static void EnableDarkTitleBar(IntPtr handle)
        {
            try
            {
                int useDark = 1;
                if (DwmSetWindowAttribute(handle, 20, ref useDark, sizeof(int)) != 0)
                {
                    DwmSetWindowAttribute(handle, 19, ref useDark, sizeof(int));
                }
            }
            catch { }
        }

        public static string ResolveTargetDir(string explicitDir)
        {
            if (!string.IsNullOrWhiteSpace(explicitDir))
            {
                return explicitDir.Trim().Trim('"');
            }
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\TerminatorPanel"))
                {
                    if (key != null)
                    {
                        object val = key.GetValue("InstallLocation");
                        if (val != null && !string.IsNullOrWhiteSpace(val.ToString()))
                        {
                            return val.ToString().Trim();
                        }
                    }
                }
            }
            catch { }
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TerminatorPanel");
        }

        public static void StopRunningProcesses(string dest)
        {
            for (int attempt = 0; attempt < 3; attempt++)
            {
                bool anyKilled = false;
                foreach (var p in Process.GetProcessesByName("Terminator Panel"))
                {
                    try
                    {
                        if (!p.HasExited)
                        {
                            p.Kill();
                            p.WaitForExit(2500);
                            anyKilled = true;
                        }
                    }
                    catch { }
                }
                foreach (var p in Process.GetProcessesByName("node"))
                {
                    try
                    {
                        string exe = p.MainModule != null ? p.MainModule.FileName : "";
                        if (!string.IsNullOrEmpty(exe) && exe.StartsWith(dest, StringComparison.OrdinalIgnoreCase))
                        {
                            p.Kill();
                            p.WaitForExit(2500);
                            anyKilled = true;
                        }
                    }
                    catch { }
                }
                if (!anyKilled) break;
                Thread.Sleep(250);
            }
        }

        public static void ExtractAppPayload(string dest, Action<int> onProgress)
        {
            Directory.CreateDirectory(dest);
            string destFull = Path.GetFullPath(dest);
            if (!destFull.EndsWith(Path.DirectorySeparatorChar.ToString()))
            {
                destFull += Path.DirectorySeparatorChar;
            }
            string tempZip = Path.Combine(Path.GetTempPath(), "TerminatorPanel_" + Guid.NewGuid().ToString("N") + ".zip");
            try
            {
                using (Stream resStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("TerminatorPanel.zip"))
                using (FileStream fs = new FileStream(tempZip, FileMode.Create, FileAccess.Write))
                {
                    if (resStream == null) throw new InvalidDataException("В установщике отсутствует встроенный архив приложения.");
                    resStream.CopyTo(fs);
                }

                using (ZipArchive archive = ZipFile.OpenRead(tempZip))
                {
                    int totalEntries = archive.Entries.Count;
                    int doneEntries = 0;
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string fullPath = Path.GetFullPath(Path.Combine(destFull, entry.FullName));
                        if (!fullPath.StartsWith(destFull, StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidDataException("Небезопасный путь в архиве обновления: " + entry.FullName);
                        }
                        if (string.IsNullOrEmpty(entry.Name))
                        {
                            Directory.CreateDirectory(fullPath);
                        }
                        else
                        {
                            Directory.CreateDirectory(Path.GetDirectoryName(fullPath));
                            try
                            {
                                entry.ExtractToFile(fullPath, true);
                            }
                            catch (Exception ex)
                            {
                                if (ex is IOException || ex is UnauthorizedAccessException)
                                {
                                    Thread.Sleep(300);
                                    entry.ExtractToFile(fullPath, true);
                                }
                                else
                                {
                                    throw;
                                }
                            }
                        }
                        doneEntries++;
                        if (onProgress != null && totalEntries > 0 && (doneEntries % 20 == 0 || doneEntries == totalEntries))
                        {
                            int pct = Math.Min(90, (doneEntries * 90) / totalEntries);
                            onProgress(pct);
                        }
                    }
                }
            }
            finally
            {
                try
                {
                    if (File.Exists(tempZip)) File.Delete(tempZip);
                }
                catch { }
            }
        }

        public static void VerifyInstallationFiles(string dir)
        {
            string[] required = new[]
            {
                "Terminator Panel.exe",
                "node.exe",
                "server.js",
                "sshManager.js",
                "vault.js",
                "package.json",
                Path.Combine("lib", "storage.js"),
                Path.Combine("lib", "security.js"),
                Path.Combine("public", "index.html"),
                Path.Combine("public", "js", "core.js")
            };
            foreach (string rel in required)
            {
                string full = Path.Combine(dir, rel);
                if (!File.Exists(full))
                {
                    throw new FileNotFoundException("Отсутствует обязательный файл: " + rel, full);
                }
                var info = new FileInfo(full);
                if (info.Length <= 0)
                {
                    throw new InvalidDataException("Файл повреждён (пустой): " + rel);
                }
            }
        }

        public static void CopyDirectoryOverwrite(string srcDir, string dstDir)
        {
            Directory.CreateDirectory(dstDir);
            foreach (string file in Directory.GetFiles(srcDir))
            {
                string name = Path.GetFileName(file);
                string dstFile = Path.Combine(dstDir, name);
                try
                {
                    File.Copy(file, dstFile, true);
                }
                catch (Exception ex)
                {
                    if (ex is IOException || ex is UnauthorizedAccessException)
                    {
                        Thread.Sleep(300);
                        File.Copy(file, dstFile, true);
                    }
                    else
                    {
                        throw;
                    }
                }
            }
            foreach (string sub in Directory.GetDirectories(srcDir))
            {
                string name = Path.GetFileName(sub);
                if (name.StartsWith(".update_", StringComparison.OrdinalIgnoreCase)) continue;
                CopyDirectoryOverwrite(sub, Path.Combine(dstDir, name));
            }
        }

        public static void BackupInstallation(string targetDir, string backupDir)
        {
            SafeDeleteDirectory(backupDir);
            CopyDirectoryOverwrite(targetDir, backupDir);
        }

        public static void RestoreBackup(string backupDir, string targetDir)
        {
            StopRunningProcesses(targetDir);
            CopyDirectoryOverwrite(backupDir, targetDir);
        }

        public static void SafeDeleteDirectory(string dir)
        {
            try
            {
                if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir))
                {
                    Directory.Delete(dir, true);
                }
            }
            catch { }
        }

        public static void CreateShortcut(string shortcutPath, string targetDir)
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

        public static string WriteRegistryAndStartMenu(string dest, string version)
        {
            string startMenuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Windows\Start Menu\Programs");
            string startShortcut = Path.Combine(startMenuDir, "Terminator Panel.lnk");
            CreateShortcut(startShortcut, dest);

            try
            {
                using (var key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\TerminatorPanel"))
                {
                    key.SetValue("DisplayName", "Terminator Panel");
                    key.SetValue("DisplayVersion", version);
                    key.SetValue("Publisher", "dz633187-star");
                    key.SetValue("InstallLocation", dest);
                    key.SetValue("DisplayIcon", Path.Combine(dest, "Terminator Panel.exe"));
                    key.SetValue("UninstallString", "\"" + Path.Combine(dest, "Uninstall.exe") + "\"");
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
            catch { }

            return startMenuDir;
        }
    }

    public class UpdateProgressForm : Form
    {
        private readonly string targetDir;
        private readonly Label lblStatus;
        private readonly ProgressBar pb;

        public UpdateProgressForm(string targetDir)
        {
            this.targetDir = targetDir;

            Color bg = Color.FromArgb(18, 19, 22);
            Color fg = Color.FromArgb(236, 238, 242);
            Color muted = Color.FromArgb(139, 146, 160);

            Text = "Обновление Terminator Panel";
            Size = new Size(440, 155);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            ControlBox = false;
            MaximizeBox = false;
            MinimizeBox = false;
            TopMost = true;
            BackColor = bg;
            ForeColor = fg;
            Font = new Font("Segoe UI", 9.5f);

            InstallCore.EnableDarkTitleBar(Handle);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var title = new Label
            {
                Text = "Обновление до v" + InstallCore.AppVersion,
                Font = new Font("Segoe UI", 11.5f, FontStyle.Bold),
                Location = new Point(20, 16),
                AutoSize = true
            };
            Controls.Add(title);

            lblStatus = new Label
            {
                Text = "Подготовка к обновлению...",
                ForeColor = muted,
                Location = new Point(20, 48),
                Size = new Size(385, 22)
            };
            Controls.Add(lblStatus);

            pb = new ProgressBar
            {
                Location = new Point(20, 78),
                Size = new Size(385, 12),
                Minimum = 0,
                Maximum = 100,
                Value = 5,
                Style = ProgressBarStyle.Continuous
            };
            Controls.Add(pb);

            Shown += OnFormShown;
        }

        private void SetProgress(string text, int percent)
        {
            if (IsDisposed) return;
            try
            {
                BeginInvoke(new Action(delegate
                {
                    if (IsDisposed) return;
                    lblStatus.Text = text;
                    pb.Value = Math.Max(0, Math.Min(100, percent));
                }));
            }
            catch { }
        }

        private void OnFormShown(object sender, EventArgs e)
        {
            Activate();
            BringToFront();

            Task.Run(delegate
            {
                string stagingDir = Path.Combine(Path.GetTempPath(), "TerminatorPanel_Stage_" + Guid.NewGuid().ToString("N"));
                string backupDir = Path.Combine(Path.GetTempPath(), "TerminatorPanel_Backup_" + Guid.NewGuid().ToString("N"));
                bool backupCreated = false;
                try
                {
                    SetProgress("Закрытие Terminator Panel...", 10);
                    InstallCore.StopRunningProcesses(targetDir);

                    SetProgress("Распаковка во временную папку...", 15);
                    InstallCore.ExtractAppPayload(stagingDir, delegate(int pct)
                    {
                        int mapped = 15 + (pct * 40) / 90;
                        SetProgress("Распаковка новой версии... (" + mapped + "%)", mapped);
                    });

                    SetProgress("Проверка целостности файлов...", 60);
                    InstallCore.VerifyInstallationFiles(stagingDir);

                    if (Directory.Exists(targetDir) && Directory.GetFileSystemEntries(targetDir).Length > 0)
                    {
                        SetProgress("Создание резервной копии...", 68);
                        InstallCore.BackupInstallation(targetDir, backupDir);
                        backupCreated = true;
                    }

                    SetProgress("Установка новой версии...", 80);
                    Directory.CreateDirectory(targetDir);
                    InstallCore.CopyDirectoryOverwrite(stagingDir, targetDir);

                    SetProgress("Проверка установленных файлов...", 92);
                    InstallCore.VerifyInstallationFiles(targetDir);

                    SetProgress("Обновление ярлыков и реестра...", 95);
                    InstallCore.WriteRegistryAndStartMenu(targetDir, InstallCore.AppVersion);

                    SetProgress("Запуск Terminator Panel...", 98);
                    string exePath = Path.Combine(targetDir, "Terminator Panel.exe");
                    if (File.Exists(exePath))
                    {
                        Process proc = Process.Start(exePath);
                        if (proc != null)
                        {
                            Thread.Sleep(1200);
                            if (proc.HasExited && proc.ExitCode != 0)
                            {
                                throw new Exception("Новая версия завершилась с ошибкой (код " + proc.ExitCode + ")");
                            }
                        }
                    }

                    InstallCore.SafeDeleteDirectory(stagingDir);
                    InstallCore.SafeDeleteDirectory(backupDir);
                    SetProgress("Готово!", 100);
                    BeginInvoke(new Action(Close));
                }
                catch (Exception ex)
                {
                    string rollbackNote = "";
                    if (backupCreated)
                    {
                        try
                        {
                            SetProgress("Ошибка! Выполняется откат к предыдущей версии...", 50);
                            InstallCore.RestoreBackup(backupDir, targetDir);
                            string prevExe = Path.Combine(targetDir, "Terminator Panel.exe");
                            if (File.Exists(prevExe))
                            {
                                try { Process.Start(prevExe); } catch { }
                            }
                            rollbackNote = "\n\nВыполнен автоматический откат к предыдущей рабочей версии.";
                        }
                        catch (Exception rbEx)
                        {
                            rollbackNote = "\n\nНе удалось выполнить откат автоматически: " + rbEx.Message;
                        }
                    }
                    InstallCore.SafeDeleteDirectory(stagingDir);
                    InstallCore.SafeDeleteDirectory(backupDir);

                    BeginInvoke(new Action(delegate
                    {
                        MessageBox.Show("Ошибка обновления: " + ex.Message + rollbackNote, "Terminator Panel", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        Close();
                    }));
                }
            });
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

        public SetupForm(string defaultDir)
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

            InstallCore.EnableDarkTitleBar(Handle);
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
                Text = defaultDir,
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

            Shown += (s, e) =>
            {
                TopMost = true;
                Activate();
                BringToFront();
                TopMost = false;
            };
        }

        private void SetStatus(string text)
        {
            lblStatus.Text = text;
            Application.DoEvents();
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            btnInstall.Enabled = false;
            string dest = txtDir.Text.Trim();
            try
            {
                SetStatus("Остановка запущенных процессов...");
                InstallCore.StopRunningProcesses(dest);

                SetStatus("Распаковка файлов в " + dest + "...");
                Directory.CreateDirectory(dest);
                InstallCore.ExtractAppPayload(dest, delegate(int pct)
                {
                    pbInstall.Value = pct;
                    Application.DoEvents();
                });
                pbInstall.Value = 95;

                if (chkImport.Checked && File.Exists(txtImport.Text))
                {
                    string dataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "terminator-dashboard", "data");
                    Directory.CreateDirectory(dataDir);
                    File.Copy(txtImport.Text, Path.Combine(dataDir, "passwords.json"), true);
                }

                string startMenuDir = InstallCore.WriteRegistryAndStartMenu(dest, InstallCore.AppVersion);

                if (chkDesktop.Checked)
                {
                    string desktopShortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "Terminator Panel.lnk");
                    InstallCore.CreateShortcut(desktopShortcut, dest);
                }

                if (chkTaskbar.Checked)
                {
                    SetStatus("Закрепление на панели задач...");
                    string taskbarDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar");
                    if (Directory.Exists(taskbarDir))
                    {
                        InstallCore.CreateShortcut(Path.Combine(taskbarDir, "Terminator Panel.lnk"), dest);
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

                pbInstall.Value = 100;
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
