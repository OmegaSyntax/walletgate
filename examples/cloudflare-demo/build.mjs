import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

await build({
  entryPoints: [here("src/worker.ts")],
  outfile: here("public/_worker.js"),
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  mainFields: ["module", "main"],
  define: { __dirname: '"/walletgate/dist"' },
  external: ["node:crypto", "node:path", "node:sqlite", "better-sqlite3", "pg", "mysql2/promise", "mongodb"],
  plugins: [{
    name: "fs-shim",
    setup(b) {
      b.onResolve({ filter: /^node:fs$/ }, () => ({ path: here("src/fs-shim.ts") }));
    },
  }],
  logLevel: "info",
});

copyFileSync(here("../../widget/walletgate-widget.js"), here("public/walletgate-widget.js"));
