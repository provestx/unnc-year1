// The caller supplies an already authenticated Playwright page and the existing
// release lease. The controller never reads cookies, session tokens or CSRF.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mixedPdfPages } from "../tests/fixtures/synthetic-large-pdf.mjs";
import { productionOrigin, workerName } from "./release-backup.mjs";
import { createStagedWriteRouteAssertion } from "./range-candidate-request.mjs";
import {
  registerExistingOwnerCandidate,
  unregisterExistingOwnerCandidate,
  registerCandidateOperation,
  completeCandidateOperation,
} from "./range-candidate-registration.mjs";

async function prepareBrowserAssets(dir) {
  const bytes = mixedPdfPages(2, 10_000_000),
    sample = mixedPdfPages(2, 10_000_000 + 100_000_000 - bytes.length);
  if (sample.length !== 100_000_000)
    throw Error("Synthetic 100 MB PDF unavailable");
  const file = path.join(dir, "candidate-acceptance.pdf");
  fs.writeFileSync(file, sample, { mode: 0o600 });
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
    platform: "browser",
    format: "iife",
    globalName: "UNNCRangeAcceptance",
    write: false,
  });
  return { file, script: bundle.outputFiles[0].text };
}

export async function verifyOwnerBrowserCandidateAcceptance({
  page,
  sourceSha,
  candidateVersionId,
  activeVersionId,
  leaseOwner,
  runId,
  courseId,
  assertLease,
  registerOwner = registerExistingOwnerCandidate,
  unregisterOwner = unregisterExistingOwnerCandidate,
  registerOperation = registerCandidateOperation,
  complete = completeCandidateOperation,
  makeRouteAssertion = createStagedWriteRouteAssertion,
  prepareAssets = prepareBrowserAssets,
} = {}) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (
    !page ||
    typeof page.url !== "function" ||
    typeof page.evaluate !== "function" ||
    typeof page.route !== "function" ||
    typeof page.unroute !== "function" ||
    !uuid.test(courseId ?? "") ||
    typeof assertLease !== "function" ||
    new URL(page.url()).origin !== productionOrigin
  )
    throw Error("Authenticated owner browser and course required");
  const identity = await readOwnerBrowserIdentity(page);
  const accountId = identity.id;
  const verify = makeRouteAssertion({
    sourceSha,
    activeVersionId,
    candidateVersionId,
    assertLease,
  });
  await verify({ sourceSha, candidateVersionId });
  const ownerRegistration = await registerOwner({
    sourceSha,
    candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    assertLease,
  });
  const operationId = await registerOperation({
    sourceSha,
    candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    assertLease,
  });
  return await runOwnerBrowserOperation({
    page,
    sourceSha,
    candidateVersionId,
    activeVersionId,
    leaseOwner,
    runId,
    courseId,
    assertLease,
    accountId,
    verify,
    ownerRegistration,
    operationId,
    complete,
    unregisterOwner,
    prepareAssets,
  });
}

