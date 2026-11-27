$ErrorActionPreference = 'Stop'
$data = Join-Path $PSScriptRoot 'data'
$launcher = Join-Path $PSScriptRoot 'Start-NodePulse-Tailscale.cmd'
$node = Get-Content -LiteralPath $launcher | ForEach-Object {
    if ($_ -match '^set "NODE=(.+)"$') { $Matches[1] }
} | Select-Object -First 1
if (!$node -or !(Test-Path -LiteralPath $node)) {
    throw 'The Node.js executable in the launcher was not found.'
}
if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) {
    throw 'Port 3000 is already in use. Stop the existing NodePulse instance before switching.'
}
$source = Join-Path $env:LOCALAPPDATA 'NodePulse\data'
if (!(Test-Path -LiteralPath (Join-Path $source 'nodepulse.sqlite'))) {
    $source = $data
}
$stamp = [guid]::NewGuid().ToString('N')
$staged = Join-Path $PSScriptRoot "data-recovered-$stamp"
$archive = Join-Path $PSScriptRoot "data-before-repair-$stamp"
$scratch = Join-Path $env:TEMP "NodePulse-repair-$stamp"
$null = New-Item -ItemType Directory -Path $scratch
$null = New-Item -ItemType Directory -Path $staged
foreach ($name in 'nodepulse.sqlite', 'nodepulse.sqlite-wal', 'master.key') {
    $file = Join-Path $source $name
    if ($name -ne 'nodepulse.sqlite-wal' -or (Test-Path -LiteralPath $file)) {
        Copy-Item -LiteralPath $file -Destination $scratch
    }
}
$env:NODEPULSE_REPAIR_TEMP = $scratch
$env:NODEPULSE_REPAIR_DEST = $staged
@'
import { DatabaseSync, backup } from "node:sqlite";
import { join } from "node:path";
const original = new DatabaseSync(join(process.env.NODEPULSE_REPAIR_TEMP, "nodepulse.sqlite"));
const file = join(process.env.NODEPULSE_REPAIR_DEST, "nodepulse.sqlite");
try {
  if (original.prepare("PRAGMA quick_check").get().quick_check !== "ok")
    throw Error("SQLite integrity check failed");
  if (!original.prepare("SELECT 1 FROM settings WHERE k = 'password'").get())
    throw Error("Admin login settings are missing");
  await backup(original, file);
} finally {
  original.close();
}
const restored = new DatabaseSync(file);
try {
  restored.exec("PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; ROLLBACK;");
  console.log("Recovered monitoring samples:", restored.prepare("SELECT count(*) AS n FROM samples").get().n);
} finally {
  restored.close();
}
'@ | & $node --input-type=module
if ($LASTEXITCODE) { throw 'The database could not be recovered. The original data was preserved.' }
Copy-Item -LiteralPath (Join-Path $scratch 'master.key') -Destination $staged
Move-Item -LiteralPath $data -Destination $archive
try {
    Move-Item -LiteralPath $staged -Destination $data
} catch {
    Move-Item -LiteralPath $archive -Destination $data
    throw
}
Write-Host "Data repaired. Previous workspace data: $archive"
Write-Host 'Start NodePulse with Start-NodePulse-Background.cmd.'
