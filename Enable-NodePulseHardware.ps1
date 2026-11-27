$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$launcher = Join-Path $root 'Start-NodePulse-Tailscale.cmd'
$nodePath = Get-Content -LiteralPath $launcher | ForEach-Object {
    if ($_ -match '^set "NODE=(.+)"$') { $Matches[1] }
} | Select-Object -First 1
$npm = Join-Path $root '.tools/package/bin/npm-cli.js'
if (!$nodePath -or !(Test-Path -LiteralPath $nodePath) -or !(Test-Path -LiteralPath $npm)) {
    throw 'The NodePulse installation or bundled npm was not found.'
}

function Replace-Required($source, $before, $after) {
    if (!$source.Contains($before)) { throw "Unexpected NodePulse source: $before" }
    return $source.Replace($before, $after)
}

$stage = Join-Path $env:TEMP ('NodePulse-Hardware-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stage
foreach ($item in 'package.json', 'package-lock.json', 'client') {
    Copy-Item -LiteralPath (Join-Path $root $item) -Destination $stage -Recurse
}
$clientFile = Join-Path $stage 'client/app.jsx'
$client = [IO.File]::ReadAllText($clientFile)
if (!$client.Contains('import NodePulseHardware')) {
    $client = Replace-Required $client 'import { createRoot } from "react-dom/client";' ('import { createRoot } from "react-dom/client";' + "`n" + 'import NodePulseHardware from "./NodePulseHardware";')
    $client = Replace-Required $client '  const [auth, login]' ("  const [hardwareOpen, setHardwareOpen] = useState(false);`n" + '  const [auth, login]')
    $client = Replace-Required $client 'onClick={() => select(n.id)}' 'onClick={() => { select(n.id); if (n.id === "local") setHardwareOpen(true); }}'
    $client = Replace-Required $client '      {add && (' ('      {hardwareOpen && <NodePulseHardware close={() => setHardwareOpen(false)} />}' + "`n" + '      {add && (')
}
[IO.File]::WriteAllText($clientFile, $client)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'NodePulseHardware.jsx') -Destination (Join-Path $stage 'client')

$serverFile = Join-Path $root 'server/main.mjs'
$server = [IO.File]::ReadAllText($serverFile)
if (!$server.Contains('import { localHardware }')) {
    $server = 'import { localHardware } from "./nodepulse-hardware.mjs";' + "`n" + $server
    $route = @'
app.get("/api/nodes/local/hardware", async (_req, res, next) => {
  try {
    res.set("Cache-Control", "no-store").json(await localHardware());
  } catch (error) {
    next(error);
  }
});
'@
    $anchor = 'app.get("/api/nodes/:id/ai-context",'
    $server = Replace-Required $server $anchor ($route + "`n" + $anchor)
}
$stageServer = Join-Path $stage 'main.mjs'
[IO.File]::WriteAllText($stageServer, $server)
& $nodePath --check $stageServer
if ($LASTEXITCODE) { throw 'Server syntax check failed.' }

Push-Location -LiteralPath $stage
try {
    & $nodePath $npm ci --include=dev --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Dependency installation failed.' }
    & $nodePath $npm run build
    if ($LASTEXITCODE) { throw 'Client build failed.' }
} finally {
    Pop-Location
}

$backup = Join-Path $root ('hardware-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
$null = New-Item -ItemType Directory -Path $backup
Copy-Item -LiteralPath $serverFile -Destination $backup
Copy-Item -LiteralPath (Join-Path $root 'client/app.jsx') -Destination $backup
Copy-Item -LiteralPath (Join-Path $root 'dist') -Destination $backup -Recurse
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'nodepulse-hardware.mjs') -Destination (Join-Path $root 'server')
Copy-Item -LiteralPath $clientFile,(Join-Path $PSScriptRoot 'NodePulseHardware.jsx') -Destination (Join-Path $root 'client') -Force
Copy-Item -Path (Join-Path $stage 'dist/*') -Destination (Join-Path $root 'dist') -Recurse -Force
Copy-Item -LiteralPath $stageServer -Destination $serverFile -Force
Write-Host 'Hardware details installed. Restart NodePulse and reload the dashboard.'
