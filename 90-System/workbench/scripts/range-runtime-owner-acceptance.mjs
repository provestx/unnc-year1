// Runtime commands only: no Network/Fetch/Storage CDP domains are enabled.
// Cookies and CSRF stay in the browser and are sent only by its own fetch.
import { createRequire } from "node:module";
import { productionOrigin } from "./release-backup.mjs";
import { createStagedWriteRouteAssertion } from "./range-candidate-request.mjs";
import {
  registerExistingOwnerCandidate,
  unregisterExistingOwnerCandidate,
  registerCandidateOperation,
  completeCandidateOperation,
  readCompletedCandidateOperation,
} from "./range-candidate-registration.mjs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const allowed = new Set([
  "/api/local/v2/intake/large-start",
  "/api/local/v2/intake/large-part",
  "/api/local/v2/intake/large-finish",
  "/api/local/v2/intake/large-publish",
  "/api/local/v2/intake/candidate-advance",
  "/api/local/v2/intake/candidate-receipt",
]);

export async function openBrowser(
  endpoint,
  request = fetch,
  Socket = WebSocket,
) {
  let address;
  try {
    address = new URL(endpoint);
  } catch {
    throw Error("Existing local browser endpoint required");
  }
  if (
    address.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(address.hostname) ||
    !address.port ||
    address.username ||
    address.password ||
    address.pathname !== "/" ||
    address.search ||
    address.hash
  )
    throw Error("Existing local browser endpoint required");
  const response = await request(new URL("/json/list", address), {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error("Browser page inventory unavailable");
  const list = await response.json();
  if (!Array.isArray(list)) throw Error("Browser page inventory unavailable");
  const pages = list.filter((item) => {
    try {
      return (
        item?.type === "page" && new URL(item.url).origin === productionOrigin
      );
    } catch {
      return false;
    }
  });
  if (pages.length !== 1)
    throw Error("Exactly one existing workbench page required");
  let url;
  try {
    url = new URL(pages[0].webSocketDebuggerUrl);
  } catch {
    throw Error("Local browser page endpoint unavailable");
  }
  if (
    url.protocol !== "ws:" ||
    url.hostname !== address.hostname ||
    url.port !== address.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/devtools\/page\/[A-Za-z0-9_-]+$/.test(url.pathname)
  )
    throw Error("Local browser page endpoint unavailable");
  const socket = new Socket(url.href);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Browser connection timed out")),
      5000,
    );
    socket.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(Error("Browser connection unavailable"));
    };
  });
  let counter = 0;
  const send = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++counter;
      const timer = setTimeout(
        () => reject(Error("Browser evaluation timed out")),
        15000,
      );
      socket.onmessage = (event) => {
        try {
          const reply = JSON.parse(String(event.data));
          if (reply.id !== id) return;
          clearTimeout(timer);
          if (reply.error || reply.result?.exceptionDetails)
            reject(Error("Browser evaluation failed"));
          else resolve(reply.result?.result);
        } catch {
          clearTimeout(timer);
          reject(Error("Browser evaluation failed"));
        }
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(Error("Browser connection unavailable"));
      };
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) =>
    (
      await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        silent: true,
      })
    )?.value;
  const openHandle = async (expression) => {
    const objectId = (
      await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: false,
        silent: true,
      })
    )?.objectId;
    if (typeof objectId !== "string" || !objectId)
      throw Error("Browser control unavailable");
    return objectId;
  };
  const invoke = async (objectId, method, argument) => {
    if (!["status", "permit", "cancel"].includes(method))
      throw Error("Invalid browser control method");
    return (
      await send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: `function(value){return this.${method}(value)}`,
        arguments: [{ value: argument ?? null }],
        returnByValue: true,
        silent: true,
      })
    )?.value;
  };
  const release = async (objectId) => {
    await send("Runtime.releaseObject", { objectId });
  };
  return { evaluate, openHandle, invoke, release, close: () => socket.close() };
}

