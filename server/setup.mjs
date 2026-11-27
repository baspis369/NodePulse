import { randomBytes } from "node:crypto";
import { one, setPassword } from "./store.mjs";
if (one("SELECT k FROM settings WHERE k='password'"))
  throw Error("設定済みです");
const pass =
  process.env.NODEPULSE_PASSWORD || randomBytes(20).toString("base64url");
setPassword(pass);
console.log(
  process.env.NODEPULSE_PASSWORD
    ? "管理パスワードを設定しました"
    : "初回管理パスワード（保存してください） " + pass,
);
