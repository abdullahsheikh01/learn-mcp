/**
 * Builds each widget into ONE self-contained HTML file (widgets/dist/<name>/index.html),
 * with React, the MCP Apps SDK and the CSS inlined. The sandboxed frame may load
 * nothing from outside, so there is nothing for it to fetch.
 */
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const WIDGETS = ["orders-table", "sales-chart", "order-form"];
const at = (path: string) => fileURLToPath(new URL(`../widgets/${path}`, import.meta.url));

for (const name of WIDGETS) {
  await build({
    configFile: false,
    root: at(name),
    logLevel: "warn",
    plugins: [viteSingleFile()],
    oxc: { jsx: { runtime: "automatic" } },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: { outDir: at(`dist/${name}`), emptyOutDir: true },
  });
  console.log(`built widgets/dist/${name}/index.html`);
}
