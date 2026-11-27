import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import ssh2 from "ssh2";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);
const loopback = "127.0.0.1";

async function eventually(fn, description, timeout = 12000) {
  const expires = Date.now() + timeout;
  while (Date.now() < expires) {
    const result = await fn();
    if (result) return result;
    await delay(100);
  }
  assert.fail("Timed out: " + description);
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "exit");
  child.kill();
  await closed;
}

function start(file, env) {
  const child = spawn(process.execPath, [file], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (d) => {
      log = (log + d).slice(-12000);
    });
  return { child, output: () => log };
}

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "nodepulse-test-"));
  const logs = path.join(dir, "logs");
  await mkdir(logs);
  await writeFile(
    path.join(logs, "agent.log"),
    "NodePulse integration fixture\n",
  );
  const password = randomBytes(24).toString("base64url");
  const env = {
    ...process.env,
    NODEPULSE_DATA: path.join(dir, "db"),
    NODEPULSE_LOG_DIR: logs,
    NODEPULSE_PASSWORD: password,
    NODEPULSE_BIND: loopback,
    NODEPULSE_SHELL: "1",
    PORT: "0",
  };
  for (const key of ["NODEPULSE_ORIGIN", "NODEPULSE_CERT", "NODEPULSE_KEY"])
    delete env[key];
  // Run a disposable CLI fixture so tests never operate on the host's Docker daemon.
  const bin = path.join(dir, "bin");
  await mkdir(bin);
  await writeFile(
    path.join(bin, "docker"),
    `#!/bin/sh
case "$1" in
  ps) echo '{"ID":"012345abcdef","Names":"fixture","State":"running","Image":"fixture:1"}';;
  logs) echo "stdout fixture"; echo "stderr fixture" >&2;;
  start|stop|restart) echo "$1 $2";;
  *) exit 2;;
esac
`,
    { mode: 0o700 },
  );
  env.PATH = bin + path.delimiter + env.PATH;
  const agents = [];
  let server, origin, cookie;
  async function boot() {
    server = start("server/main.mjs", env);
    const port = await eventually(() => {
      if (server.child.exitCode !== null) assert.fail(server.output());
      return server.output().match(/listening on 127\.0\.0\.1:(\d+)/)?.[1];
    }, "server startup");
    origin = "http://" + loopback + ":" + port;
    cookie = "";
  }
  async function req(
    url,
    { method = "GET", body, token, headers = {}, admin = true } = {},
  ) {
    const opts = { origin, "content-type": "application/json", ...headers };
    if (admin && cookie) opts.cookie = cookie;
    if (token) opts.authorization = "Bearer " + token;
    return fetch(origin + "/api/" + url, {
      method,
      headers: opts,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  }
  async function json(url, options) {
    const response = await req(url, options);
    assert.ok(
      response.ok,
      url +
        " returned " +
        response.status +
        ": " +
        (!response.ok ? await response.text() : ""),
    );
    return response.json();
  }
  async function login() {
    const response = await req("login", { method: "POST", body: { password } });
    assert.equal(response.status, 200);
    const header = response.headers.get("set-cookie");
    assert.match(header, /HttpOnly/i);
    assert.match(header, /SameSite=Strict/i);
    cookie = header.split(";")[0];
  }
  t.after(async () => {
    await Promise.all(agents.map(stop));
    await stop(server?.child);
    await rm(dir, { recursive: true, force: true });
  });
  await run("npm", ["run", "setup"], { cwd: root, env });
  await boot();
  return {
    env,
    logs,
    password,
    req,
    json,
    login,
    boot,
    stop: () => stop(server.child),
    origin: () => origin,
    headers: () => ({ origin, cookie }),
    agent: (token, endpoint = origin) => {
      const { child } = start("agent/agent.mjs", {
        ...env,
        NODEPULSE_SERVER: endpoint,
        NODEPULSE_TOKEN: token,
      });
      agents.push(child);
      return child;
    },
  };
}

function websocket(url, opts = {}) {
  const ws = new WebSocket(url, opts);
  const messages = [];
  ws.on("message", (data, binary) =>
    messages.push(binary ? data : JSON.parse(data)),
  );
  return {
    ws,
    messages,
    async take(pred) {
      return eventually(() => {
        const i = messages.findIndex(pred);
        return i >= 0 && messages.splice(i, 1)[0];
      }, "WebSocket message");
    },
  };
}
const post = (body) => ({ method: "POST", body });
const patch = (body) => ({ method: "PATCH", body });

test(
  "認証・ノード別REST/WS配信・連続しきい値・再起動後の履歴",
  { timeout: 45000 },
  async (t) => {
    const f = await fixture(t);
    assert.equal((await f.req("nodes")).status, 401);
    assert.equal(
      (await f.req("login", post({ password: "incorrect" }))).status,
      401,
    );
    await f.login();
    assert.equal(
      (
        await f.req("nodes", {
          ...post({ kind: "agent", name: "wrong origin" }),
          headers: { origin: "https://invalid.example" },
        })
      ).status,
      403,
    );
    const a = await f.json("nodes", post({ kind: "agent", name: "送信元A" }));
    const b = await f.json("nodes", post({ kind: "agent", name: "送信元B" }));
    assert.ok(a.token);
    assert.notEqual(a.token, b.token);
    assert.ok(!JSON.stringify(await f.json("nodes")).includes(a.token));
    assert.equal(
      (await f.req("agent/config", { token: "invalid", admin: false })).status,
      401,
    );
    const client = websocket(f.origin().replace(/^http/, "ws") + "/ws/client", {
      headers: f.headers(),
    });
    await once(client.ws, "open");
    t.after(() => client.ws.terminate());
    const base = "nodes/" + a.id;
    await f.json(
      base + "/rule",
      patch({ metric: "cpuPct", threshold: 75, count: 2 }),
    );
    const push = async (value) =>
      f.json("agent/sample", {
        ...post({
          sample: {
            host: "test-a",
            cpuPct: value,
            memUsedBytes: 5,
            memTotalBytes: 10,
          },
        }),
        token: a.token,
        admin: false,
      });
    await push(80);
    assert.equal((await f.json(base + "/events")).length, 0);
    await push(90);
    const notice = await client.take(
      (m) => m.id === a.id && m.sample.cpuPct === 90,
    );
    assert.equal(notice.sample.memPct, 50);
    const ctx = await f.json(base + "/ai-context");
    assert.equal(ctx.activeAlerts.length, 1);
    assert.equal(ctx.trends.cpuPct.delta, 10);
    assert.equal(ctx.trends.cpuPct.changePct, 12.5);
    await f.json(base + "/ack", post({ id: ctx.activeAlerts[0].id }));
    await push(50);
    const events = await f.json(base + "/events");
    assert.ok(events[0].ended);
    assert.equal(events[0].ack, 1);
    const points = await f.json(base + "/history?range=1h");
    assert.deepEqual(
      points.map((p) => p.cpuPct),
      [80, 90, 50],
    );
    assert.deepEqual(await f.json("nodes/" + b.id + "/history"), []);
    assert.equal((await f.json("ai-context")).length, 3);
    const closing = once(client.ws, "close");
    await f.json("logout", post({}));
    await closing;
    assert.equal((await f.req("nodes")).status, 401);
    await f.stop();
    await f.boot();
    await f.login();
    assert.deepEqual(await f.json(base + "/history?range=1h"), points);
    assert.equal((await f.json(base + "/events"))[0].ack, 1);
  },
);

for (const mode of ["WebSocket", "HTTP fallback"]) {
  test(
    "実行中のAgentでモジュール変更・ログ参照・プラグインを確認 / " + mode,
    { timeout: 45000 },
    async (t) => {
      const f = await fixture(t);
      await f.login();
      let endpoint = f.origin(),
        upgradeCount = 0;
      if (mode === "HTTP fallback") {
        const proxy = http.createServer((req, res) => {
          const upstream = http.request(
            new URL(req.url, f.origin()),
            { method: req.method, headers: req.headers },
            (r) => {
              res.writeHead(r.statusCode, r.headers);
              r.pipe(res);
            },
          );
          upstream.on("error", () => res.destroy());
          req.pipe(upstream);
        });
        proxy.on("upgrade", (r, s) => {
          upgradeCount++;
          s.destroy();
        });
        proxy.listen(0, loopback);
        await once(proxy, "listening");
        t.after(() => {
          proxy.closeAllConnections();
          proxy.close();
        });
        endpoint = "http://" + loopback + ":" + proxy.address().port;
      }
      const n = await f.json("nodes", post({ kind: "agent", name: mode })),
        base = "nodes/" + n.id;
      await f.json(base + "/settings", patch({ interval: 2 }));
      await f.json(
        base + "/modules",
        patch({ metrics: false, processes: false, docker: false }),
      );
      await f.json(
        base + "/plugins",
        patch([
          {
            id: "load",
            name: "Load",
            commandKey: "load",
            renderType: "log",
            unit: "",
            intervalSec: 2,
            enabled: true,
          },
        ]),
      );
      f.agent(n.token, endpoint);
      async function latest() {
        return (await f.json("nodes")).find((x) => x.id === n.id).latest;
      }
      const sample = await eventually(async () => {
        const s = await latest();
        return s?.pluginResults?.load && s;
      }, "first real agent sample");
      assert.equal(sample.cpuPct, undefined);
      assert.equal(sample.topProcesses, undefined);
      const act = async (action, arg = "") =>
        f.json(base + "/action", post({ action, arg }));
      assert.match((await act("list")).output, /agent\.log/);
      assert.equal(
        (await act("tail", "agent.log")).output,
        "NodePulse integration fixture\n",
      );
      await f.json(base + "/modules", patch({ files: false, metrics: true }));
      assert.equal(
        (await f.req(base + "/action", post({ action: "list", arg: "" })))
          .status,
        400,
      );
      const updated = await eventually(async () => {
        const s = await latest();
        return Number.isFinite(s?.cpuPct) && s;
      }, "enabled metric collection");
      assert.ok(updated.memTotalBytes > 0);
      if (mode === "HTTP fallback") assert.ok(upgradeCount > 0);
    },
  );
}

test(
  "SSHホスト鍵照合、エージェントレス収集、管理者PTYの入出力と切断",
  { timeout: 45000 },
  async (t) => {
    const f = await fixture(t);
    await f.login();
    const hostKeys = ssh2.utils.generateKeyPairSync("ed25519"),
      userKeys = ssh2.utils.generateKeyPairSync("ed25519");
    const user = ssh2.utils.parseKey(userKeys.public),
      host = ssh2.utils.parseKey(hostKeys.public);
    const clients = new Set();
    let pythonOnly = false;
    const daemon = new ssh2.Server({ hostKeys: [hostKeys.private] }, (c) => {
      clients.add(c);
      c.on("close", () => clients.delete(c)).on("error", () => {});
      c.on("authentication", (ctx) => {
        const valid =
          ctx.username === "monitor" &&
          ctx.method === "publickey" &&
          ctx.key.data.equals(user.getPublicSSH()) &&
          (!ctx.signature || user.verify(ctx.blob, ctx.signature));
        if (valid) ctx.accept();
        else ctx.reject();
      }).on("session", (accept) => {
        const session = accept();
        session
          .on("pty", (accept) => accept())
          .on("window-change", (accept) => accept?.());
        session.on("shell", (accept) => {
          const stream = accept();
          stream.on("data", (data) => stream.write(data));
        });
        session.on("exec", (accept, reject, info) => {
          const nodeCommand = info.command === "node --input-type=module -";
          if (!nodeCommand && info.command !== "python3 -") return reject();
          const stream = accept();
          if (nodeCommand && pythonOnly) {
            stream.resume();
            stream.on("end", () => {
              stream.exit(127);
              stream.end();
            });
            return;
          }
          const p = spawn(
            nodeCommand ? process.execPath : "python3",
            nodeCommand ? ["--input-type=module", "-"] : ["-"],
            { cwd: root, env: f.env },
          );
          stream.pipe(p.stdin);
          p.stdout.pipe(stream, { end: false });
          p.stderr.pipe(stream.stderr, { end: false });
          p.once("close", (code) => {
            stream.exit(code);
            stream.end();
          });
        });
      });
    });
    daemon.listen(0, loopback);
    await once(daemon, "listening");
    t.after(() => {
      for (const c of clients) c.end();
      daemon.close();
    });
    const opts = {
      kind: "ssh",
      name: "ssh fixture",
      host: loopback,
      port: daemon.address().port,
      username: "monitor",
      key: userKeys.private,
      root: f.logs,
      fingerprint:
        "SHA256:" +
        createHash("sha256")
          .update(host.getPublicSSH())
          .digest("base64url")
          .replaceAll("-", "+")
          .replaceAll("_", "/"),
    };
    const n = await f.json("nodes", post(opts)),
      base = "nodes/" + n.id;
    const list = await eventually(async () => {
      const entries = await f.json("nodes");
      return entries.find((e) => e.id === n.id)?.latest && entries;
    }, "SSH metric ingestion");
    assert.equal(list.find((e) => e.id === n.id).shell, true);
    const [{ id: cid }] = list.find((e) => e.id === n.id).latest.containers;
    for (const action of ["start", "stop", "restart"]) {
      const res = await f.json(base + "/action", post({ action, arg: cid }));
      assert.equal(res.output, action + " " + cid);
    }
    const logs = await f.json(
      base + "/action",
      post({ action: "logs", arg: cid }),
    );
    assert.match(logs.output, /stderr fixture/);
    assert.ok(!JSON.stringify(list).includes("PRIVATE KEY"));
    assert.match(
      (
        await f.json(
          base + "/action",
          post({ action: "tail", arg: "agent.log" }),
        )
      ).output,
      /integration fixture/,
    );
    pythonOnly = true;
    const pythonNode = await f.json(
      "nodes",
      post({ ...opts, name: "python-only fixture" }),
    );
    const pythonSample = await eventually(
      async () =>
        (await f.json("nodes")).find((v) => v.id === pythonNode.id)?.latest,
      "SSH Python collector",
    );
    assert.ok(Number.isFinite(pythonSample.cpuPct));
    assert.match(
      (
        await f.json(
          "nodes/" + pythonNode.id + "/action",
          post({ action: "tail", arg: "agent.log" }),
        )
      ).output,
      /integration fixture/,
    );
    const bad = await f.json(
      "nodes",
      post({ ...opts, fingerprint: "SHA256:" + "A".repeat(43) }),
    );
    const rejected = await f.req(
      "nodes/" + bad.id + "/action",
      post({ action: "diagnose", arg: "uptime" }),
    );
    assert.equal(rejected.ok, false);
    const term = websocket(
      f.origin().replace(/^http/, "ws") + "/ws/terminal/" + n.id,
      { headers: f.headers() },
    );
    await once(term.ws, "open");
    t.after(() => term.ws.terminate());
    await term.take((m) => m.ready === true);
    term.ws.send(JSON.stringify({ input: "hello PTY" }));
    assert.equal((await term.take(Buffer.isBuffer)).toString(), "hello PTY");
    const closed = once(term.ws, "close");
    await f.json(base + "/modules", patch({ files: false }));
    await closed;
  },
);
