Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DefaultInstallDir = Join-Path $env:LOCALAPPDATA "TerminatorPanel"

$bg = [System.Drawing.Color]::FromArgb(18, 19, 22)
$panel = [System.Drawing.Color]::FromArgb(25, 27, 32)
$fg = [System.Drawing.Color]::FromArgb(236, 238, 242)
$muted = [System.Drawing.Color]::FromArgb(139, 146, 160)
$amber = [System.Drawing.Color]::FromArgb(245, 158, 11)

$form = New-Object System.Windows.Forms.Form
$form.Text = "Установка Terminator Panel"
$form.Size = New-Object System.Drawing.Size(520, 410)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.BackColor = $bg
$form.ForeColor = $fg
$form.Font = New-Object System.Drawing.Font("Segoe UI", 9.5)

$icoPath = Join-Path $SourceDir "public\favicon.ico"
if (Test-Path $icoPath) {
    $form.Icon = New-Object System.Drawing.Icon($icoPath)
}

$title = New-Object System.Windows.Forms.Label
$title.Text = "Terminator Panel — Установщик"
$title.Font = New-Object System.Drawing.Font("Segoe UI", 13, [System.Drawing.FontStyle]::Bold)
$title.Location = New-Object System.Drawing.Point(20, 18)
$title.AutoSize = $true
$form.Controls.Add($title)

$sub = New-Object System.Windows.Forms.Label
$sub.Text = "Панель управления сервером terminator@192.168.1.25"
$sub.ForeColor = $muted
$sub.Location = New-Object System.Drawing.Point(22, 46)
$sub.AutoSize = $true
$form.Controls.Add($sub)

$lblDir = New-Object System.Windows.Forms.Label
$lblDir.Text = "Папка установки:"
$lblDir.Location = New-Object System.Drawing.Point(22, 82)
$lblDir.AutoSize = $true
$form.Controls.Add($lblDir)

$txtDir = New-Object System.Windows.Forms.TextBox
$txtDir.Text = $DefaultInstallDir
$txtDir.Location = New-Object System.Drawing.Point(22, 104)
$txtDir.Size = New-Object System.Drawing.Size(375, 25)
$txtDir.BackColor = $panel
$txtDir.ForeColor = $fg
$form.Controls.Add($txtDir)

$btnBrowseDir = New-Object System.Windows.Forms.Button
$btnBrowseDir.Text = "Обзор..."
$btnBrowseDir.Location = New-Object System.Drawing.Point(405, 103)
$btnBrowseDir.Size = New-Object System.Drawing.Size(80, 26)
$btnBrowseDir.FlatStyle = "Flat"
$btnBrowseDir.BackColor = $panel
$btnBrowseDir.Add_Click({
    $fbd = New-Object System.Windows.Forms.FolderBrowserDialog
    $fbd.SelectedPath = $txtDir.Text
    if ($fbd.ShowDialog() -eq "OK") { $txtDir.Text = $fbd.SelectedPath }
})
$form.Controls.Add($btnBrowseDir)

$chkDesktop = New-Object System.Windows.Forms.CheckBox
$chkDesktop.Text = "Создать ярлык на рабочем столе"
$chkDesktop.Checked = $true
$chkDesktop.Location = New-Object System.Drawing.Point(22, 145)
$chkDesktop.AutoSize = $true
$form.Controls.Add($chkDesktop)

$chkTaskbar = New-Object System.Windows.Forms.CheckBox
$chkTaskbar.Text = "Закрепить на панели задач Windows"
$chkTaskbar.Checked = $true
$chkTaskbar.Location = New-Object System.Drawing.Point(22, 174)
$chkTaskbar.AutoSize = $true
$form.Controls.Add($chkTaskbar)

$chkImport = New-Object System.Windows.Forms.CheckBox
$chkImport.Text = "Импортировать пароли из файла (.json):"
$chkImport.Checked = $false
$chkImport.Location = New-Object System.Drawing.Point(22, 204)
$chkImport.AutoSize = $true
$form.Controls.Add($chkImport)

$txtImport = New-Object System.Windows.Forms.TextBox
$txtImport.Enabled = $false
$txtImport.Location = New-Object System.Drawing.Point(42, 230)
$txtImport.Size = New-Object System.Drawing.Size(355, 25)
$txtImport.BackColor = $panel
$txtImport.ForeColor = $fg
$form.Controls.Add($txtImport)

$btnBrowseImport = New-Object System.Windows.Forms.Button
$btnBrowseImport.Text = "Выбрать..."
$btnBrowseImport.Enabled = $false
$btnBrowseImport.Location = New-Object System.Drawing.Point(405, 229)
$btnBrowseImport.Size = New-Object System.Drawing.Size(80, 26)
$btnBrowseImport.FlatStyle = "Flat"
$btnBrowseImport.BackColor = $panel
$btnBrowseImport.Add_Click({
    $ofd = New-Object System.Windows.Forms.OpenFileDialog
    $ofd.Filter = "JSON files (*.json)|*.json"
    if ($ofd.ShowDialog() -eq "OK") { $txtImport.Text = $ofd.FileName }
})
$form.Controls.Add($btnBrowseImport)

