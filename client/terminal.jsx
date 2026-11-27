import React, { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
export function Shell({ id }) {
  const box = useRef(null);
  useEffect(() => {
    const term = new Terminal({
        cursorBlink: true,
        theme: { background: "#090d14" },
      }),
      fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current);
    fit.fit();
    const ws = new WebSocket(
      (location.protocol === "https:" ? "wss://" : "ws://") +
        location.host +
        "/ws/terminal/" +
        id,
    );
    ws.binaryType = "arraybuffer";
    const resize = () => {
      fit.fit();
      if (ws.readyState === 1)
        ws.send(JSON.stringify({ cols: term.cols, rows: term.rows }));
    };
    ws.onmessage = (e) => {
      if (typeof e.data === "string") {
        resize();
        term.focus();
      } else term.write(new Uint8Array(e.data));
    };
    ws.onclose = () => term.writeln("\r\n接続終了");
    term.onData((input) => {
      if (ws.readyState === 1) ws.send(JSON.stringify({ input }));
    });
    const observer = new ResizeObserver(resize);
    observer.observe(box.current);
    return () => {
      observer.disconnect();
      ws.onclose = null;
      ws.close();
      term.dispose();
    };
  }, [id]);
  return <div ref={box} className="terminal" />;
}
