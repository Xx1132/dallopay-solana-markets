// The public Cloudflare Worker serves built assets. Live reads go directly from
// the visitor's browser to the two Devnet providers specified in connect-src.
export interface PublicAsset {
  mime: string;
  text: string;
}

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src https://api.devnet.solana.com https://solana-devnet.api.onfinality.io 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  ].join("; "),
};

export function createJudgeWorker(assets: Record<string, PublicAsset>) {
  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { ...headers, Allow: "GET, HEAD" } });
      }
      const path = new URL(request.url).pathname;
      const name = path === "/" ? "/index.html" : path;
      if (!Object.hasOwn(assets, name)) return new Response(null, { status: 404, headers });
      const asset = assets[name];
      return new Response(request.method === "HEAD" ? null : asset.text, {
        headers: { ...headers, "Content-Type": asset.mime },
      });
    },
  };
}
