import express from "express";
import { WebSocketServer } from "ws";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  all,
  one,
  run,
  db,
  hash,
  seal,
  unseal,
  initial,
  verify,
} from "./store.mjs";
import {
  collector,
  operate,
  defaultModules,
  pluginKeys,
} from "../agent/agent.mjs";
import { normalizeSample, metricKeys } from "./sample.mjs";
import { remote, connect } from "./ssh.mjs";
const root = fileURLToPath(new URL("../", import.meta.url)),
  app = express();
if (!one("SELECT k FROM settings WHERE k='password'"))
  throw Error("最初に npm run setup を実行してください");
const tls = !!process.env.NODEPULSE_CERT,
  site = process.env.NODEPULSE_ORIGIN;
const host = process.env.NODEPULSE_BIND || "127.0.0.1";
if (host !== "127.0.0.1" && host !== "::1" && !tls)
  throw Error("LAN待受にはTLS証明書を指定してください");
if (site && new URL(site).protocol !== "https:")
  throw Error("公開OriginはHTTPSで指定してください");
const server = tls
  ? https.createServer(
      {
        cert: fs.readFileSync(process.env.NODEPULSE_CERT),
        key: fs.readFileSync(process.env.NODEPULSE_KEY),
        minVersion: "TLSv1.3",
      },
      app,
    )
  : http.createServer(app);
const secure = tls || !!site,
  sessions = new Map(),
  attempts = new Map(),
  viewers = new Set(),
  agents = new Map(),
  jobs = new Map();
const wsServer = new WebSocketServer({
  noServer: true,
  maxPayload: 512 * 1024,
});
const cfg = (n) => JSON.parse(n.config),
  node = (id) => one("SELECT * FROM nodes WHERE id=?", id);
const requireValue = (ok, msg = "入力を確認してください") => {
  if (!ok) throw Object.assign(Error(msg), { status: 400 });
};
const audit = (id, act, status) =>
  run(
    "INSERT INTO audit(node,t,action,status) VALUES(?,?,?,?)",
    id,
    Date.now(),
    act,
    status,
  );
const allowedOrigin = (r) =>
  r.headers.origin ===
  (site || (tls ? "https://" : "http://") + r.headers.host);
const session = (r) => {
  const key = (r.headers.cookie || "").match(
    /(?:^|;\s*)np=([a-f0-9]{64})(?:;|$)/,
  )?.[1];
  return sessions.get(key) > Date.now() ? key : null;
};
const cookie = { httpOnly: true, sameSite: "strict", secure, path: "/" };
const send = (s, m) => {
  if (s.readyState === 1) {
    if (s.bufferedAmount > 2e6) s.terminate();
    else s.send(JSON.stringify(m));
  }
};
const broadcast = (m) => {
  for (const v of viewers) send(v, m);
};
const latest = (id) => {
  const r = one(
    "SELECT t,data FROM samples WHERE node=? ORDER BY t DESC LIMIT 1",
    id,
  );
  return r ? { ...JSON.parse(r.data), t: r.t } : null;
};
const listing = () =>
  all("SELECT id,name,kind,config,lastSeen FROM nodes ORDER BY rowid").map(
    (n) => ({
      ...n,
      config: cfg(n),
      shell: n.kind === "ssh" && process.env.NODEPULSE_SHELL === "1",
      latest: latest(n.id),
    }),
  );
