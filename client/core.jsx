import React, { useState } from "react";
export async function api(url, method = "GET", data) {
  const r = await fetch("/api/" + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!r.ok) {
    if (r.status === 401 && url !== "login")
      window.dispatchEvent(new Event("expired"));
    const d = await r.json().catch(() => ({}));
    throw Error(
      d.error ||
        {
          401: "パスワードを確認してください",
          429: "1分後に再試行してください",
        }[r.status] ||
        "HTTP " + r.status,
    );
  }
  return r.json();
}
export const labels = {
  metrics: "リソース監視",
  processes: "プロセス・サービス",
  docker: "コンテナ",
  files: "診断・ファイル",
  plugins: "プラグイン",
  alerts: "アラート",
};
export const metrics = {
  cpuPct: ["CPU", "%", "#64adff"],
  memPct: ["メモリ", "%", "#ac91ff"],
  diskUsedPct: ["ディスク", "%", "#61d7b4"],
  netRxBps: ["受信", "B/s", "#e5b568"],
  netTxBps: ["送信", "B/s", "#e18d9a"],
};
export const fmt = (v, unit) =>
  !Number.isFinite(v)
    ? "—"
    : unit === "B/s" && v >= 1024
      ? (v / 1024).toFixed(1) + " KiB/s"
      : v.toFixed(1) + " " + unit;
export const clock = (t) => (t ? new Date(t).toLocaleTimeString("ja-JP") : "—");
export function Graph({ rows, metric, range, interval = 10 }) {
  const [point, setPoint] = useState(null),
    [grain, setGrain] = useState("auto");
  const ms = { "5m": 3e5, "1h": 36e5, "6h": 216e5, "24h": 864e5 }[range],
    end = Date.now(),
    start = end - ms;
  const width = grain === "auto" ? ms / 90 : Number(grain);
  const groups = [];
  let bucket = null,
    group = null,
    previous = null;
  for (const p of rows) {
    if (p.t < start || p.t > end) continue;
    if (!Number.isFinite(p[metric])) {
      group = null;
      previous = null;
      continue;
    }
    if (!group || p.t - previous > Math.max(30000, interval * 3000)) {
      group = [];
      groups.push(group);
      bucket = null;
    }
    previous = p.t;
    const k = Math.floor((p.t - start) / width);
    if (bucket?.k !== k) {
      bucket = { k, t: p.t, sum: 0, n: 0 };
      group.push(bucket);
    }
    bucket.sum += p[metric];
    bucket.n++;
  }
  const segments = groups.map((g) =>
    g.map((p, i) => ({
      ...p,
      v:
        g
          .slice(Math.max(0, i - 2), i + 1)
          .reduce((a, b) => a + b.sum / b.n, 0) / Math.min(3, i + 1),
    })),
  );
  const pts = segments.flat(),
    [, unit, color] = metrics[metric],
    max = unit === "%" ? 100 : Math.max(1, ...pts.map((b) => b.v));
  const x = (p) => 8 + ((p.t - start) / ms) * 684,
    y = (p) => 138 - (p.v / max) * 130;
  const pick =
    point == null
      ? null
      : pts.reduce(
          (a, p) =>
            !a || Math.abs(x(p) - point) < Math.abs(x(a) - point) ? p : a,
          null,
        );
  return (
    <>
      <div className="chartinfo">
        <label>
          集計幅{" "}
          <select
            aria-label="集計幅"
            value={grain}
            onChange={(e) => setGrain(e.target.value)}
          >
            <option value="auto">自動</option>
            <option value="60000">1分</option>
            <option value="3600000">1時間</option>
            <option value="86400000">24時間</option>
          </select>
        </label>
        <span>
          {pick ? clock(pick.t) + " · " + fmt(pick.v, unit) : "3区間移動平均"}　
          {fmt(max, unit)}
        </span>
      </div>
      <svg
        className="chart"
        viewBox="0 0 700 145"
        preserveAspectRatio="none"
        role="img"
        aria-label={metrics[metric][0] + "の履歴"}
        onPointerMove={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          setPoint(((e.clientX - b.x) / b.width) * 700);
        }}
        onPointerLeave={() => setPoint(null)}
      >
        <defs>
          <linearGradient id="shade" x2="0" y2="1">
            <stop stopColor={color} stopOpacity=".33" />
            <stop offset="1" stopColor={color} stopOpacity=".015" />
          </linearGradient>
        </defs>
        {[8, 40, 73, 105, 138].map((h) => (
          <path
            key={h}
            d={"M0 " + h + "H700"}
            stroke="#2a3748"
            strokeDasharray="3 6"
          />
        ))}
        {segments.map((g) => {
          const line = g.map((p) => x(p) + "," + y(p)).join(" "),
            last = g.at(-1);
          return (
            <React.Fragment key={g[0].t}>
              <polygon
                points={x(g[0]) + ",138 " + line + " " + x(last) + ",138"}
                fill="url(#shade)"
              />
              <polyline
                points={line}
                fill="none"
                stroke={color}
                strokeWidth="2.4"
              />
              <circle cx={x(last)} cy={y(last)} r="3.5" fill={color} />
            </React.Fragment>
          );
        })}
      </svg>
      <div className="axis">
        <span>{clock(start)}</span>
        <span>{pts.length ? "現在" : "計測待ち"}</span>
      </div>
    </>
  );
}
export function Panel({ title, children }) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
export function Form({ submit, children }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit(Object.fromEntries(new FormData(e.currentTarget)));
      }}
    >
      {children}
    </form>
  );
}