$chkImport.Add_CheckedChanged({
    $txtImport.Enabled = $chkImport.Checked
    $btnBrowseImport.Enabled = $chkImport.Checked
})

$chkLaunch = New-Object System.Windows.Forms.CheckBox
$chkLaunch.Text = "Запустить Terminator Panel после установки"
$chkLaunch.Checked = $true
$chkLaunch.Location = New-Object System.Drawing.Point(22, 268)
$chkLaunch.AutoSize = $true
$form.Controls.Add($chkLaunch)

$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Text = "Готово к установке"
$lblStatus.ForeColor = $muted
$lblStatus.Location = New-Object System.Drawing.Point(22, 304)
$lblStatus.Size = New-Object System.Drawing.Size(465, 22)
$form.Controls.Add($lblStatus)

$btnInstall = New-Object System.Windows.Forms.Button
$btnInstall.Text = "Установить"
$btnInstall.Location = New-Object System.Drawing.Point(365, 332)
$btnInstall.Size = New-Object System.Drawing.Size(120, 32)
$btnInstall.FlatStyle = "Flat"
$btnInstall.BackColor = $amber
$btnInstall.ForeColor = [System.Drawing.Color]::FromArgb(17, 19, 23)
$btnInstall.Font = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$form.Controls.Add($btnInstall)

function New-AppShortcut($Path, $TargetDir) {
    $ws = New-Object -ComObject WScript.Shell
    $lnk = $ws.CreateShortcut($Path)
    $lnk.TargetPath = "wscript.exe"
    $lnk.Arguments = "`"$TargetDir\launch.vbs`""
    $lnk.WorkingDirectory = $TargetDir
    $lnk.IconLocation = "$TargetDir\public\favicon.ico,0"
    $lnk.Description = "Terminator Server Control Panel"
    $lnk.Save()
}

$btnInstall.Add_Click({
    $btnInstall.Enabled = $false
    $dest = $txtDir.Text.Trim()
    try {
        $lblStatus.Text = "Копирование файлов в $dest..."
        $form.Refresh()
        if (-not (Test-Path $dest)) { New-Item -ItemType Directory -Path $dest -Force | Out-Null }

        foreach ($f in @("server.js", "sshManager.js", "package.json", "launch.vbs", "launch-app.ps1", "start.cmd")) {
            $srcFile = Join-Path $SourceDir $f
            if (Test-Path $srcFile) { Copy-Item $srcFile (Join-Path $dest $f) -Force }
        }
        Copy-Item (Join-Path $SourceDir "public") $dest -Recurse -Force

        $srcModules = Join-Path $SourceDir "node_modules"
        $destModules = Join-Path $dest "node_modules"
        if ((Test-Path $srcModules) -and ($SourceDir -ne $dest)) {
            $lblStatus.Text = "Копирование зависимостей..."
            $form.Refresh()
            Copy-Item $srcModules $dest -Recurse -Force
        } elseif (-not (Test-Path $destModules)) {
            $lblStatus.Text = "Установка npm-пакетов..."
            $form.Refresh()
            Push-Location $dest
            & npm.cmd install --ignore-scripts | Out-Null
            Pop-Location
        }

        if ($chkImport.Checked -and (Test-Path $txtImport.Text)) {
            $dataDir = Join-Path $dest "data"
            if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }
            Copy-Item $txtImport.Text (Join-Path $dataDir "passwords.json") -Force
        }

        $startMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
        $startShortcut = Join-Path $startMenuDir "Terminator Panel.lnk"
        New-AppShortcut $startShortcut $dest

        if ($chkDesktop.Checked) {
            $desktopPath = [Environment]::GetFolderPath("Desktop")
            New-AppShortcut (Join-Path $desktopPath "Terminator Panel.lnk") $dest
        }

        if ($chkTaskbar.Checked) {
            $lblStatus.Text = "Закрепление на панели задач..."
            $form.Refresh()
            $taskbarDir = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
            if (Test-Path $taskbarDir) {
                New-AppShortcut (Join-Path $taskbarDir "Terminator Panel.lnk") $dest
            }
            try {
                $shellApp = New-Object -ComObject Shell.Application
                $folder = $shellApp.Namespace($startMenuDir)
                $item = $folder.ParseName("Terminator Panel.lnk")
                $verb = $item.Verbs() | Where-Object { $_.Name -match "taskbar|панел" } | Select-Object -First 1
                if ($verb) { $verb.DoIt() }
            } catch {}
        }

        $lblStatus.Text = "Установка завершена!"
        [System.Windows.Forms.MessageBox]::Show("Terminator Panel успешно установлен!", "Готово", "OK", "Information") | Out-Null

        if ($chkLaunch.Checked) {
            Start-Process "wscript.exe" -ArgumentList "`"$dest\launch.vbs`""
        }
        $form.Close()
    } catch {
        [System.Windows.Forms.MessageBox]::Show("Ошибка: $($_.Exception.Message)", "Ошибка установки", "OK", "Error") | Out-Null
        $btnInstall.Enabled = $true
    }
})

[void]$form.ShowDialog()
