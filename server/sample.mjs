// Copy the protocol fields at the trust boundary. Nodes can only publish telemetry.
export const metricKeys = [
  "cpuPct",
  "diskUsedPct",
  "memPct",
  "netRxBps",
  "netTxBps",
];
export function normalizeSample(input, modules) {
  const invalid = () => {
    throw Object.assign(Error("サンプルの形式が無効です"), { status: 400 });
  };
  if (!input || typeof input !== "object" || typeof input.host !== "string")
    invalid();
  function string(v, max = 256) {
    if (typeof v !== "string") invalid();
    return v.slice(0, max);
  }
  function number(v, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isFinite(v) || v < 0 || v > max) invalid();
    return v;
  }
  const s = { host: string(input.host) };
  for (const k of ["arch", "os"]) if (input[k] != null) s[k] = string(input[k]);
  if (input.uptime != null) s.uptime = number(input.uptime);
  if (modules.metrics) {
    for (const k of [
      "cpuPct",
      "diskUsedPct",
      "memUsedBytes",
      "memTotalBytes",
      "netRxBps",
      "netTxBps",
    ]) {
      s[k] =
        input[k] == null
          ? null
          : number(input[k], k.endsWith("Pct") ? 100 : Number.MAX_SAFE_INTEGER);
    }
    s.memPct =
      s.memTotalBytes && s.memUsedBytes != null
        ? (100 * s.memUsedBytes) / s.memTotalBytes
        : null;
    if (input.loadAvg != null) {
      if (!Array.isArray(input.loadAvg) || input.loadAvg.length !== 3)
        invalid();
      s.loadAvg = input.loadAvg.map((v) => number(v));
    }
  }
  function rows(key, fields, limit) {
    if (input[key] == null) return;
    if (!Array.isArray(input[key]) || input[key].length > limit) invalid();
    s[key] = input[key].map((row) => {
      if (!row || typeof row !== "object") invalid();
      return Object.fromEntries(
        Object.entries(fields).map(([name, parse]) => [name, parse(row[name])]),
      );
    });
  }
  if (modules.processes) {
    rows(
      "topProcesses",
      { pid: number, name: string, cpu: number, mem: number },
      128,
    );
    rows("services", { name: string, state: string, sub: string }, 256);
  }
  if (modules.docker)
    rows(
      "containers",
      { id: string, name: string, state: string, image: string },
      256,
    );
  rows("errors", { source: string, message: string }, 32);
  if (modules.plugins && input.pluginResults != null) {
    if (
      typeof input.pluginResults !== "object" ||
      Array.isArray(input.pluginResults) ||
      Object.keys(input.pluginResults).length > 20
    )
      invalid();
    s.pluginResults = Object.fromEntries(
      Object.entries(input.pluginResults)
        .filter(([k]) => /^[a-z0-9-]{1,64}$/.test(k))
        .map(([k, v]) => [k, string(v, 16384)]),
    );
  }
  return s;
}
