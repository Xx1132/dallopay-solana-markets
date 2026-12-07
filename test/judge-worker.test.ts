import { test } from "node:test";
import assert from "node:assert/strict";
import { createJudgeWorker } from "../deploy/worker.js";

const index = { "/index.html": { mime: "text/html", text: "<title>Demo</title>" } };
const origin = "https://judge.example";
const query = (method: string, params: unknown) => new Request(origin + "/api/devnet-rpc", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});
const options = { encoding: "jsonParsed", commitment: "finalized", maxSupportedTransactionVersion: 0 };

test("judge origin serves explicit assets and cannot reach signing or operator routes", async () => {
  const worker = createJudgeWorker(index, [], async () => assert.fail("unexpected upstream"));
  assert.equal(await (await worker.fetch(new Request(origin))).text(), index["/index.html"].text);
  for (const path of ["/.env", "/api/settle", "/constructor", "/mcp"]) {
    assert.equal((await worker.fetch(new Request(origin + path))).status, 404);
    assert.equal((await worker.fetch(new Request(origin + path, { method: "POST" }))).status, 405);
  }
});

test("judge proxy permits only evidence signatures with finalized reads and cluster identity", async () => {
  let calls = 0;
  const worker = createJudgeWorker({}, ["known"], async (url, init) => {
    assert.equal(url, "https://api.devnet.solana.com");
    const body = JSON.parse(String(init?.body));
    assert.ok(["getGenesisHash", "getTransaction"].includes(body.method));
    if (body.method === "getTransaction") assert.deepEqual(body.params, ["known", options]);
    calls++;
    return Response.json({jsonrpc:"2.0",id:1,result:null});
  });
  for (const [method, params] of [["sendTransaction", ["known"]], ["getBalance", ["known"]], ["getTransaction", ["unknown", options]], ["getTransaction", ["known", {...options, commitment:"processed"}]], ["getGenesisHash", ["x".repeat(2048)]]] as const) {
    assert.equal((await worker.fetch(query(method, params))).status, 400);
  }
  assert.equal(calls, 0);
  assert.equal((await worker.fetch(query("getTransaction", ["known", options]))).status, 200);
  assert.equal((await worker.fetch(query("getGenesisHash", []))).status, 200);
  assert.equal(calls, 2);
});

test("RPC outages remain failures and are never served as cached evidence", async () => {
  const worker = createJudgeWorker({}, [], async () => { throw new Error("offline"); });
  const response = await worker.fetch(query("getGenesisHash", []));
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("transient Devnet RPC failure is retried once", async () => {
  let calls = 0;
  const worker = createJudgeWorker({}, [], async () => {
    calls++;
    if (calls === 1) return new Response(null, {status: 503});
    return Response.json({ jsonrpc: "2.0", id: 1, result: "cluster" });
  });
  const response = await worker.fetch(query("getGenesisHash", []));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).result, "cluster");
  assert.equal(calls, 2);
});
