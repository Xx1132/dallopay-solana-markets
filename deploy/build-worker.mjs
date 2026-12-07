// Run from the repo root after npm run build:demo. Only dist-demo assets enter the Worker.
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { extname, join } from "node:path";
import ts from "typescript";

const input = "dist-demo";
const output = "dist/server";
const mime = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json",
  ".txt": "text/plain",
};
const assets = {};
async function collect(dir, prefix = "") {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    const route = prefix + "/" + entry.name;
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) throw new Error("Unexpected public asset: " + route);
    if (entry.isDirectory()) {
      await collect(file, route);
      continue;
    }
    const type = mime[extname(entry.name)];
    if (!entry.isFile() || !type) throw new Error("Unsupported public file: " + route);
    assets[route] = { mime: type + "; charset=utf-8", text: await readFile(file, "utf8") };
  }
}
await collect(input);
if (!assets["/index.html"]) throw new Error("Missing demo index.html");
const evidence = JSON.parse(await readFile("docs/devnet-receipt.json", "utf8"));
const signatures = [...evidence.deposits, ...evidence.settlementTransactions].map(row => row.signature);
const src = await readFile("deploy/worker.ts", "utf8");
const js = ts.transpileModule(src, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const entry = `export default createJudgeWorker(${JSON.stringify(assets)}, ${JSON.stringify(signatures)});`;
await mkdir(output, { recursive: true });
await writeFile(join(output, "index.js"), `${js}\n${entry}\n`);
