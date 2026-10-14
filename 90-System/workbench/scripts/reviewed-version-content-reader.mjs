// Trusted server composition supplies the only transport. No implicit fetch,
// credentials, environment inputs, alternate target, or latest-version fallback.
const target = Object.freeze({
  accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
  workerName: "unncstudy-workbench",
});
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail = () => {
  throw new Error("Reviewed version content unavailable; release closed");
};
const discard = (value) => {
  if (value instanceof Response && value.body)
    value.body.cancel().catch(() => {});
};

export function createReviewedVersionContentReader(options = {}) {
  let request;
  try {
    request = options.request;
  } catch {
    fail();
  }
  if (typeof request !== "function") fail();
  // request is an explicitly injected read-only capability, captured once.
  return Object.freeze({
    async read(tuple, options = {}) {
      let response;
      let aborted;
      let signal;
      try {
        signal = options.signal;
        const saved = structuredClone(tuple);
        if (
          !saved ||
          Object.keys(saved).sort().join(",") !==
            "accountId,versionId,workerName" ||
          saved.accountId !== target.accountId ||
          saved.workerName !== target.workerName ||
          !uuid.test(saved.versionId) ||
          !(signal instanceof AbortSignal) ||
          signal.aborted
        )
          fail();
        // Wrangler 4.92.0 parseModules uses this exact version-selecting route.
        const url =
          "https://api.cloudflare.com/client/v4/accounts/" +
          target.accountId +
          "/workers/scripts/" +
          target.workerName +
          "/content/v2?version=" +
          saved.versionId;
        const cancelled = new Promise((_, reject) => {
          aborted = () => reject(new Error("Read cancelled"));
          signal.addEventListener("abort", aborted, { once: true });
        });
        const reading = Promise.resolve().then(() => {
          if (signal.aborted) fail();
          return request(
            url,
            Object.freeze({ method: "GET", redirect: "error", signal }),
          );
        });
        // A late response from an uncooperative injected transport is discarded.
        reading.then(
          (value) => {
            if (signal.aborted) discard(value);
          },
          () => {},
        );
        response = await Promise.race([reading, cancelled]);
        if (
          signal.aborted ||
          !(response instanceof Response) ||
          response.status !== 200 ||
          response.redirected ||
          (response.url && response.url !== url) ||
          !response.body ||
          !response.headers.get("cf-entrypoint") ||
          !/^multipart\/form-data;\s*boundary=/.test(
            response.headers.get("content-type") || "",
          )
        )
          fail();
        // Keep the complete stream intact. The existing loader/verifier owns
        // bounded multipart parsing, module-set/byte checks and body cancellation.
        return response;
      } catch {
        discard(response);
        fail();
      } finally {
        if (aborted) signal.removeEventListener("abort", aborted);
      }
    },
  });
}
