// Run on the machine with the existing provest browser session. The protocol
// uses only Runtime commands; cookies and CSRF are never read by this process.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { openBrowser } from "./range-runtime-owner-acceptance.mjs";
import { productionOrigin } from "./release-backup.mjs";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const allowed = new Set([
  "/api/local/v2/intake/large-start",
  "/api/local/v2/intake/large-part",
  "/api/local/v2/intake/large-finish",
  "/api/local/v2/intake/large-publish",
  "/api/local/v2/intake/candidate-advance",
  "/api/local/v2/intake/candidate-receipt",
]);
export async function runRemoteBrowser({
  endpoint,
  sourceSha,
  candidateVersionId,
  runId,
  leaseOwner,
  accountId,
  operationId,
  courseId,
  open = openBrowser,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 14 * 60_000,
  buildScript,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    !uuid.test(accountId ?? "") ||
    !uuid.test(operationId ?? "") ||
    !uuid.test(courseId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "")
  )
    throw Error("Exact browser acceptance identity required");
  const browser = await open(endpoint);
  let handle;
  try {
    const identity = await browser.evaluate(
      `(async()=>{try{if(location.origin!==${JSON.stringify(productionOrigin)})return null;const r=await fetch('/auth/me',{credentials:'same-origin',cache:'no-store',redirect:'error'});if(!r.ok)return null;const v=await r.json();return {id:v.account?.id,username:v.account?.username,role:v.account?.role}}catch{return null}})()`,
    );
    if (
      identity?.id !== accountId ||
      String(identity.username).toLowerCase() !== "provest" ||
      identity.role !== "user" ||
      Object.keys(identity).sort().join(",") !== "id,role,username"
    )
      throw Error("Existing owner session unavailable");
    if (!buildScript) {
      const require = createRequire(import.meta.url),
        { build } = createRequire(require.resolve("wrangler/package.json"))(
          "esbuild",
        );
      buildScript = async () =>
        (
          await build({
            entryPoints: [
              new URL(
                "../lib/intake/range-runtime-acceptance.ts",
                import.meta.url,
              ).pathname,
            ],
            bundle: true,
            platform: "browser",
            format: "iife",
            globalName: "UNNCRuntimeAcceptance",
            write: false,
          })
        ).outputFiles[0].text;
    }
    const script = await buildScript();
    if (typeof script !== "string" || !script || script.length > 2_000_000)
      throw Error("Browser acceptance code unavailable");
    const input = {
      sourceSha,
      candidateVersionId,
      runId,
      leaseOwner,
      accountId,
      operationId,
      courseId,
    };
    handle = await browser.openHandle(
      `(()=>{${script}\nreturn UNNCRuntimeAcceptance.startRuntimeAcceptance(${JSON.stringify(input)})})()`,
    );
    let last = 0;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const status = await browser.invoke(handle, "status");
      if (!status || !Number.isSafeInteger(status.sequence))
        throw Error("Acceptance state unavailable");
      if (status.state === "failed")
        throw Error("Acceptance requires reconciliation");
      if (status.state === "done") {
        if (
          status.result?.uploadBytes !== 100_000_000 ||
          status.result?.archived !== true ||
          status.result?.retrieved !== true
        )
          throw Error("Acceptance result unavailable");
        return { recorded: true };
      }
      if (status.state === "waiting") {
        if (status.sequence !== last + 1 || !allowed.has(status.path))
          throw Error("Unexpected acceptance mutation");
        if ((await browser.invoke(handle, "permit", status.sequence)) !== true)
          throw Error("Acceptance mutation not confirmed");
        last = status.sequence;
      } else if (status.state !== "running")
        throw Error("Acceptance state unavailable");
      await pause(250);
    }
    throw Error("Acceptance timed out; reconcile before retry");
  } finally {
    if (handle) {
      await browser.invoke(handle, "cancel").catch(() => {});
      await browser.release(handle).catch(() => {});
    }
    browser.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(
      JSON.stringify(await runRemoteBrowser(JSON.parse(process.argv[2] ?? ""))),
    );
  } catch {
    console.error(
      "Acceptance stopped or outcome uncertain; reconcile before retry.",
    );
    process.exitCode = 1;
  }
}