function ingest(n, input) {
  const t = Math.max(Date.now(), n.lastSeen + 1),
    conf = cfg(n),
    r = conf.rule;
  const s = normalizeSample(input, conf.modules);
  db.exec("BEGIN");
  try {
    run("INSERT INTO samples VALUES(?,?,?)", n.id, t, JSON.stringify(s));
    run("UPDATE nodes SET lastSeen=? WHERE id=?", t, n.id);
    const previous =
      n.lastSeen && t - n.lastSeen <= Math.max(30000, conf.interval * 3000)
        ? one("SELECT n FROM streaks WHERE node=?", n.id)?.n || 0
        : 0;
    const hit =
      conf.modules.alerts &&
      Number.isFinite(s[r.metric]) &&
      s[r.metric] >= r.threshold;
    const count = hit ? Math.min(previous + 1, r.count) : 0;
    run("INSERT OR REPLACE INTO streaks VALUES(?,?)", n.id, count);
    const active = one(
      "SELECT id FROM events WHERE node=? AND ended IS NULL",
      n.id,
    );
    if (!hit) {
      if (active) run("UPDATE events SET ended=? WHERE id=?", t, active.id);
    } else if (!active) {
      if (count >= r.count)
        run(
          "INSERT INTO events(node,t,metric,value) VALUES(?,?,?,?)",
          n.id,
          t,
          r.metric,
          s[r.metric],
        );
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  broadcast({ id: n.id, sample: { ...s, t } });
}
const graphColumns = metricKeys
  .map((k) => `json_extract(data,'$.${k}') AS ${k}`)
  .join(",");
function history(id, ms) {
  return all(
    "SELECT t," +
      graphColumns +
      " FROM samples WHERE node=? AND t>=? ORDER BY t",
    id,
    Date.now() - ms,
  );
}
function ai(id) {
  const current = latest(id),
    points = history(id, 3600000),
    trends = {};
  for (const k of metricKeys) {
    const a = points.filter((p) => Number.isFinite(p[k]));
    trends[k] =
      a.length < 2
        ? null
        : {
            delta: a.at(-1)[k] - a[0][k],
            changePct: a[0][k] ? (a.at(-1)[k] / a[0][k] - 1) * 100 : null,
          };
  }
  return {
    node: id,
    current,
    trends,
    points: points.length,
    activeAlerts: all(
      "SELECT * FROM events WHERE node=? AND ended IS NULL",
      id,
    ),
    recentErrors: all(
      "SELECT t,action,status FROM audit WHERE node=? AND status='error' ORDER BY t DESC LIMIT 10",
      id,
    ),
    collectorErrors: current?.errors || [],
  };
}
app.disable("x-powered-by");
app.use((req, res, next) => {
  res
    .set("X-Content-Type-Options", "nosniff")
    .set("Referrer-Policy", "no-referrer")
    .set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'",
    );
  if (req.path.startsWith("/api")) res.set("Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "512kb" }));
app.post("/api/login", (r, res) => {
  requireValue(allowedOrigin(r), "Originを確認してください");
  const ip = r.socket.remoteAddress;
  const failures = (attempts.get(ip) || []).filter(
    (t) => t > Date.now() - 60000,
  );
  if (failures.length >= 10) return res.sendStatus(429);
  if (!verify(r.body?.password)) {
    attempts.set(ip, [...failures, Date.now()]);
    return res.sendStatus(401);
  }
  const key = randomBytes(32).toString("hex");
  sessions.set(key, Date.now() + 8 * 3600000);
  res.cookie("np", key, { ...cookie, maxAge: 8 * 3600000 }).json({ ok: true });
});
const authenticateAgent = (token) =>
  typeof token === "string"
    ? one("SELECT * FROM nodes WHERE hash=? AND kind='agent'", hash(token))
    : null;
app.use("/api/agent", (r, res, next) => {
  r.node = authenticateAgent(
    (r.headers.authorization || "").replace(/^Bearer /, ""),
  );
  if (!r.node) return res.sendStatus(401);
  next();
});
app.get("/api/agent/config", (r, res) => res.json(cfg(r.node)));
app.post("/api/agent/sample", (r, res) => {
  ingest(r.node, r.body.sample);
  const queued = [];
  for (const j of jobs.values())
    if (j.node === r.node.id && !j.sent) {
      j.sent = true;
      queued.push(j.payload);
    }
  res.json({ jobs: queued });
});
app.post("/api/agent/result", (r, res) => {
  const j = jobs.get(r.body.id);
  if (j?.node !== r.node.id) return res.sendStatus(404);
  r.body.error
    ? j.reject(Error(String(r.body.error)))
    : j.resolve(String(r.body.output));
  res.json({ ok: true });
});
app.use("/api", (r, res, next) => {
  if (!session(r)) return res.sendStatus(401);
  if (!["GET", "HEAD"].includes(r.method) && !allowedOrigin(r))
    return res.sendStatus(403);
  next();
});
app.post("/api/logout", (r, res) => {
  const key = session(r);
  sessions.delete(key);
  for (const v of viewers) if (v.key === key) v.close();
  res.clearCookie("np", cookie).json({ ok: true });
});
app.get("/api/nodes", (r, res) => res.json(listing()));
app.get("/api/agent-code", (r, res) =>
  res.type("text/plain").sendFile(path.join(root, "agent/agent.mjs")),
);
app.post("/api/nodes", (r, res) => {
  const {
    name,
    kind,
    host,
    username,
    key,
    fingerprint,
    port = 22,
    root: logRoot,
  } = r.body;
  requireValue(
    typeof name === "string" &&
      name.trim().length &&
      name.length <= 80 &&
      ["agent", "ssh"].includes(kind),
  );
  let secret = null,
    token = null;
  if (kind === "ssh") {
    requireValue(
      typeof host === "string" &&
        host.length <= 255 &&
        typeof username === "string" &&
        typeof key === "string" &&
        key.length < 32768 &&
        /^SHA256:[\w+/]{43}$/.test(fingerprint) &&
        Number.isInteger(port) &&
        port > 0 &&
        port <= 65535,
    );
    secret = seal({ host, port, username, key, fingerprint, root: logRoot });
  } else token = randomBytes(32).toString("base64url");
  const id = randomUUID();
  run(
    "INSERT INTO nodes(id,name,kind,hash,secret,config) VALUES(?,?,?,?,?,?)",
    id,
    name,
    kind,
    token ? hash(token) : null,
    secret,
    JSON.stringify(initial()),
  );
  broadcast({ refresh: true });
  res.status(201).json({ id, token });
});
app.param("id", (r, res, next, id) => {
  r.node = node(id);
  if (!r.node) return res.sendStatus(404);
  next();
});
app.get("/api/nodes/:id/history", (r, res) => {
  const ranges = {
    "5m": 300000,
    "1h": 3600000,
    "6h": 21600000,
    "24h": 86400000,
  };
  const range = r.query.range || "24h";
  requireValue(Object.hasOwn(ranges, range));
  res.json(history(r.node.id, ranges[range]));
});
app.get("/api/nodes/:id/ai-context", (r, res) => res.json(ai(r.node.id)));
app.get("/api/ai-context", (r, res) =>
  res.json(listing().map((n) => ai(n.id))),
);
app.get("/api/nodes/:id/events", (r, res) =>
  res.json(
    all(
      "SELECT * FROM events WHERE node=? ORDER BY t DESC LIMIT 50",
      r.node.id,
    ),
  ),
);
app.post("/api/nodes/:id/ack", (r, res) => {
  run("UPDATE events SET ack=1 WHERE node=? AND id=?", r.node.id, r.body.id);
  res.json({ ok: true });
});
app.patch("/api/nodes/:id/:section", (r, res) => {
  const c = cfg(r.node),
    b = r.body;
  requireValue(b && typeof b === "object");
  switch (r.params.section) {
    case "modules":
      for (const [k, v] of Object.entries(b)) {
        requireValue(
          Object.hasOwn(defaultModules, k) && typeof v === "boolean",
        );
        c.modules[k] = v;
      }
      break;
    case "settings":
      requireValue(
        Number.isInteger(b.interval) && b.interval >= 2 && b.interval <= 300,
      );
      c.interval = b.interval;
      break;
    case "rule":
      requireValue(
        metricKeys.includes(b.metric) &&
          Number.isFinite(b.threshold) &&
          b.threshold >= 0 &&
          Number.isInteger(b.count) &&
          b.count >= 1 &&
          b.count <= 30,
      );
      c.rule = { metric: b.metric, count: b.count, threshold: b.threshold };
      break;
    case "plugins":
      requireValue(Array.isArray(b) && b.length <= 20);
      c.plugins = b.map((p) => {
        requireValue(
          typeof p.id === "string" &&
            /^[a-z0-9-]{1,64}$/.test(p.id) &&
            typeof p.name === "string" &&
            p.name.length < 80 &&
            pluginKeys.includes(p.commandKey) &&
            Number.isInteger(p.intervalSec) &&
            p.intervalSec >= 2 &&
            p.intervalSec <= 86400 &&
            ["log", "table", "kpi"].includes(p.renderType) &&
            typeof p.enabled === "boolean" &&
            typeof p.unit === "string" &&
            p.unit.length <= 16,
        );
        return p;
      });
      break;
    default:
      return res.sendStatus(404);
  }
  run("UPDATE nodes SET config=? WHERE id=?", JSON.stringify(c), r.node.id);
  if (!c.modules.alerts || !c.modules.metrics || r.params.section === "rule") {
    run("DELETE FROM streaks WHERE node=?", r.node.id);
    run(
      "UPDATE events SET ended=? WHERE node=? AND ended IS NULL",
      Date.now(),
      r.node.id,
    );
  }
  if (agents.has(r.node.id)) send(agents.get(r.node.id), { config: c });
  broadcast({ refresh: true });
  res.json(c);
});
app.post("/api/nodes/:id/action", async (r, res) => {
  const n = r.node,
    c = cfg(n),
    { action, arg = "" } = r.body;
  requireValue(
    typeof arg === "string" &&
      arg.length <= 127 &&
      ((c.modules.files && ["list", "tail", "diagnose"].includes(action)) ||
        (c.modules.docker &&
          ["start", "stop", "restart", "logs"].includes(action))),
  );
  const id = randomUUID();
  audit(n.id, action, "requested");
  try {
    let output;
    if (n.kind === "local") output = await operate(action, arg, c.modules);
    else if (n.kind === "ssh")
      output = await remote(unseal(n.secret), c, { action, arg });
    else {
      requireValue(
        n.lastSeen > Date.now() - Math.max(30000, c.interval * 3000),
        "Agentはオフラインです",
      );
      output = await new Promise((resolve, reject) => {
        const payload = { id, action, arg },
          socket = agents.get(n.id);
        const timer = setTimeout(
          () => reject(Error("応答タイムアウト。実行状態を確認してください")),
          c.interval * 1000 + 12000,
        );
        const finish = (fn) => (v) => {
          clearTimeout(timer);
          fn(v);
        };
        jobs.set(id, {
          node: n.id,
          payload,
          sent: !!socket,
          resolve: finish(resolve),
          reject: finish(reject),
        });
        if (socket) send(socket, { job: payload });
      });
    }
    audit(n.id, action, "ok");
    res.json({ output });
  } catch (e) {
    audit(n.id, action, "error");
    throw e;
  } finally {
    jobs.delete(id);
  }
});
app.use("/api", (r, res) => res.sendStatus(404));
app.use(express.static(path.join(root, "dist")));
app.use((e, r, res, next) => {
  res.status(e.status || 400).json({ error: String(e.message).slice(0, 300) });
});
server.on("upgrade", (r, s, head) => {
  const terminal = r.url.match(/^\/ws\/terminal\/([a-z0-9-]+)$/);
  if (terminal) {
    const n = node(terminal[1]),
      key = session(r);
    if (
      process.env.NODEPULSE_SHELL !== "1" ||
      !key ||
      !allowedOrigin(r) ||
      n?.kind !== "ssh" ||
      !cfg(n).modules.files
    )
      return s.destroy();
    return wsServer.handleUpgrade(r, s, head, (ws) => {
      let connection,
        stream,
        last = Date.now();
      audit(n.id, "shell", "open");
      const timer = setInterval(() => {
        if (
          !sessions.has(key) ||
          sessions.get(key) <= Date.now() ||
          Date.now() - last > 300000 ||
          !cfg(node(n.id)).modules.files
        )
          ws.close();
      }, 1000);
      ws.on("close", () => {
        clearInterval(timer);
        connection?.end();
        audit(n.id, "shell", "close");
      });
      ws.on("error", () => {});
      connect(unseal(n.secret))
        .then((c) => {
          connection = c;
          if (ws.readyState !== 1) return c.end();
          c.on("error", () => ws.close()).on("close", () => ws.close());
          c.shell({ term: "xterm-256color" }, (err, ch) => {
            if (err) return ws.close();
            stream = ch;
            ch.on("data", (d) => ws.readyState === 1 && ws.send(d)).on(
              "close",
              () => ws.close(),
            );
            send(ws, { ready: true });
          });
        })
        .catch(() => ws.close(1011, "SSH connection failed"));
      ws.on("message", (raw) => {
        try {
          const m = JSON.parse(raw);
          last = Date.now();
          if (typeof m.input === "string") stream?.write(m.input);
          if (Number.isInteger(m.cols) && Number.isInteger(m.rows))
            stream?.setWindow(
              Math.max(2, Math.min(200, m.rows)),
              Math.max(2, Math.min(500, m.cols)),
              0,
              0,
            );
        } catch {
          ws.close();
        }
      });
    });
  }
  const isAgent = r.url === "/ws/agent";
  if (!isAgent && (r.url !== "/ws/client" || !allowedOrigin(r) || !session(r)))
    return s.destroy();
  wsServer.handleUpgrade(r, s, head, (ws) => {
    ws.alive = true;
    ws.on("pong", () => {
      ws.alive = true;
    });
    if (!isAgent) {
      ws.key = session(r);
      viewers.add(ws);
      ws.on("close", () => viewers.delete(ws));
      ws.on("error", () => {});
      return;
    }
    let id;
    const timeout = setTimeout(() => ws.close(), 5000);
    ws.on("error", () => {});
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(raw);
        if (!id) {
          const n = authenticateAgent(m.token);
          if (!n) return ws.close(1008);
          clearTimeout(timeout);
          id = n.id;
          agents.get(id)?.close();
          agents.set(id, ws);
          send(ws, { config: cfg(n) });
        } else if (agents.get(id) === ws) {
          ingest(node(id), m.sample);
          send(ws, { received: true });
        }
      } catch {
        ws.close(1008);
      }
    });
    ws.on("close", () => {
      clearTimeout(timeout);
      if (agents.get(id) === ws) agents.delete(id);
    });
  });
});
setInterval(() => {
  for (const ws of wsServer.clients) {
    if (ws.alive === undefined) continue;
    if (!ws.alive) {
      ws.terminate();
      continue;
    }
    ws.alive = false;
    ws.ping();
  }
}, 30000);
const collect = collector(),
  busy = new Set(),
  next = new Map();
async function tick() {
  for (const n of all("SELECT * FROM nodes WHERE kind!='agent'")) {
    if (busy.has(n.id) || (next.get(n.id) || 0) > Date.now()) continue;
    busy.add(n.id);
    next.set(n.id, Date.now() + cfg(n).interval * 1000);
    (async () => {
      try {
        const s =
          n.kind === "local"
            ? await collect(cfg(n))
            : await remote(unseal(n.secret), cfg(n));
        ingest(node(n.id), s);
      } catch {
        audit(n.id, "collect", "error");
      } finally {
        busy.delete(n.id);
      }
    })();
  }
}
function prune() {
  const limit = Date.now() - 7 * 86400000;
  for (const table of ["samples", "audit"])
    run("DELETE FROM " + table + " WHERE t<?", limit);
  run("DELETE FROM events WHERE ended IS NOT NULL AND ended<?", limit);
}
setInterval(tick, 1000);
setInterval(prune, 3600000);
prune();
tick();
setInterval(() => {
  for (const [key, expires] of sessions)
    if (expires <= Date.now()) sessions.delete(key);
  for (const v of viewers) if (!sessions.has(v.key)) v.close();
}, 10000);
server.listen(Number(process.env.PORT || 3000), host, () =>
  console.log("NodePulse listening on " + host + ":" + server.address().port),
);