export async function readOwnerBrowserIdentity(page) {
  if (
    !page ||
    typeof page.url !== "function" ||
    typeof page.evaluate !== "function" ||
    new URL(page.url()).origin !== productionOrigin
  )
    throw Error("Authenticated owner browser and course required");
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  // Only non-secret account metadata crosses the browser/controller boundary.
  const identity = await page.evaluate(async () => {
    const response = await fetch("/auth/me", {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) throw Error("Owner browser session unavailable");
    const body = await response.json();
    return {
      id: body.account?.id,
      username: body.account?.username,
      role: body.account?.role,
    };
  });
  if (
    !uuid.test(identity?.id ?? "") ||
    String(identity.username).toLowerCase() !== "provest" ||
    identity.role !== "user"
  )
    throw Error("Existing provest browser session required");
  return identity;
}

async function runOwnerBrowserOperation({
  page,
  sourceSha,
  candidateVersionId,
  activeVersionId,
  leaseOwner,
  runId,
  courseId,
  assertLease,
  accountId,
  verify,
  ownerRegistration,
  operationId,
  complete,
  unregisterOwner,
  prepareAssets,
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owner-range-acceptance-"));
  const inputId = `candidate-file-${randomUUID()}`;
  const routePattern = "**/__range_candidate/v1/**";
  let routeError;
  const handler = async (route) => {
    try {
      const req = route.request(),
        url = new URL(req.url());
      if (
        url.origin !== productionOrigin ||
        !url.pathname.startsWith(
          `/__range_candidate/v1/${candidateVersionId}/${sourceSha}/`,
        )
      )
        throw Error("Candidate route identity changed");
      if (req.method() === "POST")
        await verify({ sourceSha, candidateVersionId });
      await route.continue();
    } catch (error) {
      routeError = error;
      await route.abort("blockedbyclient");
    }
  };
  try {
    const { file, script } = await prepareAssets(dir);
    await page.route(routePattern, handler);
    await page.evaluate((id) => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = id;
      input.hidden = true;
      document.body.append(input);
    }, inputId);
    await page.locator(`#${inputId}`).setInputFiles(file);
    await page.addScriptTag({ content: script });
    const result = await page.evaluate(
      async ({
        inputId: id,
        operationId: operation,
        runId: run,
        leaseOwner: lease,
        accountId: account,
        courseId: course,
        sourceSha: sha,
        candidateVersionId: candidate,
        workerName: worker,
      }) => {
        const me = await fetch("/auth/me", {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
        });
        if (!me.ok) throw Error("Owner session expired");
        const session = await me.json();
        if (
          session.account?.id !== account ||
          String(session.account?.username).toLowerCase() !== "provest" ||
          session.account?.role !== "user" ||
          !session.csrfToken
        )
          throw Error("Owner session changed");
        const file = document.getElementById(id)?.files?.[0];
        if (!file || file.size !== 100_000_000)
          throw Error("Synthetic PDF unavailable");
        let poisoned = false;
        const send = async (pathname, init = {}) => {
          if (poisoned)
            throw Error("Candidate request requires reconciliation");
          const target = new URL(String(pathname), location.origin);
          if (target.origin !== location.origin)
            throw Error("Candidate origin changed");
          target.pathname = `/__range_candidate/v1/${candidate}/${sha}${target.pathname}`;
          const headers = new Headers(init.headers);
          headers.set(
            "Cloudflare-Workers-Version-Overrides",
            `${worker}="${candidate}"`,
          );
          headers.set("X-Range-Acceptance-Run", run);
          headers.set("X-Range-Acceptance-Lease", lease);
          headers.set("Cache-Control", "no-cache, no-store");
          let response;
          try {
            response = await fetch(target, {
              ...init,
              headers,
              credentials: "same-origin",
              cache: "no-store",
              redirect: "error",
            });
          } catch {
            poisoned = true;
            throw Error("Candidate request requires reconciliation");
          }
          if (
            response.headers.get("X-Workbench-Worker-Version") !== candidate ||
            response.headers.get("X-Workbench-Commit") !== sha
          ) {
            poisoned = true;
            await response.body?.cancel();
            throw Error("Candidate response version unconfirmed");
          }
          return response;
        };
        const browserFetch = async (url, init = {}) => {
          if ((init.method ?? "GET").toUpperCase() === "POST") {
            const check = await send("/api/public/app-version");
            if (!check.ok || (await check.json())?.commit !== sha) {
              poisoned = true;
              throw Error("Candidate preflight unconfirmed");
            }
          }
          return send(url, init);
        };
        return window.UNNCRangeAcceptance.acceptRangeCandidate({
          file,
          operationId: operation,
          runId: run,
          leaseOwner: lease,
          accountId: account,
          courseId: course,
          csrfToken: session.csrfToken,
          signal: AbortSignal.timeout(20 * 60_000),
          fetch: browserFetch,
        });
      },
      {
        inputId,
        operationId,
        runId,
        leaseOwner,
        accountId,
        courseId,
        sourceSha,
        candidateVersionId,
        workerName,
      },
    );
    if (routeError)
      throw Error("Candidate route verification failed; reconcile operation");
    await complete({
      sourceSha,
      candidateVersionId,
      runId,
      leaseOwner,
      accountId,
      operationId,
      result,
      assertLease,
    });
    await unregisterOwner({
      accountId,
      expiresAt: ownerRegistration?.expiresAt,
      leaseOwner,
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
  } finally {
    await page.unroute(routePattern, handler).catch(() => {});
    await page
      .evaluate((id) => {
        document.getElementById(id)?.remove();
        delete window.UNNCRangeAcceptance;
      }, inputId)
      .catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
