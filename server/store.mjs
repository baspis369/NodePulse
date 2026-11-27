import { DatabaseSync } from "node:sqlite";
import {
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaultModules } from "../agent/agent.mjs";
process.umask(0o077);
export const dir = path.resolve(process.env.NODEPULSE_DATA || "data");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(path.join(dir, "nodepulse.sqlite"));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS nodes(id TEXT PRIMARY KEY,name TEXT,kind TEXT,hash TEXT UNIQUE,secret TEXT,config TEXT,lastSeen INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS samples(node TEXT,t INTEGER,data TEXT,PRIMARY KEY(node,t));
CREATE TABLE IF NOT EXISTS streaks(node TEXT PRIMARY KEY,n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,node TEXT,t INTEGER,metric TEXT,value REAL,ended INTEGER,ack INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,node TEXT,t INTEGER,action TEXT,status TEXT);`);
export const one = (sql, ...args) => db.prepare(sql).get(...args);
export const all = (sql, ...args) => db.prepare(sql).all(...args);
export const run = (sql, ...args) => db.prepare(sql).run(...args);
export const initial = () => ({
  modules: { ...defaultModules },
  interval: 10,
  plugins: [],
  rule: { metric: "cpuPct", threshold: 90, count: 3 },
});
run(
  "INSERT OR IGNORE INTO nodes(id,name,kind,config) VALUES(?,?,?,?)",
  "local",
  "Local host",
  "local",
  JSON.stringify(initial()),
);
const keyfile = path.join(dir, "master.key");
if (!fs.existsSync(keyfile))
  fs.writeFileSync(keyfile, randomBytes(32), { mode: 0o600, flag: "wx" });
const key = fs.readFileSync(keyfile);
export const hash = (v) => createHash("sha256").update(v).digest("hex");
export function seal(value) {
  const iv = randomBytes(12),
    c = createCipheriv("aes-256-gcm", key, iv),
    bytes = Buffer.concat([c.update(JSON.stringify(value)), c.final()]);
  return [iv, bytes, c.getAuthTag()].map((x) => x.toString("base64")).join(".");
}
export function unseal(value) {
  const [iv, bytes, tag] = value
      .split(".")
      .map((x) => Buffer.from(x, "base64")),
    c = createDecipheriv("aes-256-gcm", key, iv);
  c.setAuthTag(tag);
  return JSON.parse(Buffer.concat([c.update(bytes), c.final()]));
}
export function setPassword(p) {
  if (typeof p !== "string" || p.length < 12 || p.length > 256)
    throw Error("パスワードは12〜256文字です");
  const salt = randomBytes(16).toString("hex");
  run(
    "INSERT OR REPLACE INTO settings VALUES(?,?)",
    "password",
    salt + "." + scryptSync(p, salt, 64).toString("hex"),
  );
}
export function verify(p) {
  const v = one("SELECT v FROM settings WHERE k=?", "password");
  if (!v || typeof p !== "string" || p.length > 256) return false;
  const [salt, h] = v.v.split(".");
  return timingSafeEqual(scryptSync(p, salt, 64), Buffer.from(h, "hex"));
}
