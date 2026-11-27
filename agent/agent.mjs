import os from "node:os";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import path from "node:path";
const run = promisify(execFile);
const onWindows = process.platform === 'win32';
const diagnostics = {
  uptime: ["uptime", []],
  kernel: ["uname", ["-srmo"]],
  filesystem: ["df", ["-hP", "/"]],
  load: ["cat", ["/proc/loadavg"]],
};
export const pluginKeys = ["uptime", "load", "filesystem"];
export const defaultModules = {
  metrics: true,
  processes: true,
  docker: true,
  plugins: true,
  files: true,
  alerts: true,
};
async function command(binary, args) {
  const { stdout, stderr } = await run(binary, args, {
    timeout: 5000,
    maxBuffer: 1024 * 1024,
  });
  return (binary === "docker" && args[0] === "logs" ? stdout + stderr : stdout)
    .trim()
    .slice(-65536);
}
async function net() {
  const lines = (await fs.readFile("/proc/net/dev", "utf8"))
    .split("\n")
    .slice(2);
  return lines.reduce(
    (acc, line) => {
      const [name, data] = line.split(":");
      if (data && name.trim() !== "lo") {
        const v = data.trim().split(/\s+/);
        acc[0] += Number(v[0]);
        acc[1] += Number(v[8]);
      }
      return acc;
    },
    [0, 0],
  );
}
export function collector() {
  let prev;
  const pluginCache = new Map();
  return async function collect({
    modules = defaultModules,
    plugins = [],
  } = {}) {
    const sample = {
      host: os.hostname(),
      os: os.type() + " " + os.release(),
      arch: os.arch(),
      uptime: os.uptime(),
      errors: [],
    };
    const tasks = [];
    const field = (name, fn) =>
      tasks.push(
        Promise.resolve()
          .then(fn)
          .then((v) => (sample[name] = v))
          .catch((e) =>
            sample.errors.push({
              source: name,
              message:
                e.code === "ENOENT" ? "未導入" : String(e.code || "取得失敗"),
            }),
          ),
      );
    if (modules.metrics) {
      const cpus = os.cpus(),
        idle = cpus.reduce((n, c) => n + c.times.idle, 0),
        total = cpus.reduce(
          (n, c) => n + Object.values(c.times).reduce((a, b) => a + b, 0),
          0,
        );
      const now = performance.now(),
        traffic = onWindows ? null : await net().catch(() => null);
      const rate = (i) =>
        prev?.traffic && traffic && traffic[i] >= prev.traffic[i]
          ? ((traffic[i] - prev.traffic[i]) * 1000) /
            Math.max(1, now - prev.now)
          : null;
      Object.assign(sample, {
        cpuPct:
          prev && total > prev.total
            ? 100 * (1 - (idle - prev.idle) / (total - prev.total))
            : null,
        loadAvg: onWindows ? null : os.loadavg(),
        memTotalBytes: os.totalmem(),
        memUsedBytes: os.totalmem() - os.freemem(),
        netRxBps: rate(0),
        netTxBps: rate(1),
      });
      prev = { idle, total, traffic, now };
      field("diskUsedPct", async () => {
        const s = await fs.statfs(onWindows ? path.parse(process.cwd()).root : "/");
        return (100 * (s.blocks - s.bfree)) / s.blocks;
      });
    } else prev = null;
    if (modules.processes && !onWindows) {
      field("topProcesses", async () =>
        (await command("ps", ["-eo", "pid=,pcpu=,pmem=,comm=", "--sort=-pcpu"]))
          .split("\n")
          .slice(0, 100)
          .flatMap((l) => {
            const m = l.trim().match(/^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/);
            return m
              ? [{ pid: +m[1], cpu: +m[2], mem: +m[3], name: m[4] }]
              : [];
          }),
      );
      field("services", async () =>
        (
          await command("systemctl", [
            "list-units",
            "--type=service",
            "--all",
            "--plain",
            "--no-legend",
            "--no-pager",
          ])
        )
          .split("\n")
          .filter(Boolean)
          .slice(0, 150)
          .map((l) => {
            const [name, , state, sub] = l.trim().split(/\s+/);
            return { name, state, sub };
          }),
      );
    }
    if (modules.docker)
      field("containers", async () =>
        (await command("docker", ["ps", "-a", "--format", "{{json .}}"]))
          .split("\n")
          .filter(Boolean)
          .slice(0, 150)
          .map((l) => {
            const v = JSON.parse(l);
            return { id: v.ID, name: v.Names, state: v.State, image: v.Image };
          }),
      );
    if (modules.plugins)
      field("pluginResults", async () => {
        const out = {};
        for (const p of plugins.filter(
          (p) => p.enabled && pluginKeys.includes(p.commandKey),
        )) {
          let cached = pluginCache.get(p.id);
          if (
            !cached ||
            cached.until <= Date.now() ||
            cached.key !== p.commandKey
          ) {
            const value = await command(...diagnostics[p.commandKey]).catch(
              () => "取得失敗",
            );
            cached = {
              key: p.commandKey,
              until: Date.now() + p.intervalSec * 1000,
              value,
            };
            pluginCache.set(p.id, cached);
          }
          out[p.id] = cached.value;
        }
        return out;
      });
    await Promise.all(tasks);
    return sample;
  };
}
export async function operate(action, arg, modules) {
  if (action === "diagnose" && modules.files && Object.hasOwn(diagnostics, arg))
    return command(...diagnostics[arg]);
  if (action === "tail" && modules.files) {
    const root = process.env.NODEPULSE_LOG_DIR;
    if (!root) throw Error("ログディレクトリが未設定です");
    // Flat filenames and O_NOFOLLOW prevent symlink traversal at open time.
    if (
      typeof arg !== "string" ||
      !/^([a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,126})$/.test(arg)
    )
      throw Error("ファイル名が無効です");
    const file = await fs.open(
      path.join(root, arg),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const s = await file.stat();
      if (!s.isFile()) throw Error("通常ファイルのみ指定できます");
      const buf = Buffer.alloc(Math.min(s.size, 32768));
      const { bytesRead } = await file.read(
        buf,
        0,
        buf.length,
        Math.max(0, s.size - buf.length),
      );
      return buf.subarray(0, bytesRead).toString();
    } finally {
      await file.close();
    }
  }
  if (action === "list" && modules.files && process.env.NODEPULSE_LOG_DIR)
    return (
      await fs.readdir(process.env.NODEPULSE_LOG_DIR, { withFileTypes: true })
    )
      .filter((x) => x.isFile())
      .map((x) => x.name)
      .slice(0, 500)
      .join("\n");
  if (
    modules.docker &&
    ["start", "stop", "restart", "logs"].includes(action) &&
    /^[0-9a-f]{12,64}$/.test(arg)
  )
    return command(
      "docker",
      action === "logs" ? ["logs", "--tail", "100", arg] : [action, arg],
    );
  throw Error("未許可または無効な操作です");
}
async function agent() {
  const base = new URL(process.env.NODEPULSE_SERVER),
    token = process.env.NODEPULSE_TOKEN;
  if (
    !token ||
    !(
      base.protocol === "https:" ||
      (base.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))
    )
  )
    throw Error("HTTPS URL とノードトークンが必要です");
  const collect = collector(),
    headers = {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    };
  async function api(endpoint, data) {
    const r = await fetch(new URL(endpoint, base), {
      method: data ? "POST" : "GET",
      headers,
      redirect: "error",
      body: data && JSON.stringify(data),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Error("HTTP " + r.status);
    return r.json();
  }
  let ws,
    authenticated = false,
    lastReply = 0,
    config = { modules: defaultModules, plugins: [], interval: 10 },
    lastAttempt = 0;
  async function job(j, reply) {
    let result;
    try {
      result = {
        id: j.id,
        output: await operate(j.action, j.arg, config.modules),
      };
    } catch (e) {
      result = { id: j.id, error: String(e.message).slice(0, 512) };
    }
    await reply(result);
  }
  while (true) {
    try {
      if (
        ws?.readyState === 1 &&
        Date.now() - lastReply > Math.max(config.interval * 3000, 45000)
      ) {
        ws.close();
        authenticated = false;
      }
      if ((!ws || ws.readyState === 3) && Date.now() - lastAttempt > 30000) {
        lastAttempt = Date.now();
        const url = new URL("/ws/agent", base);
        url.protocol = base.protocol === "https:" ? "wss:" : "ws:";
        const sock = new WebSocket(url);
        ws = sock;
        authenticated = false;
        lastReply = Date.now();
        sock.onopen = () => sock.send(JSON.stringify({ token }));
        sock.onerror = () => {};
        sock.onmessage = async ({ data }) => {
          try {
            const m = JSON.parse(data);
            lastReply = Date.now();
            if (m.config) {
              config = m.config;
              authenticated = true;
            }
            if (m.job) await job(m.job, (r) => api("/api/agent/result", r));
          } catch (e) {
            console.error(e.message);
          }
        };
      }
      if (ws?.readyState === 1 && authenticated)
        ws.send(JSON.stringify({ sample: await collect(config) }));
      else {
        config = await api("/api/agent/config");
        const response = await api("/api/agent/sample", {
          sample: await collect(config),
        });
        for (const j of response.jobs)
          await job(j, (r) => api("/api/agent/result", r));
      }
    } catch (e) {
      console.error("NodePulse:", e.message);
    }
    await new Promise((r) =>
      setTimeout(r, Math.max(2, config.interval) * 1000),
    );
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
)
  agent().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
