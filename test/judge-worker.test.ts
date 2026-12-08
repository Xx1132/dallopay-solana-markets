import { test } from "node:test";
import assert from "node:assert/strict";
import { createJudgeWorker } from "../deploy/worker.js";

const index = { "/index.html": { mime: "text/html", text: "<title>Demo</title>" } };
const origin = "https://judge.example";
const worker = createJudgeWorker(index);

test("judge origin serves GET and HEAD only for bundled public files", async () => {
  const response = await worker.fetch(new Request(origin));
  assert.equal(await response.text(), index["/index.html"].text);
  assert.equal(response.headers.get("Content-Type"), "text/html");
  const head = await worker.fetch(new Request(origin, {method: "HEAD"}));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  for (const path of ["/.env", "/api/devnet-rpc", "/api/settle", "/constructor", "/mcp"]) {
    assert.equal((await worker.fetch(new Request(origin + path))).status, 404);
  }
});

test("binary assets such as the self-hosted typeface are served byte for byte", async () => {
  const bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 255, 128]);
  const font = createJudgeWorker({ ...index, "/fonts/f.woff2": { mime: "font/woff2", base64: Buffer.from(bytes).toString("base64") } });
  const response = await font.fetch(new Request(origin + "/fonts/f.woff2"));
  assert.equal(response.headers.get("Content-Type"), "font/woff2");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

test("judge origin rejects every write method even on a published asset", async () => {
  for (const path of ["/", "/api/devnet-rpc", "/api/settle", "/mcp"]) {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const result = await worker.fetch(new Request(origin + path, {method}));
      assert.equal(result.status, 405);
      assert.equal(result.headers.get("Allow"), "GET, HEAD");
    }
  }
});

test("catalog status reads dallopay.com/api/v1 on the server and returns counts only", async () => {
  const calls: string[] = [];
  const upstream = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(String(input));
    // Cloudflare Workers throw on redirect "error"; only "follow" and "manual" are accepted.
    assert.equal(init?.redirect, "manual");
    return new Response(JSON.stringify({ apiVersion: "1", secret: "do-not-echo", data: { networks: [
      { id: "base", assets: [{ available: true }, { available: false }] }, { id: "solana", assets: [{ available: true }] },
    ] } }), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const live = createJudgeWorker(index, { fetchImpl: upstream });
  const first = await (await live.fetch(new Request(origin + "/status/dallopay-catalog"))).json();
  await live.fetch(new Request(origin + "/status/dallopay-catalog"));
  assert.deepEqual(calls, ["https://dallopay.com/api/v1/networks"]);
  assert.equal(first.ok, true);
  assert.equal(first.networks, 2);
  assert.equal(first.assets, 3);
  assert.equal(first.availableAssets, 2);
  assert.equal(JSON.stringify(first).includes("do-not-echo"), false);

  const down = createJudgeWorker(index, { fetchImpl: (async () => new Response("{}", { status: 403 })) as typeof fetch });
  const refused = await (await down.fetch(new Request(origin + "/status/dallopay-catalog"))).json();
  assert.equal(refused.ok, false);
  assert.equal(refused.httpStatus, 403);
  const thrown = createJudgeWorker(index, { fetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch });
  assert.equal((await (await thrown.fetch(new Request(origin + "/status/dallopay-catalog"))).json()).ok, false);
});

test("browser connections limited to published assets and two fixed Devnet providers", async () => {
  const response = await worker.fetch(new Request(origin));
  const csp = response.headers.get("Content-Security-Policy")!;
  const connect = csp.split("; ").find(value => value.startsWith("connect-src "));
  assert.deepEqual(new Set(connect?.split(" ").slice(1)), new Set([
    "'self'", "https://api.devnet.solana.com", "https://solana-devnet.gateway.tatum.io",
  ]));
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});
