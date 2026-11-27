import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
let pending;

export function localHardware() {
  pending ??= readHardware().catch(() => {
    pending = undefined;
    throw new Error("筐体スペックを取得できませんでした");
  });
  return pending;
}

async function readHardware() {
  const basic = {
    hostname: os.hostname(),
    os: os.version(),
    architecture: os.arch(),
    logicalProcessors: os.cpus().length,
    memoryBytes: os.totalmem(),
    cpu: os.cpus().map(({ model }) => model).find(Boolean),
  };
  if (process.platform !== "win32") return basic;

  const command = [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "$pc = Get-CimInstance Win32_ComputerSystem",
    "$os = Get-CimInstance Win32_OperatingSystem",
    "$cpu = @(Get-CimInstance Win32_Processor)",
    "$gpu = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })",
    "$disk = @(Get-CimInstance Win32_DiskDrive | ForEach-Object { @{ model = $_.Model; bytes = $_.Size } })",
    "@{ manufacturer = $pc.Manufacturer; model = $pc.Model; os = $os.Caption; cores = ($cpu | Measure-Object NumberOfCores -Sum).Sum; gpu = $gpu; disks = $disk } | ConvertTo-Json -Depth 4 -Compress",
  ].join("; ");
  try {
    const { stdout } = await run("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command", command,
    ], { timeout: 15000, windowsHide: true, maxBuffer: 128 * 1024 });
    return { ...basic, ...JSON.parse(stdout) };
  } catch {
    return { ...basic, partial: true };
  }
}
