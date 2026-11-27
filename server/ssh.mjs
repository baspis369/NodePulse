import ssh2 from "ssh2";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
const source = readFileSync(
  new URL("../agent/agent.mjs", import.meta.url),
  "utf8",
);
export async function connect(s) {
  return new Promise((resolve, reject) => {
    const c = new ssh2.Client();
    c.once("ready", () => resolve(c)).on("error", reject);
    c.connect({
      host: s.host,
      port: s.port,
      username: s.username,
      privateKey: s.key,
      readyTimeout: 8000,
      keepaliveInterval: 15000,
      hostVerifier: (raw) => {
        const actual = createHash("sha256")
          .update(raw)
          .digest("base64")
          .replace(/=+$/, "");
        const wanted = s.fingerprint.slice(7);
        return (
          actual.length === wanted.length &&
          timingSafeEqual(Buffer.from(actual), Buffer.from(wanted))
        );
      },
    });
  });
}
const pythonSource = readFileSync(
  new URL("./ssh-collector.py", import.meta.url),
  "utf8",
);
const cache = new Map();
function script(c, command, body) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      c.destroy();
      reject(Error("SSH timeout"));
    }, 18000);
    function finish(fn, v) {
      clearTimeout(timer);
      fn(v);
    }
    c.exec(command, (err, stream) => {
      if (err) return finish(reject, err);
      let output = "";
      stream.on("data", (d) => {
        output += d;
        if (output.length > 1048576) {
          c.destroy();
          finish(reject, Error("応答過大"));
        }
      });
      stream
        .on("error", (e) => finish(reject, e))
        .on("close", (code) => {
          if (code !== 0) {
            const err = Error(
              "SSH先の実行環境・コマンド権限を確認してください",
            );
            err.exitCode = code;
            return finish(reject, err);
          }
          try {
            finish(resolve, JSON.parse(output));
          } catch (e) {
            finish(reject, e);
          }
        });
      stream.end(body);
    });
  });
}
// Commands are fixed. Request arguments travel as data on the SSH channel.
export async function remote(s, config, op) {
  const c = await connect(s);
  try {
    const id = [s.host, s.port, s.username, s.fingerprint].join("|");
    const previous = cache.get(id) || new Map(),
      enabled = config.modules.plugins
        ? config.plugins.filter((p) => p.enabled)
        : [];
    const due = enabled.filter((p) => {
      const saved = previous.get(p.id);
      return !saved || saved.key !== p.commandKey || saved.until <= Date.now();
    });
    const request = {
      config: { ...config, plugins: due },
      op,
      root: s.root || "",
    };
    const payload = Buffer.from(JSON.stringify(request)).toString("base64");
    const nodeBody =
      source +
      `\nconst request=JSON.parse(Buffer.from('${payload}','base64'));process.env.NODEPULSE_LOG_DIR=request.root;
const sample=collector();let answer;if(request.op){answer=await operate(request.op.action,request.op.arg,request.config.modules);}else{
await sample({...request.config,modules:{metrics:request.config.modules.metrics}});await new Promise(r=>setTimeout(r,500));answer=await sample(request.config);}
console.log(JSON.stringify(answer));`;
    let result;
    try {
      result = await script(c, "node --input-type=module -", nodeBody);
    } catch (e) {
      // Retry only when the interpreter itself is missing, never after running an operation.
      if (e.exitCode !== 127) throw e;
      const body =
        pythonSource +
        `\nimport base64\nrequest=json.loads(base64.b64decode('${payload}'))\nprint(json.dumps(operate(request) if request.get('op') else collect(request)))\n`;
      result = await script(c, "python3 -", body);
    }
    if (!op && config.modules.plugins) {
      const updated = new Map();
      for (const p of enabled) {
        const fresh = result.pluginResults?.[p.id];
        const value =
          fresh === undefined
            ? previous.get(p.id)
            : {
                key: p.commandKey,
                until: Date.now() + p.intervalSec * 1000,
                value: fresh,
              };
        if (value) updated.set(p.id, value);
      }
      cache.set(id, updated);
      result.pluginResults = Object.fromEntries(
        [...updated].map(([k, v]) => [k, v.value]),
      );
    }
    return result;
  } finally {
    c.end();
  }
}
