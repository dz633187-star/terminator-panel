$ErrorActionPreference = 'Stop'
$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$NodeExe = "C:\Program Files\nodejs\node.exe"
$Url = "http://127.0.0.1:3080"
$StartedServer = $null

function Test-Server {
    try {
        $resp = Invoke-WebRequest -Uri "$Url/api/status" -UseBasicParsing -TimeoutSec 1
        return ($resp.StatusCode -eq 200)
    } catch {
        return $false
    }
}

if (-not (Test-Server)) {
    $StartedServer = Start-Process -FilePath $NodeExe -ArgumentList "server.js" -WorkingDirectory $ProjectDir -WindowStyle Hidden -PassThru
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 200
        if (Test-Server) { break }
    }
}

$ProfileDir = Join-Path $ProjectDir ".app-profile"
$BrowserExe = "C:\Program Files\Google\Chrome\Application\chrome.exe"
if (-not (Test-Path $BrowserExe)) {
    $BrowserExe = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
}

$AppArgs = @(
    "--app=$Url",
    "--user-data-dir=$ProfileDir",
    "--window-size=1360,860",
    "--no-first-run",
    "--no-default-browser-check"
)

$BrowserProc = Start-Process -FilePath $BrowserExe -ArgumentList $AppArgs -PassThru
$BrowserProc.WaitForExit()

if ($StartedServer -and -not $StartedServer.HasExited) {
    Stop-Process -Id $StartedServer.Id -Force -ErrorAction SilentlyContinue
}