export async function verifyRuntimeOwnerCandidateAcceptance({
  endpoint,
  sourceSha,
  candidateVersionId,
  activeVersionId,
  leaseOwner,
  runId,
  courseId,
  assertLease,
  open = openBrowser,
  registerOwner = registerExistingOwnerCandidate,
  unregisterOwner = unregisterExistingOwnerCandidate,
  registerOperation = registerCandidateOperation,
  complete = completeCandidateOperation,
  readCompletion = readCompletedCandidateOperation,
  makeRouteAssertion = createStagedWriteRouteAssertion,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 20 * 60_000,
  buildScript,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    !uuid.test(activeVersionId ?? "") ||
    !uuid.test(courseId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    typeof assertLease !== "function"
  )
    throw Error("Exact owner acceptance identity required");
  const browser = await open(endpoint);
  let handle;
  try {
    const identity = await browser.evaluate(
      `(async()=>{try{if(location.origin!==${JSON.stringify(productionOrigin)})return null;const r=await fetch('/auth/me',{credentials:'same-origin',cache:'no-store',redirect:'error'});if(!r.ok)return null;const v=await r.json();return {id:v.account?.id,username:v.account?.username,role:v.account?.role}}catch{return null}})()`,
    );
    if (
      !uuid.test(identity?.id ?? "") ||
      String(identity.username).toLowerCase() !== "provest" ||
      identity.role !== "user" ||
      Object.keys(identity).sort().join(",") !== "id,role,username"
    )
      throw Error("Existing provest browser session required");
    const accountId = identity.id;
    const verify = makeRouteAssertion({
      sourceSha,
      activeVersionId,
      candidateVersionId,
      assertLease,
    });
    await verify({ sourceSha, candidateVersionId });
    const registration = await registerOwner({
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
    if (!uuid.test(operationId ?? ""))
      throw Error("Candidate operation unavailable");
    if (!buildScript) {
      const require = createRequire(import.meta.url);
      const { build } = createRequire(require.resolve("wrangler/package.json"))(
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
      operationId,
      accountId,
      courseId,
    };
    handle = await browser.openHandle(
      `(()=>{${script}\nreturn UNNCRuntimeAcceptance.startRuntimeAcceptance(${JSON.stringify(input)})})()`,
    );
    const deadline = Date.now() + timeoutMs;
    let last = 0,
      result;
    while (Date.now() < deadline) {
      await assertLease();
      const status = await browser.invoke(handle, "status");
      if (
        !status ||
        !["running", "waiting", "done", "failed"].includes(status.state) ||
        !Number.isSafeInteger(status.sequence)
      )
        throw Error("Browser acceptance status unavailable");
      if (status.state === "failed")
        throw Error("Browser acceptance requires reconciliation");
      if (status.state === "done") {
        result = status.result;
        break;
      }
      if (status.state === "waiting") {
        if (status.sequence !== last + 1 || !allowed.has(status.path))
          throw Error("Browser acceptance request unconfirmed");
        await verify({ sourceSha, candidateVersionId });
        if ((await browser.invoke(handle, "permit", status.sequence)) !== true)
          throw Error("Browser acceptance permit unconfirmed");
        last = status.sequence;
      }
      await pause(250);
    }
    if (
      result?.uploadBytes !== 100_000_000 ||
      result?.archived !== true ||
      result?.retrieved !== true ||
      !uuid.test(result?.intakeId ?? "") ||
      !uuid.test(result?.materialVersionId ?? "") ||
      !/^[a-f0-9]{64}$/.test(result?.originalSha256 ?? "") ||
      Object.keys(result).sort().join(",") !==
        "archived,intakeId,materialVersionId,originalSha256,retrieved,uploadBytes"
    )
      throw Error("Browser acceptance result unconfirmed");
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
    const committed = await readCompletion({
      sourceSha,
      candidateVersionId,
      runId,
      leaseOwner,
      accountId,
      operationId,
      assertLease,
    });
    if (
      committed?.intakeId !== result.intakeId ||
      committed?.materialVersionId !== result.materialVersionId ||
      committed?.originalSha256 !== result.originalSha256
    )
      throw Error("Candidate completion readback unconfirmed");
    await unregisterOwner({
      accountId,
      expiresAt: registration?.expiresAt,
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
    if (handle) {
      await browser.invoke(handle, "cancel").catch(() => {});
      await browser.release(handle).catch(() => {});
    }
    browser.close();
  }
}
