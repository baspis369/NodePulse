import { defineConfig } from "vite";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
export default defineConfig({
  plugins: [
    {
      name: "version-offline-shell",
      closeBundle() {
        const dir = new URL("../dist/", import.meta.url);
        const html = readFileSync(new URL("index.html", dir));
        const sw = new URL("sw.js", dir);
        const body = readFileSync(sw, "utf8");
        const assets = readdirSync(new URL("assets/", dir))
          .sort()
          .map((v) => "/assets/" + v);
        const version = createHash("sha256")
          .update(html)
          .update(body)
          .update(JSON.stringify(assets))
          .digest("hex")
          .slice(0, 16);
        writeFileSync(
          sw,
          body
            .replace("BUILD_ID", version)
            .replace("/* generated assets */ []", JSON.stringify(assets)),
        );
      },
    },
  ],
});
