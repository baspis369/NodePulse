$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$server = Join-Path $root 'server/main.mjs'
$launcher = Join-Path $root 'Start-NodePulse-Tailscale.cmd'
$target = Join-Path $root 'Start-NodePulse-AI.cmd'
$source = [IO.File]::ReadAllText($server)
$command = [IO.File]::ReadAllText($launcher)
$anchor = 'app.use("/api", (r, res, next) => {'
if (!$source.Contains($anchor) -or !$command.Contains('set "NODEPULSE_SHELL=0"')) {
    throw 'Unexpected NodePulse version.'
}
if (!$source.Contains('app.get("/api/ai-readonly/context"')) {
    $route = @'
app.get("/api/ai-readonly/context", (req, res) => {
  const expected = process.env.NODEPULSE_AI_TOKEN_SHA256;
  if (!/^[a-f0-9]{64}$/.test(expected || "")) return res.sendStatus(404);
  const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get("authorization") || "")?.[1];
  if (!token || !timingSafeEqual(Buffer.from(hash(token), "hex"), Buffer.from(expected, "hex")))
    return res.sendStatus(401);
  res.set("Cache-Control", "no-store");
  res.json(listing().map((n) => ai(n.id)));
});
'@
    if (!$source.Contains('import { randomBytes, randomUUID }')) {
        throw 'Unexpected NodePulse crypto import.'
    }
    Copy-Item -LiteralPath $server -Destination "$server.before-ai" -ErrorAction Stop
    $source = $source.Replace('import { randomBytes, randomUUID }','import { randomBytes, randomUUID, timingSafeEqual }')
    [IO.File]::WriteAllText($server, $source.Replace($anchor, $route + [Environment]::NewLine + $anchor))
}
$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$token = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($token))).Replace('-', '').ToLowerInvariant()
} finally { $sha.Dispose() }
$command = $command.Replace('set "NODEPULSE_SHELL=0"', ('set "NODEPULSE_SHELL=0"' + "`r`n" + 'set "NODEPULSE_AI_TOKEN_SHA256=' + $digest + '"'))
[IO.File]::WriteAllText($target, $command)
Write-Host "AI token (save now): $token"
Write-Host "Restart NodePulse using $target"
