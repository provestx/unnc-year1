// Requests are pinned to the 0% version and checked on every response. A lost
// or misrouted mutation poisons this client; callers must reconcile by operation
// ID through a separate read-only path rather than resending the mutation.
import { productionOrigin, workerName } from "./release-backup.mjs";
import {
  readActiveVersion,
  readZeroTrafficCandidate,
} from "./release-retained-upload.mjs";

const routeAssertions = new WeakSet();
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
// The control-plane reader rejects split traffic. This assertion is distinct
// from the staged proof: it authorizes only the exact enabled live version.
export function createLiveWriteRouteAssertion({
  sourceSha,
  candidateVersionId,
  assertLease,
  readActive = readActiveVersion,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    typeof assertLease !== "function" ||
    typeof readActive !== "function"
  )
    throw Error("Live routing authority unavailable");
  const assertion = async (expected) => {
    if (
      expected?.sourceSha !== sourceSha ||
      expected.candidateVersionId !== candidateVersionId
    )
      throw Error("Live routing identity changed");
    await assertLease();
    const active = await readActive();
    const bindings = active?.version?.resources?.bindings;
    if (
      active?.id !== candidateVersionId ||
      active.version?.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${sourceSha}` ||
      !Array.isArray(bindings) ||
      new Set(bindings.map((b) => b?.name)).size !== bindings.length
    )
      throw Error("Live version unconfirmed");
    const get = (name) => bindings.find((b) => b.name === name);
    if (
      get("WORKER_VERSION_METADATA")?.type !== "version_metadata" ||
      get("RANGE_BROWSER")?.type !== "browser" ||
      [
        "LARGE_UPLOADS_ENABLED",
        "LARGE_OFFICE_UPLOADS_ENABLED",
        "LARGE_IMAGE_UPLOADS_ENABLED",
        "LARGE_RANGE_UPLOADS_ENABLED",
      ].some(
        (name) =>
          get(name)?.type !== "plain_text" || get(name)?.text !== "true",
      )
    )
      throw Error("Live bindings unconfirmed");
    await assertLease();
  };
  routeAssertions.add(assertion);
  return assertion;
}
// The closed 100% version and staged 0% version must both be the exact same
// reviewed gateway source. The active gateway rejects the candidate-only path
// before touching D1/R2 if the override is lost. A legacy active Worker is not
// sufficient; install the closed gateway version first by the normal release.
export function createStagedWriteRouteAssertion({
  sourceSha,
  activeVersionId,
  candidateVersionId,
  assertLease,
  readStaged = readZeroTrafficCandidate,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(activeVersionId ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    activeVersionId === candidateVersionId ||
    typeof assertLease !== "function" ||
    typeof readStaged !== "function"
  )
    throw Error("Candidate routing authority unavailable");
  const assertion = async (expected) => {
    if (
      expected?.sourceSha !== sourceSha ||
      expected.candidateVersionId !== candidateVersionId
    )
      throw Error("Candidate routing identity changed");
    await assertLease();
    const staged = await readStaged(activeVersionId, candidateVersionId);
    const check = (item, id, enabled) => {
      const version = item?.version,
        bindings = version?.resources?.bindings;
      if (
        item?.id !== id ||
        version?.annotations?.["workers/message"] !==
          `UNNC Study 1.1 ${sourceSha}` ||
        !Array.isArray(bindings) ||
        new Set(bindings.map((b) => b?.name)).size !== bindings.length
      )
        return false;
      const lookup = (name) => bindings.find((row) => row.name === name);
      return (
        lookup("WORKER_VERSION_METADATA")?.type === "version_metadata" &&
        lookup("RANGE_BROWSER")?.type === "browser" &&
        lookup("LARGE_RANGE_UPLOADS_ENABLED")?.type === "plain_text" &&
        lookup("LARGE_RANGE_UPLOADS_ENABLED")?.text ===
          (enabled ? "true" : "false")
      );
    };
    if (
      !check(staged?.active, activeVersionId, false) ||
      !check(staged?.candidate, candidateVersionId, true)
    )
      throw Error("Candidate staged gateway unconfirmed");
    await assertLease();
  };
  routeAssertions.add(assertion);
  return assertion;
}

export function createRangeCandidateRequest({
  sourceSha,
  candidateVersionId,
  origin = productionOrigin,
  request = fetch,
  assertWriteRoute,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
      candidateVersionId ?? "",
    ) ||
    typeof request !== "function"
  )
    throw Error("Exact candidate identity required");
  const base = new URL(origin);
  if (base.origin !== origin || base.protocol !== "https:")
    throw Error("Candidate origin unavailable");
  let poisoned = false;
  const send = async (pathname, init = {}) => {
    if (poisoned)
      throw Error("Candidate request outcome requires reconciliation");
    const url = new URL(pathname, base);
    if (url.origin !== base.origin || !url.pathname.startsWith("/"))
      throw Error("Candidate request origin mismatch");
    url.pathname = `/__range_candidate/v1/${candidateVersionId}/${sourceSha}${url.pathname}`;
    const headers = new Headers(init.headers);
    headers.set(
      "Cloudflare-Workers-Version-Overrides",
      workerName + '="' + candidateVersionId + '"',
    );
    headers.set("Cache-Control", "no-cache, no-store");
    let response;
    try {
      response = await request(url, {
        ...init,
        headers,
        redirect: "manual",
        cache: "no-store",
      });
    } catch {
      poisoned = true;
      throw Error("Candidate request outcome requires reconciliation");
    }
    if (
      response.headers.get("X-Workbench-Worker-Version") !==
        candidateVersionId ||
      response.headers.get("X-Workbench-Commit") !== sourceSha
    ) {
      poisoned = true;
      await response.body?.cancel().catch(() => {});
      throw Error(
        "Candidate response version unconfirmed; reconcile any mutation",
      );
    }
    return response;
  };
  return async (pathname, init = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    if (!["GET", "POST"].includes(method))
      throw Error("Candidate method unsupported");
    if (method === "POST") {
      // A version override can be stripped. Only a caller that independently
      // proves the active/staged routing and the active gateway may dispatch.
      // Without that control-plane proof, stop before sending any bytes.
      if (
        typeof assertWriteRoute !== "function" ||
        !routeAssertions.has(assertWriteRoute)
      )
        throw Error("Candidate write route unconfirmed");
      await assertWriteRoute({ sourceSha, candidateVersionId });
      const check = await send("/api/public/app-version");
      if (!check.ok || (await check.json())?.commit !== sourceSha) {
        poisoned = true;
        throw Error("Candidate preflight unconfirmed");
      }
    }
    return send(pathname, init);
  };
}
