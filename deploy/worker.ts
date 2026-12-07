/** Only the judge demo is exposed on this origin. No wallet or operator routes are loaded. */
export interface PublicAsset {
  mime: string;
  text: string;
}

const rpcUrl = "https://api.devnet.solana.com";
const txOptions = { commitment: "finalized", encoding: "jsonParsed", maxSupportedTransactionVersion: 0 };
const noCache = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const badRequest = () => new Response("Invalid evidence query", { status: 400, headers: noCache });

async function readQuery(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  // Enforce the same limit for chunked requests without a Content-Length header.
  const bytes = new Uint8Array(1024);
  let offset = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, offset)));
  } catch {
    return null;
  }
}

export function createJudgeWorker(
  assets: Record<string, PublicAsset>,
  evidenceSignatures: readonly string[],
  upstream: typeof fetch = fetch,
) {
  const signatures = new Set(evidenceSignatures);
  async function rpc(request: Request) {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...noCache, Allow: "POST" } });
    if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") return badRequest();
    const input = await readQuery(request);
    if (input?.jsonrpc !== "2.0" || !(Number.isSafeInteger(input.id) || typeof input.id === "string" && input.id.length <= 64)) return badRequest();
    let params: unknown[];
    if (input.method === "getGenesisHash" && Array.isArray(input.params) && !input.params.length) {
      params = [];
    } else if (input.method === "getTransaction" && Array.isArray(input.params) && input.params.length === 2 && signatures.has(input.params[0])) {
      const options = input.params[1];
      if (!options || options.encoding !== txOptions.encoding || options.commitment !== txOptions.commitment || options.maxSupportedTransactionVersion !== 0) return badRequest();
      params = [input.params[0], txOptions];
    } else {
      return badRequest();
    }

    const body = JSON.stringify({ jsonrpc: "2.0", id: input.id, method: input.method, params });
    let lastError = "Solana Devnet RPC connection failed";
    let status = 502;
    for (let attempt = 0; attempt < 2; attempt++) {
      // POST is inherently uncached. Avoid the optional Request.cache extension on Workers.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7300);
      let retryAfter = 500;
      try {
        const response = await upstream(rpcUrl, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body, redirect: "error", signal: controller.signal,
        });
        if (response.ok) {
          const reply = await response.json() as { error?: { code?: number } };
          if (reply?.error?.code !== 429) return Response.json(reply, { headers: noCache });
          status = 429;
          lastError = "Solana Devnet RPC rate limited the query";
        } else {
          status = response.status === 429 ? 429 : 502;
          lastError = "Solana Devnet RPC returned HTTP " + response.status;
          if (response.status !== 429 && response.status < 500) break;
          const seconds = Number(response.headers.get("Retry-After"));
          if (seconds > 1.5) break;
          retryAfter = Math.max(retryAfter, seconds * 1000 || 0);
        }
      } catch {
        lastError = "Solana Devnet RPC connection failed";
        status = 502;
      } finally {
        clearTimeout(timer);
      }
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, retryAfter));
    }
    return new Response(lastError, { status, headers: noCache });
  }

  return { async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/api/devnet-rpc") return rpc(request);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { ...noCache, Allow: "GET, HEAD" } });
    }
    const name = path === "/" ? "/index.html" : path;
    if (!Object.hasOwn(assets, name)) return new Response("Not found", { status: 404, headers: noCache });
    const asset = assets[name];
    return new Response(request.method === "HEAD" ? null : asset.text, { headers: {
      ...noCache, "Content-Type": asset.mime, "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.devnet.solana.com; object-src 'none'; base-uri 'none'; form-action 'none'",
    } });
  }};
}
