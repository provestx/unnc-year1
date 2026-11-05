// Actual candidate acceptance uses the same upload and archive clients as the
// application. Credentials are supplied only in memory by the release runner.
import { createRequire } from "node:module";
import { mixedPdfPages } from "../tests/fixtures/synthetic-large-pdf.mjs";
import {
  registerCandidateOperation,
  completeCandidateOperation,
} from "./range-candidate-registration.mjs";
import {
  createRangeCandidateRequest,
  createStagedWriteRouteAssertion,
} from "./range-candidate-request.mjs";

export function assertRangeAcceptanceInputs(env = process.env) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (
    !uuid.test(env.RANGE_ACCEPTANCE_ACCOUNT_ID ?? "") ||
    !uuid.test(env.RANGE_ACCEPTANCE_COURSE_ID ?? "") ||
    !/^__Host-workbench=v2\.[a-f0-9]{64}$/.test(
      env.RANGE_ACCEPTANCE_COOKIE ?? "",
    ) ||
    typeof env.RANGE_ACCEPTANCE_CSRF !== "string" ||
    !env.RANGE_ACCEPTANCE_CSRF ||
    env.RANGE_ACCEPTANCE_CSRF.length > 1024
  )
    throw Error(
      "Registered smoke session and persisted acceptance input required",
    );
}

export async function verifyRangeCandidateAcceptance({
  sourceSha,
  candidateVersionId,
  activeVersionId,
  leaseOwner,
  runId,
  assertLease,
  env = process.env,
} = {}) {
  assertRangeAcceptanceInputs(env);
  const accountId = env.RANGE_ACCEPTANCE_ACCOUNT_ID;
  const courseId = env.RANGE_ACCEPTANCE_COURSE_ID;
  const cookie = env.RANGE_ACCEPTANCE_COOKIE;
  const csrfToken = env.RANGE_ACCEPTANCE_CSRF;
  if (
    !accountId ||
    !courseId ||
    !cookie ||
    !csrfToken ||
    !leaseOwner ||
    !runId ||
    typeof assertLease !== "function"
  )
    throw Error(
      "Registered smoke session and persisted acceptance input required",
    );
  const verify = createStagedWriteRouteAssertion({
    sourceSha,
    activeVersionId,
    candidateVersionId,
    assertLease,
  });
  await verify({ sourceSha, candidateVersionId });
  const operationId = await registerCandidateOperation({
    sourceSha,
    candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    assertLease,
  });
  const sampleLength = mixedPdfPages(2, 10_000_000).length;
  const bytes = mixedPdfPages(2, 10_000_000 + 100_000_000 - sampleLength);
  if (bytes.length !== 100_000_000)
    throw Error("Synthetic 100 MB PDF unavailable");
  const file = new File([bytes], "candidate-acceptance.pdf", {
    type: "application/pdf",
  });
  const send = createRangeCandidateRequest({
    sourceSha,
    candidateVersionId,
    assertWriteRoute: verify,
    request: (url, init) => {
      const headers = new Headers(init.headers);
      headers.set("Cookie", cookie);
      headers.set("Origin", url.origin);
      headers.set("X-Range-Acceptance-Run", runId);
      headers.set("X-Range-Acceptance-Lease", leaseOwner);
      return fetch(url, { ...init, headers });
    },
  });
  const fetcher = (url, init) => send(String(url), init);
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const bundle = await build({
    entryPoints: [
      new URL("../lib/intake/range-candidate-acceptance.ts", import.meta.url)
        .pathname,
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
  });
  const acceptanceModule = await import(
    "data:text/javascript;base64," +
      Buffer.from(bundle.outputFiles[0].contents).toString("base64")
  );
  const result = await acceptanceModule.acceptRangeCandidate({
    file,
    operationId,
    runId,
    leaseOwner,
    courseId,
    accountId,
    csrfToken,
    signal: AbortSignal.timeout(20 * 60_000),
    fetch: fetcher,
  });
  await completeCandidateOperation({
    sourceSha,
    candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    operationId,
    result,
    assertLease,
  });
  await assertLease();
  return Object.freeze({
    ...result,
    sourceSha,
    candidateVersionId,
    activeVersionId,
    leaseOwner,
    runId,
    actualCandidateVerified: true,
  });
}
