// Requests are pinned to the 0% version and checked on every response. A lost
// or misrouted mutation poisons this client; callers must reconcile by operation
// ID through a separate read-only path rather than resending the mutation.
import { productionOrigin, workerName } from "./release-backup.mjs";

export function createRangeCandidateRequest({ sourceSha, candidateVersionId, origin = productionOrigin, request = fetch } = {}) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha ?? "") || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(candidateVersionId ?? "") || typeof request !== "function") throw Error("Exact candidate identity required");
  const base = new URL(origin);
  if (base.origin !== origin || base.protocol !== "https:") throw Error("Candidate origin unavailable");
  let poisoned = false;
  const send = async (pathname, init = {}) => {
    if (poisoned) throw Error("Candidate request outcome requires reconciliation");
    const url = new URL(pathname, base);
    if (url.origin !== base.origin || !url.pathname.startsWith("/")) throw Error("Candidate request origin mismatch");
    const headers = new Headers(init.headers);
    headers.set("Cloudflare-Workers-Version-Overrides", workerName + '="' + candidateVersionId + '"');
    headers.set("Cache-Control", "no-cache, no-store");
    let response;
    try {
      response = await request(url, { ...init, headers, redirect: "manual", cache: "no-store" });
    } catch {
      poisoned = true;
      throw Error("Candidate request outcome requires reconciliation");
    }
    if (response.headers.get("X-Workbench-Worker-Version") !== candidateVersionId || response.headers.get("X-Workbench-Commit") !== sourceSha) {
      poisoned = true;
      await response.body?.cancel().catch(() => {});
      throw Error("Candidate response version unconfirmed; reconcile any mutation");
    }
    return response;
  };
  return async (pathname, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    if (!["GET", "HEAD", "POST"].includes(method)) throw Error("Candidate method unsupported");
    if (method === "POST") {
      const check = await send("/api/public/app-version");
      if (!check.ok || (await check.json())?.commit !== sourceSha) {
        poisoned = true;
        throw Error("Candidate preflight unconfirmed");
      }
    }
    return send(pathname, init);
  };
}
