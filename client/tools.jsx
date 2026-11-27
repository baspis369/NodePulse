import React, { useState, useEffect } from "react";
import { api, Panel, Form, labels, metrics, clock } from "./core";
const Shell = React.lazy(() =>
  import("./terminal").then((m) => ({ default: m.Shell })),
);
export function Operations({ node, act }) {
  const [out, set] = useState(""),
    [filename, file] = useState(""),
    [follow, watch] = useState(false),
    [shell, open] = useState(false),
    [busy, setBusy] = useState(false);
  const url = "nodes/" + node.id + "/action",
    m = node.config.modules;
  const action = async (a, arg) => {
    setBusy(true);
    try {
      set((await api(url, "POST", { action: a, arg })).output || "完了");
    } catch (e) {
      set(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!follow || !filename || !m.files) return;
    let gone = false,
      t;
    const poll = async () => {
      try {
        const r = await api(url, "POST", { action: "tail", arg: filename });
        if (!gone) set(r.output);
      } catch (e) {
        if (!gone) {
          set(e.message);
          watch(false);
        }
        return;
      }
      if (!gone) t = setTimeout(poll, 4000);
    };
    poll();
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [follow, filename, url, m.files]);
  return (
    <>
      {m.files && (
        <Panel title="診断コンソール">
          <div className="actions">
            {Object.entries({
              uptime: "稼働時間",
              kernel: "カーネル",
              filesystem: "空き容量",
              load: "システム負荷",
            }).map(([k, v]) => (
              <button
                disabled={busy}
                key={k}
                onClick={() => action("diagnose", k)}
              >
                {v}
              </button>
            ))}
          </div>
          <h3>ログファイル</h3>
          <button disabled={busy} onClick={() => action("list", "")}>
            ファイル一覧
          </button>{" "}
          <input
            placeholder="ログファイル名"
            value={filename}
            onChange={(e) => {
              watch(false);
              file(e.target.value);
            }}
          />{" "}
          <button
            disabled={busy || !filename}
            onClick={() => action("tail", filename)}
          >
            末尾を表示
          </button>{" "}
          <button disabled={!filename} onClick={() => watch(!follow)}>
            {follow ? "追跡停止" : "追跡開始"}
          </button>
          {node.shell && (
            <>
              <h3>SSH 対話シェル</h3>
              <button onClick={() => open(!shell)}>
                {shell ? "切断" : "接続"}
              </button>
              {shell && (
                <React.Suspense fallback={<p>端末を準備中…</p>}>
                  <Shell id={node.id} />
                </React.Suspense>
              )}
            </>
          )}
        </Panel>
      )}
      {m.docker && (
        <Panel title="Docker コンテナ">
          {node.latest?.containers?.length ? (
            node.latest.containers.map((c) => (
              <div className="row" key={c.id}>
                <div>
                  <b>{c.name}</b>
                  <small>
                    {c.image} · {c.state}
                  </small>
                </div>
                <div className="actions">
                  {["start", "stop", "restart", "logs"].map((s) => (
                    <button
                      key={s}
                      disabled={busy}
                      onClick={() => {
                        if (
                          s === "logs" ||
                          confirm(c.name + " を " + s + " しますか？")
                        )
                          action(s, c.id);
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <p>
              {node.latest?.errors?.some((e) => e.source === "containers")
                ? "Docker の導入状態・アクセス権を確認してください。"
                : "表示できるコンテナはありません。"}
            </p>
          )}
        </Panel>
      )}
      {out && (
        <Panel title="実行結果">
          <pre>{out}</pre>
        </Panel>
      )}
      {!m.docker && !m.files && (
        <p>「拡張」で操作モジュールを有効にしてください。</p>
      )}
    </>
  );
}
export function Extensions({ node, act }) {
  const c = node.config,
    patch = (s, b) => act(() => api("nodes/" + node.id + "/" + s, "PATCH", b));
  return (
    <>
      <Panel title="収集モジュール">
        <div className="toggles">
          {Object.entries(labels).map(([k, l]) => (
            <label className="row" key={k}>
              {l}
              <input
                type="checkbox"
                checked={c.modules[k]}
                onChange={(e) => patch("modules", { [k]: e.target.checked })}
              />
            </label>
          ))}
        </div>
        <Form submit={(d) => patch("settings", { interval: +d.interval })}>
          <label>
            収集間隔（秒）
            <input
              type="number"
              name="interval"
              min="2"
              max="300"
              defaultValue={c.interval}
              required
            />
          </label>
          <button>間隔を保存</button>
        </Form>
      </Panel>
      {c.modules.alerts && (
        <Panel title="しきい値ルール">
          <Form
            submit={(d) =>
              patch("rule", {
                metric: d.metric,
                threshold: +d.threshold,
                count: +d.count,
              })
            }
          >
            <select name="metric" defaultValue={c.rule.metric}>
              {Object.entries(metrics).map(([k, [l, u]]) => (
                <option value={k} key={k}>
                  {l} ({u})
                </option>
              ))}
            </select>
            <label>
              以上
              <input
                name="threshold"
                type="number"
                min="0"
                step="any"
                defaultValue={c.rule.threshold}
                required
              />
            </label>
            <label>
              連続回数
              <input
                name="count"
                type="number"
                min="1"
                max="30"
                defaultValue={c.rule.count}
                required
              />
            </label>
            <button>ルールを保存</button>
          </Form>
        </Panel>
      )}
      {c.modules.plugins && (
        <Panel title="カスタムプラグイン">
          {c.plugins.map((p) => (
            <div key={p.id}>
              <div className="row">
                <b>{p.name}</b>
                <label>
                  <input
                    type="checkbox"
                    checked={p.enabled}
                    onChange={(e) =>
                      patch(
                        "plugins",
                        c.plugins.map((v) =>
                          v.id === p.id
                            ? { ...v, enabled: e.target.checked }
                            : v,
                        ),
                      )
                    }
                  />{" "}
                  有効
                </label>
                <button
                  onClick={() =>
                    patch(
                      "plugins",
                      c.plugins.filter((v) => v.id !== p.id),
                    )
                  }
                >
                  削除
                </button>
              </div>
              {p.enabled &&
                (p.renderType === "table" ? (
                  <table>
                    <tbody>
                      {String(node.latest?.pluginResults?.[p.id] || "計測待ち")
                        .split("\n")
                        .map((r, i) => (
                          <tr key={i}>
                            <td>{r}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                ) : p.renderType === "kpi" ? (
                  <strong>
                    {node.latest?.pluginResults?.[p.id] || "計測待ち"} {p.unit}
                  </strong>
                ) : (
                  <pre>{node.latest?.pluginResults?.[p.id] || "計測待ち"}</pre>
                ))}
            </div>
          ))}
          <Form
            submit={(d) =>
              patch("plugins", [
                ...c.plugins,
                {
                  ...d,
                  id: crypto.randomUUID(),
                  intervalSec: +d.intervalSec,
                  enabled: true,
                },
              ])
            }
          >
            <input
              name="name"
              placeholder="プラグイン名"
              required
              maxLength="79"
            />
            <select name="commandKey">
              <option>uptime</option>
              <option>load</option>
              <option>filesystem</option>
            </select>
            <select name="renderType">
              <option>log</option>
              <option>kpi</option>
              <option>table</option>
            </select>
            <label>
              間隔（秒）
              <input
                name="intervalSec"
                type="number"
                min="2"
                max="86400"
                defaultValue="30"
                required
              />
            </label>
            <input name="unit" placeholder="単位（任意）" maxLength="16" />
            <button>登録</button>
          </Form>
        </Panel>
      )}
    </>
  );
}
export function Guide({ node, act }) {
  const [context, show] = useState("");
  return (
    <>
      <Panel title="3層の構成">
        <dl>
          <dt>Agent · 収集</dt>
          <dd>
            Linux 上で実測し、WebSocket で差分を配信。切断中は HTTP POST
            に切り替えます。
          </dd>
          <dt>Server · 蓄積</dt>
          <dd>SQLite に7日間保存。認証、アラート、操作の監査を担当します。</dd>
          <dt>Client · 表示</dt>
          <dd>
            24時間分の数値履歴から表示窓を切り替え、区間平均と移動平均を描画します。
          </dd>
        </dl>
      </Panel>
      <Panel title="ServerBox方式との比較">
        <table>
          <thead>
            <tr>
              <th>方式</th>
              <th>接続の起点</th>
              <th>履歴収集</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>SSH直接監視</td>
              <td>スマホ</td>
              <td>接続中</td>
            </tr>
            <tr>
              <td>NodePulse Agent</td>
              <td>監視対象</td>
              <td>中央で継続</td>
            </tr>
            <tr>
              <td>NodePulse SSH</td>
              <td>中央Server</td>
              <td>中央で定期取得</td>
            </tr>
          </tbody>
        </table>
        <p>実装難易度　収集 ★★　認証・DB ★★★　PWA ★★★　SSH・PTY ★★★★</p>
        <a href="/api/agent-code" download="agent.mjs">
          外部ノード用 Agent を保存 ↓
        </a>
      </Panel>
      <Panel title="AIコンテキスト">
        <code>GET /api/nodes/{node.id}/ai-context</code>
        <p>
          現在値、直近1時間の変化率、上位プロセス、アラート、エラーをJSONで取得します。
        </p>
        <button
          onClick={() =>
            act(async () =>
              show(
                JSON.stringify(
                  await api("nodes/" + node.id + "/ai-context"),
                  null,
                  2,
                ),
              ),
            )
          }
        >
          JSONを取得
        </button>
        {context && <pre>{context}</pre>}
      </Panel>
    </>
  );
}
export function AddNode({ close, reload }) {
  const [kind, kindSet] = useState("agent"),
    [token, set] = useState(""),
    [err, error] = useState("");
  return (
    <div className="back">
      <div
        role="dialog"
        aria-label="ノード登録"
        aria-modal="true"
        className="dialog"
      >
        <div className="row">
          <h2>ノード登録</h2>
          <button onClick={close}>閉じる</button>
        </div>
        {token ? (
          <>
            <p>
              監視対象に Agent
              を保存し、以下を実行してください。トークンはこの画面で一度だけ表示します。
            </p>
            <a href="/api/agent-code" download="agent.mjs">
              agent.mjs を保存 ↓
            </a>
            <pre>
              {"NODEPULSE_SERVER=" +
                location.origin +
                " NODEPULSE_TOKEN=" +
                token +
                " node agent.mjs"}
            </pre>
          </>
        ) : (
          <Form
            submit={async (d) => {
              try {
                const r = await api("nodes", "POST", {
                  ...d,
                  kind,
                  port: +(d.port || 22),
                });
                reload();
                if (r.token) set(r.token);
                else close();
              } catch (e) {
                error(e.message);
              }
            }}
          >
            <input
              autoFocus
              name="name"
              placeholder="ノード名"
              required
              maxLength="80"
            />
            <select value={kind} onChange={(e) => kindSet(e.target.value)}>
              <option value="agent">Agent 接続</option>
              <option value="ssh">SSH 接続</option>
            </select>
            {kind === "ssh" && (
              <>
                <input name="host" placeholder="ホスト" required />
                <input
                  type="number"
                  name="port"
                  defaultValue="22"
                  min="1"
                  max="65535"
                />
                <input name="username" placeholder="SSHユーザー" required />
                <input
                  name="fingerprint"
                  placeholder="SHA256:…（ホスト鍵指紋）"
                  required
                />
                <textarea name="key" placeholder="SSH 秘密鍵" required />
                <input name="root" placeholder="許可ログディレクトリ（任意）" />
              </>
            )}
            <button className="primary">登録</button>
          </Form>
        )}
        {err && <p role="alert">{err}</p>}
      </div>
    </div>
  );
}
