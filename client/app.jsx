import React, { useState, useEffect, useCallback, useRef } from "react";
import { createRoot } from "react-dom/client";
import { api, metrics, fmt, clock, Panel, Graph } from "./core";
import { Operations, Extensions, Guide, AddNode } from "./tools";
import "@fontsource/dm-sans/latin-400.css";
import "@fontsource/plus-jakarta-sans/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "./style.css";

const tabs = [
  ["monitor", "監視", "monitor"],
  ["operate", "操作", "terminal"],
  ["extend", "拡張", "sliders"],
  ["design", "設計・AI", "book"],
];
const shapes = {
  monitor: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  terminal: "m4 5 6 6-6 6 M12 18h8",
  sliders: "M4 6h7m4 0h5 M4 12h2m4 0h10 M4 18h10m4 0h2 M11 3v6m-5 0v6m8 0v6",
  book: "M12 5c-3-2-6-2-10-1v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-4-1-7-1-10 1z M12 5v15",
  plus: "M12 5v14M5 12h14",
  server: "M3 3h18v7H3z M3 14h18v7H3z M6 6.5h1m-1 11h1",
  cpu: "M6 6h12v12H6z M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4",
  memory: "M2 6h20v11H2z M5 17v3m4-3v3m4-3v3m4-3v3 M5 9v5m4-5v5m4-5v5m4-5v5",
  disk: "m5 4-3 11v5h20v-5L19 4z M2 15h20m-5 2.5h2",
  network: "M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4",
  download: "M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4",
  exit: "M10 3H3v18h7m-2-9h13m-5-5 5 5-5 5",
  pulse: "M1 12h5l4-8 5 16 3-8h5",
};
function Icon({ name }) {
  return (
    <svg
      className="ico"
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={shapes[name]} />
    </svg>
  );
}
function Brand() {
  return (
    <div className="brand">
      <img src="/icon.svg" alt="" width="34" height="34" />
      NodePulse
    </div>
  );
}
function isLive(n) {
  return (
    n && Date.now() - n.lastSeen < Math.max(30000, n.config.interval * 3000)
  );
}
const kindName = {
  local: "組み込みホスト",
  agent: "外部 Agent",
  ssh: "SSH ホスト",
};
function Login({ done }) {
  const [err, error] = useState(""),
    [busy, wait] = useState(false);
  return (
    <main className="login">
      <div className="loginbox">
        <Brand />
        <h1>管理者ログイン</h1>
        <p>監視コンソールに接続します。</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const password = new FormData(e.currentTarget).get("password");
            wait(true);
            try {
              await api("login", "POST", { password });
              await done();
            } catch (ex) {
              error(ex.message);
            } finally {
              wait(false);
            }
          }}
        >
          <label>
            管理パスワード
            <input
              name="password"
              aria-label="管理パスワード"
              type="password"
              autoComplete="current-password"
              autoFocus
              required
            />
          </label>
          <button className="primary" disabled={busy}>
            {busy ? "接続中…" : "ログイン"}
          </button>
        </form>
        {err && <p role="alert">{err}</p>}
      </div>
    </main>
  );
}
function Processes({ sample }) {
  const [q, filter] = useState(""),
    [sort, order] = useState("cpu"),
    [show, more] = useState(false);
  const rows = (sample?.topProcesses || [])
    .filter(
      (p) =>
        String(p.name).toLowerCase().includes(q.toLowerCase()) ||
        String(p.pid).includes(q),
    )
    .sort((a, b) => b[sort] - a[sort]);
  return (
    <Panel title="プロセス">
      <div className="controls">
        <input
          aria-label="プロセス検索"
          placeholder="名前・PID で検索"
          value={q}
          onChange={(e) => filter(e.target.value)}
        />
        <select
          aria-label="プロセス並び順"
          value={sort}
          onChange={(e) => order(e.target.value)}
        >
          <option value="cpu">CPU 順</option>
          <option value="mem">メモリ順</option>
        </select>
      </div>
      <table>
        <thead>
          <tr>
            <th>プロセス名</th>
            <th>PID</th>
            <th>CPU</th>
            <th>MEM</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, show ? 100 : 6).map((p) => (
            <tr key={p.pid}>
              <td>{p.name}</td>
              <td>{p.pid}</td>
              <td>{fmt(p.cpu, "%")}</td>
              <td>{fmt(p.mem, "%")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p>該当するプロセスはありません。</p>}
      {rows.length > 6 && (
        <button className="text" onClick={() => more(!show)}>
          {show ? "表示を減らす" : "全 " + rows.length + " 件を表示"}
        </button>
      )}
    </Panel>
  );
}
function Alerts({ node, act }) {
  const [rows, set] = useState([]),
    [v, version] = useState(0),
    [err, error] = useState("");
  useEffect(() => {
    let live = true;
    api("nodes/" + node.id + "/events")
      .then((a) => {
        if (live) {
          set(a);
          error("");
        }
      })
      .catch((e) => {
        if (live) error(e.message);
      });
    return () => {
      live = false;
    };
  }, [node.id, node.lastSeen, v]);
  return (
    <Panel title="アラート">
      {err && <p role="alert">{err}</p>}
      {!rows.length ? (
        <p>記録されたアラートはありません。</p>
      ) : (
        rows.map((r) => (
          <div key={r.id} className="row">
            <div>
              <b>
                {metrics[r.metric]?.[0]}　{fmt(r.value, metrics[r.metric]?.[1])}
              </b>
              <small>
                {clock(r.t)} · {r.ended ? "解消" : "発生中"}
                {r.ack ? " · 確認済み" : ""}
              </small>
            </div>
            {!r.ack && (
              <button
                onClick={() =>
                  act(async () => {
                    await api("nodes/" + node.id + "/ack", "POST", {
                      id: r.id,
                    });
                    version((i) => i + 1);
                  })
                }
              >
                確認済みにする
              </button>
            )}
          </div>
        ))
      )}
    </Panel>
  );
}
const metricIcons = {
  cpuPct: "cpu",
  memPct: "memory",
  diskUsedPct: "disk",
  netRxBps: "network",
  netTxBps: "network",
};
function Monitor({ node, act, refreshVersion }) {
  const [range, setRange] = useState("5m"),
    [metric, setMetric] = useState("cpuPct"),
    [rows, setRows] = useState([]),
    [err, error] = useState("");
  const sample = node.latest,
    m = node.config.modules;
  useEffect(() => {
    let live = true;
    if (m.metrics)
      api("nodes/" + node.id + "/history?range=24h")
        .then((r) => {
          if (live) {
            setRows((prev) => [
              ...r,
              ...prev.filter((p) => p.t > (r.at(-1)?.t ?? 0)),
            ]);
            error("");
          }
        })
        .catch((e) => {
          if (live) error(e.message);
        });
    return () => {
      live = false;
    };
  }, [node.id, m.metrics, refreshVersion]);
  useEffect(() => {
    if (!sample || !m.metrics) return;
    const p = Object.fromEntries(
      ["t", ...Object.keys(metrics)].map((k) => [k, sample[k]]),
    );
    setRows((prev) =>
      p.t > (prev.at(-1)?.t ?? 0)
        ? [...prev.filter((x) => x.t > Date.now() - 864e5), p]
        : prev,
    );
  }, [sample, m.metrics]);
  const services = sample?.services || [];
  return (
    <>
      {m.metrics && (
        <>
          <div className="kpis">
            {Object.entries(metrics).map(([k, [name, u, color]]) => (
              <button
                key={k}
                onClick={() => setMetric(k)}
                className={"kpi " + (metric === k ? "chosen" : "")}
                aria-pressed={metric === k}
                style={{ "--signal": color }}
              >
                <span>
                  <Icon name={metricIcons[k]} />
                  {name}
                </span>
                <strong>{fmt(sample?.[k], u)}</strong>
              </button>
            ))}
          </div>
          <section className="history">
            <div className="row">
              <h2>
                リソース履歴 <small>{metrics[metric][0]}</small>
              </h2>
              <div className="segments">
                {["5m", "1h", "6h", "24h"].map((r) => (
                  <button
                    key={r}
                    aria-pressed={r === range}
                    onClick={() => setRange(r)}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>
            {err && <p role="alert">{err}</p>}
            <Graph
              interval={node.config.interval}
              rows={rows}
              metric={metric}
              range={range}
            />
          </section>
        </>
      )}
      <div className="columns">
        {m.processes && <Processes sample={sample} />}
        <div className="stack">
          <Panel title="ノード情報">
            <dl className="facts">
              {[
                ["接続方式", kindName[node.kind]],
                ["ホスト名", sample?.host],
                ["OS", sample?.os],
                ["アーキテクチャ", sample?.arch],
                [
                  "稼働時間",
                  Number.isFinite(sample?.uptime)
                    ? Math.floor(sample.uptime / 86400) +
                      "日 " +
                      Math.floor((sample.uptime % 86400) / 3600) +
                      "時間"
                    : null,
                ],
                ["収集間隔", node.config.interval + " 秒"],
              ].map(([k, v]) => (
                <React.Fragment key={k}>
                  <dt>{k}</dt>
                  <dd>{v || "—"}</dd>
                </React.Fragment>
              ))}
            </dl>
          </Panel>
          {m.alerts && <Alerts node={node} act={act} />}
        </div>
      </div>
      {m.processes && (
        <Panel title="サービス">
          <details>
            <summary>
              {services.length
                ? services.length + " 件のサービスを表示"
                : "サービスの取得状況"}
            </summary>
            {services.length ? (
              services.map((s) => (
                <div className="row" key={s.name}>
                  <span>{s.name}</span>
                  <code>
                    {s.state} · {s.sub}
                  </code>
                </div>
              ))
            ) : (
              <p>
                {sample?.errors?.some((e) => e.source === "services")
                  ? "systemd の状態を取得できませんでした。"
                  : "計測待ちです。"}
              </p>
            )}
          </details>
        </Panel>
      )}
    </>
  );
}
function App() {
  const [auth, login] = useState("init"),
    [nodes, list] = useState([]),
    [id, select] = useState("local"),
    [tab, go] = useState("monitor"),
    [add, modal] = useState(false),
    [err, error] = useState(""),
    [link, channel] = useState("接続中"),
    [install, guide] = useState(false),
    [offline, off] = useState(!navigator.onLine),
    [refreshVersion, incRefresh] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (auth !== "yes") return;
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [auth]);
  const prompt = useRef(null),
    seq = useRef(0),
    epoch = useRef(0);
  const reload = useCallback(async () => {
    const s = ++seq.current,
      e = epoch.current;
    const r = await api("nodes");
    if (s !== seq.current || e !== epoch.current) return;
    list((prev) =>
      r.map((n) => {
        const last = prev.find((x) => x.id === n.id);
        return last?.lastSeen > n.lastSeen
          ? { ...n, latest: last.latest, lastSeen: last.lastSeen }
          : n;
      }),
    );
    login("yes");
  }, []);
  useEffect(() => {
    const expired = () => {
      epoch.current++;
      login("no");
      list([]);
      modal(false);
      error("");
    };
    window.addEventListener("expired", expired);
    reload().catch((e) => {
      if (!e.message.includes("パスワード")) {
        error(e.message);
        login((a) => (a === "init" ? "unavailable" : a));
      }
    });
    const onNet = () => off(!navigator.onLine),
      p = (e) => {
        e.preventDefault();
        prompt.current = e;
      };
    window.addEventListener("online", onNet);
    window.addEventListener("offline", onNet);
    window.addEventListener("beforeinstallprompt", p);
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    return () => {
      window.removeEventListener("expired", expired);
      window.removeEventListener("online", onNet);
      window.removeEventListener("offline", onNet);
      window.removeEventListener("beforeinstallprompt", p);
    };
  }, [reload]);
  useEffect(() => {
    if (auth !== "yes") return;
    let alive = true,
      ws,
      retry;
    const recover = () =>
      reload().catch(() => {
        if (alive) channel("再接続中");
      });
    const connect = () => {
      if (!alive) return;
      ws = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/ws/client",
      );
      ws.onopen = () => {
        if (alive) {
          channel("リアルタイム");
          recover();
          incRefresh((v) => v + 1);
        }
      };
      ws.onmessage = (e) => {
        if (!alive) return;
        try {
          const m = JSON.parse(e.data);
          if (m.refresh) {
            recover();
            return;
          }
          if (m.sample)
            list((a) =>
              a.map((n) =>
                n.id === m.id && m.sample.t > n.lastSeen
                  ? { ...n, latest: m.sample, lastSeen: m.sample.t }
                  : n,
              ),
            );
        } catch {}
      };
      ws.onclose = () => {
        if (alive) {
          channel("HTTP ポーリング");
          recover();
          retry = setTimeout(connect, 5000);
        }
      };
    };
    connect();
    const timer = setInterval(() => {
      if (ws?.readyState !== 1) {
        recover();
        incRefresh((v) => v + 1);
      }
    }, 10000);
    return () => {
      alive = false;
      clearTimeout(retry);
      clearInterval(timer);
      ws?.close();
    };
  }, [auth, reload]);
  const act = async (fn) => {
    try {
      error("");
      await fn();
      await reload();
    } catch (e) {
      error(e.message);
    }
  };
  const node = nodes.find((n) => n.id === id) || nodes[0];
  const logout = async () => {
    try {
      await api("logout", "POST");
      window.dispatchEvent(new Event("expired"));
    } catch (e) {
      error(e.message);
    }
  };
  const installation = async () => {
    if (prompt.current) {
      await prompt.current.prompt();
      prompt.current = null;
    } else guide(true);
  };
  if (auth === "no")
    return (
      <>
        {offline && <div className="banner">オフライン</div>}
        <Login done={reload} />
      </>
    );
  if (auth !== "yes" || !node)
    return (
      <main className="login">
        <div className="loginbox">
          <Brand />
          <p>
            {offline
              ? "オフラインです。接続を確認してください。"
              : err || "監視サーバーに接続中…"}
          </p>
          <button onClick={() => location.reload()}>再接続</button>
        </div>
      </main>
    );
  return (
    <div className="layout">
      <aside>
        <Brand />
        <nav>
          {tabs.map(([k, l, i]) => (
            <button
              key={k}
              className={tab === k ? "sel" : ""}
              aria-current={tab === k ? "page" : undefined}
              onClick={() => go(k)}
            >
              <Icon name={i} />
              {l}
            </button>
          ))}
        </nav>
        <div className="sidefoot">
          <button onClick={installation}>
            <Icon name="download" />
            端末に追加
          </button>
          <button onClick={logout}>
            <Icon name="exit" />
            ログアウト
          </button>
        </div>
      </aside>
      <main className="workspace">
        <header>
          <span>
            <Icon name="pulse" /> サーバー監視
          </span>
          <span className="state">
            <i className={link === "リアルタイム" && !offline ? "green" : ""} />
            {offline ? "オフライン" : link}
          </span>
        </header>
        <article>
          <div className="heading">
            <h1>
              {
                {
                  monitor: "ノード監視",
                  operate: "操作コンソール",
                  extend: "拡張設定",
                  design: "設計・AI",
                }[tab]
              }
            </h1>
            <button className="primary" onClick={() => modal(true)}>
              <Icon name="plus" />
              ノード登録
            </button>
          </div>
          {(offline || err) && (
            <div className="banner" role="alert">
              {offline ? "オフラインです。最終取得値を表示しています。" : err}
            </div>
          )}
          <div className="nodelist" aria-label="監視対象">
            {nodes.map((n) => (
              <button
                key={n.id}
                className={"node " + (node.id === n.id ? "active" : "")}
                onClick={() => select(n.id)}
                aria-pressed={node.id === n.id}
              >
                <span className="nodeicon">
                  <Icon name="server" />
                </span>
                <span>
                  <b>{n.name}</b>
                  <small>
                    <i className={isLive(n) ? "green" : ""} />
                    {isLive(n)
                      ? "オンライン"
                      : n.lastSeen
                        ? "オフライン"
                        : "接続待ち"}{" "}
                    · {kindName[n.kind]}
                  </small>
                </span>
              </button>
            ))}
          </div>
          <div className="detailtitle">
            <strong>{node.name}</strong>
            <span>最終受信　{clock(node.lastSeen)}</span>
          </div>
          <div key={node.id}>
            {tab === "monitor" ? (
              <Monitor node={node} act={act} refreshVersion={refreshVersion} />
            ) : tab === "operate" ? (
              <Operations node={node} act={act} />
            ) : tab === "extend" ? (
              <Extensions node={node} act={act} />
            ) : (
              <Guide node={node} act={act} />
            )}
          </div>
          <div className="mobile-actions">
            <button onClick={installation}>
              <Icon name="download" />
              端末に追加
            </button>
            <button onClick={logout}>ログアウト</button>
          </div>
        </article>
      </main>
      {add && (
        <AddNode
          close={() => modal(false)}
          reload={() => reload().catch((e) => error(e.message))}
        />
      )}
      {install && (
        <div className="back">
          <div
            className="dialog"
            role="dialog"
            aria-label="端末に追加"
            aria-modal="true"
          >
            <h2>ホーム画面に追加</h2>
            <p>
              iPhone は Safari
              の共有ボタンを開き、「ホーム画面に追加」を選びます。Android
              はブラウザのメニューから「アプリをインストール」を選んでください。
            </p>
            <button onClick={() => guide(false)}>閉じる</button>
          </div>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
