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

export function createJudgeWorker(assets: Record<string, PublicAsset>) {
  const bodies = new Map<string, ArrayBuffer>();
  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { ...headers, Allow: "GET, HEAD" } });
      }
      const path = new URL(request.url).pathname;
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
