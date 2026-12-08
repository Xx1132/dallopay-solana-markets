// The public Cloudflare Worker serves built assets. Live reads go directly from
// the visitor's browser to the two Devnet providers specified in connect-src.
export interface PublicAsset {
  mime: string;
  /** Text files. */
  text?: string;
  /** Binary files (the self-hosted typeface), base64 encoded by deploy/build-worker.mjs. */
  base64?: string;
}

function decode(base64: string): ArrayBuffer {
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src https://api.devnet.solana.com https://solana-devnet.gateway.tatum.io 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  ].join("; "),
};

// One server-side read: GET /status/dallopay-catalog asks the production DalloPay public
// API whether it answers. That API refuses browser requests from other origins
// (ORIGIN_NOT_ALLOWED), so the page cannot read it directly. Counts only are returned.
export const CATALOG_SOURCE = "https://dallopay.com/api/v1/networks";
export const CATALOG_PATH = "/status/dallopay-catalog";

export interface CatalogStatus {
  ok: boolean;
  source: string;
  checkedAt: string;
  httpStatus: number | null;
  apiVersion: string | null;
  networks: number;
  assets: number;
  availableAssets: number;
  latencyMs: number | null;
}

export async function readCatalog(fetchImpl: typeof fetch, now = () => Date.now()): Promise<CatalogStatus> {
  const started = now();
  const base: CatalogStatus = { ok: false, source: CATALOG_SOURCE, checkedAt: new Date(started).toISOString(),
    httpStatus: null, apiVersion: null, networks: 0, assets: 0, availableAssets: 0, latencyMs: null };
  try {
    const response = await fetchImpl(CATALOG_SOURCE, {
      headers: { Accept: "application/json", "User-Agent": "dallopay-solana-judge/1 (catalog status)" },
      // Workers accept only "follow" or "manual"; "manual" keeps a redirect from counting as an answer.
      redirect: "manual", signal: AbortSignal.timeout(4000),
    });
    base.httpStatus = response.status;
    base.latencyMs = now() - started;
    if (!response.ok) return base;
    const body = await response.json() as { apiVersion?: unknown; data?: { networks?: { assets?: { available?: unknown }[] }[] } };
    const networks = Array.isArray(body?.data?.networks) ? body.data.networks : [];
    const assets = networks.flatMap(n => Array.isArray(n?.assets) ? n.assets : []);
    return { ...base, ok: typeof body.apiVersion === "string" && networks.length > 0,
      apiVersion: typeof body.apiVersion === "string" ? body.apiVersion.slice(0, 8) : null,
      networks: networks.length, assets: assets.length, availableAssets: assets.filter(a => a?.available === true).length };
  } catch {
    return { ...base, latencyMs: base.latencyMs ?? now() - started };
  }
}

export function createJudgeWorker(assets: Record<string, PublicAsset>, options: { fetchImpl?: typeof fetch } = {}) {
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  let cached: { at: number; status: CatalogStatus } | null = null;
  const bodies = new Map<string, ArrayBuffer>();
  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { ...headers, Allow: "GET, HEAD" } });
      }
      const path = new URL(request.url).pathname;
      if (path === CATALOG_PATH) {
        // One upstream read per isolate per 30 s, so a judging room cannot hammer the production API.
        if (!cached || Date.now() - cached.at > 30_000) cached = { at: Date.now(), status: await readCatalog(fetchImpl) };
        return new Response(request.method === "HEAD" ? null : JSON.stringify(cached.status), {
          headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
        });
      }
      const name = path === "/" ? "/index.html" : path;
      if (!Object.hasOwn(assets, name)) return new Response(null, { status: 404, headers });
      const asset = assets[name];
      if (asset.base64 !== undefined) {
        if (!bodies.has(name)) bodies.set(name, decode(asset.base64));
        // The typeface never changes under its name; let browsers keep it.
        return new Response(request.method === "HEAD" ? null : bodies.get(name)!, {
          headers: { ...headers, "Content-Type": asset.mime, "Cache-Control": "public, max-age=604800" },
        });
      }
      return new Response(request.method === "HEAD" ? null : asset.text ?? "", {
        headers: { ...headers, "Content-Type": asset.mime },
      });
    },
  };
}
