import React, { useEffect, useRef, useState } from "react";
import { api } from "./core";

const capacity = (bytes) =>
  bytes > 0 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : "";

export default function NodePulseHardware({ close }) {
  const dialog = useRef(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    dialog.current.showModal();
    let active = true;
    api("nodes/local/hardware")
      .then((data) => { if (active) setResult(data); })
      .catch(() => { if (active) setError("筐体スペックを取得できませんでした。"); });
    return () => { active = false; };
  }, []);
  const rows = result && [
    ["ホスト名", result.hostname],
    ["メーカー・型番", [result.manufacturer, result.model].filter(Boolean).join(" ")],
    ["OS", [result.os, result.architecture].filter(Boolean).join(" · ")],
    ["CPU", result.cpu],
    ["物理コア数", result.cores],
    ["論理プロセッサ数", result.logicalProcessors],
    ["メモリ", capacity(result.memoryBytes)],
    ["GPU", result.gpu?.join(" / ")],
    ...((result.disks ?? []).map(({ model, bytes }) =>
      ["ストレージ", [model, capacity(bytes)].filter(Boolean).join(" · ")]
    )),
  ];
  return (
    <dialog ref={dialog} className="dialog" aria-labelledby="hardware-title" onClose={close}>
      <h2 id="hardware-title">Local host の筐体スペック</h2>
      {!result && <p role="status">{error || "取得中…"}</p>}
      {result?.partial && <p>Windowsの詳細情報を取得できなかったため、基本情報を表示しています。</p>}
      {rows && (
        <dl style={{ overflowWrap: "anywhere" }}>
          {rows.filter(([, value]) => value).map(([label, value], index) => (
            <React.Fragment key={index}>
              <dt><strong>{label}</strong></dt>
              <dd style={{ margin: "0 0 0.6rem" }}>{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      <form method="dialog"><button autoFocus>閉じる</button></form>
    </dialog>
  );
}
