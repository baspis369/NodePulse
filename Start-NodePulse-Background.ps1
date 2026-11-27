$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$data = Join-Path $root 'data'
$launcher = Join-Path $root 'Start-NodePulse-AI.cmd'
if (!(Test-Path -LiteralPath $launcher)) {
    $launcher = Join-Path $root 'Start-NodePulse-Tailscale.cmd'
}
if (!(Test-Path -LiteralPath (Join-Path $data 'nodepulse.sqlite'))) {
    throw 'Complete the initial setup with the regular launcher first.'
}
$nodePath = $null
foreach ($line in Get-Content -LiteralPath $launcher) {
    if ($line -match '^set "(NODE|NODEPULSE_[A-Z0-9_]+|PORT)=(.*)"$') {
        $key = $Matches[1]
        $value = $Matches[2].Replace('%~dp0', "$root\")
        if ($key -eq 'NODE') {
            $nodePath = $value
        } else {
            [Environment]::SetEnvironmentVariable($key, $value, 'Process')
        }
    }
}
if (!$nodePath -or !(Test-Path -LiteralPath $nodePath)) {
    throw 'Node.js executable not found.'
}
if (Get-NetTCPConnection -LocalPort ([int]$env:PORT) -State Listen -ErrorAction SilentlyContinue) {
    throw 'Port is already in use. Close the current NodePulse window first.'
}
$errorLog = Join-Path $data 'background-error.log'
$process = Start-Process -FilePath $nodePath -ArgumentList 'server/main.mjs' -WorkingDirectory $root `
    -WindowStyle Hidden -RedirectStandardOutput (Join-Path $data 'background-out.log') `
    -RedirectStandardError $errorLog -PassThru
Start-Sleep -Seconds 2
if ($process.HasExited) {
    throw (Get-Content -LiteralPath $errorLog -Raw)
}
Write-Host "NodePulse is running in the background (PID $($process.Id))."
