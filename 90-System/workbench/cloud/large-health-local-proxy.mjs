// For a loopback-only Wrangler dev process. Never deploy this proxy.
const paths = new Set(["/ready/pdf", "/ready/office", "/ready/image"]);
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (
      request.method !== "GET" ||
      url.search ||
      !paths.has(url.pathname) ||
      typeof env.LARGE_HEALTH?.fetch !== "function"
    )
      return new Response(null, { status: 404 });
    try {
      return await env.LARGE_HEALTH.fetch(
        new Request(`https://large-health.internal${url.pathname}`, {
          method: "GET",
          signal: request.signal,
        }),
      );
    } catch {
      return new Response("unavailable", { status: 503 });
    }
  },
};
