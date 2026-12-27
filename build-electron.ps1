$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

$ElectronDist = $null
if (Test-Path (Join-Path $Root "electron\electron.exe")) {
    $ElectronDist = Join-Path $Root "electron"
} elseif (Test-Path (Join-Path $Root "node_modules\electron\dist\electron.exe")) {
    $ElectronDist = Join-Path $Root "node_modules\electron\dist"
} else {
    Write-Host "Не найден electron.exe!" -ForegroundColor Red
    Write-Host "Скачайте архив electron-v*-win32-x64.zip с https://github.com/electron/electron/releases"
    Write-Host "и распакуйте его содержимое в папку: $Root\electron\"
    exit 1
}

$OutDir = Join-Path $Root "dist\Terminator Panel-win32-x64"
if (Test-Path $OutDir) { Remove-Item $OutDir -Recurse -Force }
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

Write-Host "Копирование Electron..."
Copy-Item "$ElectronDist\*" $OutDir -Recurse -Force
if (Test-Path (Join-Path $OutDir "electron.exe")) {
    Rename-Item (Join-Path $OutDir "electron.exe") "Terminator Panel.exe" -Force
}

$AppDir = Join-Path $OutDir "resources\app"
New-Item -ItemType Directory -Path $AppDir -Force | Out-Null

Write-Host "Копирование файлов приложения..."
foreach ($f in @("main.js", "server.js", "sshManager.js", "vault.js", "package.json", "README.md", "LICENSE")) {
    $src = Join-Path $Root $f
    if (Test-Path $src) { Copy-Item $src (Join-Path $AppDir $f) -Force }
}
Copy-Item (Join-Path $Root "lib") $AppDir -Recurse -Force
Copy-Item (Join-Path $Root "public") $AppDir -Recurse -Force

Write-Host "Копирование node_modules..."
$DestModules = Join-Path $AppDir "node_modules"
New-Item -ItemType Directory -Path $DestModules -Force | Out-Null
$Exclude = @("electron", "electron-packager", ".bin", ".cache")
Get-ChildItem (Join-Path $Root "node_modules") | Where-Object { $Exclude -notcontains $_.Name } | ForEach-Object {
    Copy-Item $_.FullName $DestModules -Recurse -Force
}

Write-Host "Упаковка архива для установщика..."
$ZipPath = Join-Path $Root "dist\TerminatorPanel-App.zip"
if (Test-Path $ZipPath) { Remove-Item $ZipPath -Force }
Compress-Archive -Path "$OutDir\*" -DestinationPath $ZipPath -CompressionLevel Optimal -Force

Write-Host "Сборка TerminatorPanel-Setup.exe..."
& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /out:"$Root\dist\TerminatorPanel-Setup.exe" /win32icon:"$Root\public\favicon.ico" /resource:"$ZipPath,TerminatorPanel.zip" /reference:System.Windows.Forms.dll,System.Drawing.dll,System.IO.Compression.dll,System.IO.Compression.FileSystem.dll,Microsoft.CSharp.dll "$Root\Installer.cs"

Write-Host "Готово! Приложение: $OutDir\Terminator Panel.exe" -ForegroundColor Green
Write-Host "Установщик: $Root\dist\TerminatorPanel-Setup.exe" -ForegroundColor Green
