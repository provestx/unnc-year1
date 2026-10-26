// Local Miniflare D1 and synthetic model responses only; no production resources.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dns from "node:dns";
import dgram from "node:dgram";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-strict-output-d1-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { Miniflare } = require("miniflare");
const bundle = path.join(temp, "followups.mjs");
// The adapter and its synthetic WeakMap binding share this single module graph.
await build({
  stdin: {
    contents: [
      'export {generateFollowups,loadFollowups} from "./cloud/followups.ts";',
      'export {bindSyntheticModelCompletion} from "./cloud/model-egress.ts";',
    ].join("\n"),
    resolveDir: app,
    sourcefile: "synthetic-strict-d1-entry.ts",
    loader: "ts",
  },
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
});
const adapters = await import(pathToFileURL(bundle));

function loopbackNetworkOnly() {
  const state = { externalAttempts: 0, externalCompleted: 0, loopbackCalls: 0 };
  const hosts = new Set(["127.0.0.1", "::1"]);
  const deny = () => {
    state.externalAttempts++;
    const error = new Error("OUTBOUND_DISABLED");
    error.code = "OUTBOUND_DISABLED";
    throw error;
  };
  function host(value) {
    if (!hosts.has(value)) deny();
    state.loopbackCalls++;
  }
  function port(value) {
    if (typeof value === "string" && !/^\d+$/.test(value)) deny();
    if (
      !Number.isSafeInteger(Number(value)) ||
      Number(value) < 1 ||
      Number(value) > 65535
    )
      deny();
  }
  function tcpArguments(args) {
    // net.createConnection forwards Node's normalized [options, callback] array.
    const values = Array.isArray(args[0]) ? args[0] : args;
    const first = values[0];
    if (first && typeof first === "object") {
      if (first.path !== undefined || first.socketPath !== undefined) deny();
      host(first.host);
      port(first.port);
    } else {
      port(first);
      host(typeof values[1] === "string" ? values[1] : undefined);
    }
  }
  for (const name of ["connect", "createConnection"]) {
    const original = net[name];
    net[name] = function (...args) {
      tcpArguments(args);
      return original.apply(this, args);
    };
  }
  const socketConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    tcpArguments(args);
    return socketConnect.apply(this, args);
  };
  function httpArguments(args) {
    const first = args[0];
    let target;
    if (typeof first === "string") {
      // Check the literal authority before URL can normalize alternate IPv4 forms.
      if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/.test(first))
        deny();
      const url = new URL(first);
      target = {
        hostname: url.hostname === "[::1]" ? "::1" : url.hostname,
        protocol: url.protocol,
      };
    } else if (first instanceof URL) {
      target = {
        hostname: first.hostname === "[::1]" ? "::1" : first.hostname,
        protocol: first.protocol,
      };
    } else if (first && typeof first === "object") {
      target = { ...first };
    } else deny();
    if (args[1] && typeof args[1] === "object")
      target = { ...target, ...args[1] };
    if (target.path && target.path.startsWith("http")) deny();
    if (
      target.socketPath !== undefined ||
      (target.protocol !== undefined && target.protocol !== "http:")
    )
      deny();
    if (target.host !== undefined) host(target.host);
    if (target.hostname !== undefined) host(target.hostname);
    if (target.host === undefined && target.hostname === undefined) deny();
  }
  for (const name of ["request", "get"]) {
    const original = http[name];
    http[name] = function (...args) {
      httpArguments(args);
      return original.apply(this, args);
    };
    https[name] = deny;
  }
  globalThis.fetch = deny;
  tls.connect = deny;
  tls.TLSSocket.prototype.connect = deny;
  const lookup = dns.lookup;
  dns.lookup = function (hostname, ...args) {
    host(hostname);
    return lookup.call(this, hostname, ...args);
  };
  const promisedLookup = dns.promises.lookup;
  dns.promises.lookup = function (hostname, ...args) {
    host(hostname);
    return promisedLookup.call(this, hostname, ...args);
  };
  const queries = [
    "lookupService",
    "resolve",
    "resolve4",
    "resolve6",
    "resolveAny",
    "resolveCaa",
    "resolveCname",
    "resolveMx",
    "resolveNaptr",
    "resolveNs",
    "resolvePtr",
    "resolveSoa",
    "resolveSrv",
    "resolveTlsa",
    "resolveTxt",
    "reverse",
  ];
  for (const target of [
    dns,
    dns.promises,
    dns.Resolver.prototype,
    dns.promises.Resolver.prototype,
  ]) {
    for (const name of queries)
      if (typeof target[name] === "function") target[name] = deny;
  }
  dgram.createSocket = deny;
  dgram.Socket.prototype.connect = deny;
  dgram.Socket.prototype.send = deny;
  return state;
}
// Regression tripwire for this process. Miniflare's synchronous proxy runs in
// its own thread with its generated http://127.0.0.1 runtime URL; no model code
// or caller-selected destination is passed to that thread. Workerd also denies
// all outbound fetches below. This is local integration evidence, not a sandbox.
const network = loopbackNetworkOnly();
let workerEgress = 0;
let mf;
after(async () => {
  try {
    await mf?.dispose();
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
    assert.equal(
      network.externalAttempts,
      0,
      "attempted a non-loopback network destination",
    );
    assert.equal(network.externalCompleted, 0);
    assert.equal(workerEgress, 0, "Worker attempted network egress");
  }
});

const model = "deepseek-flash";
const expected = ["Explain B?", "Explain C?"];
const questionFixture = () => ({
  id: "SYNTH-W03-RQ01",
  course: "SYNTH",
  week: "Week03",
  short: "Synthetic concepts",
  question: "Explain A, B and C.",
  originalQuestion: "Explain A, B and C.",
  revisedQuestion: "1. Explain B? 2. Explain C?",
  revisionBasis: "A 已答对，B 和 C 未答。",
  drillEvidence: {
    verdict: "部分正确",
    gaps: "缺少 B 和 C 的解释。",
    basis: "SYNTHETIC BASIS",
  },
  mastery: "模糊",
  streak: 0,
  last: "2026-10-12",
  next: "2026-10-15",
  active: true,
  due: false,
});
function response(value) {
  return Response.json({
    model,
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify(value) },
      },
    ],
  });
}
test("followups: local Miniflare D1 failure, retry, cache reuse and load with external egress disabled", async (t) => {
  mf = new Miniflare({
    modules: true,
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    cf: false,
    d1Databases: ["DB"],
    d1Persist: false,
    script:
      "export default {fetch(){return new Response('SYNTHETIC_LOCAL_ONLY')}}",
    outboundService: async () => {
      workerEgress++;
      return new Response("OUTBOUND_DISABLED", { status: 503 });
    },
  });
  const db = await mf.getD1Database("DB");
  const env = { DB: db };
  let sends = 0;
  let revisions = 0;
  adapters.bindSyntheticModelCompletion(env, async (body) => {
    assert.equal(body.model, model);
    assert.equal(body.stream, false);
    assert.deepEqual(body.thinking, { type: "enabled" });
    assert.equal(body.reasoning_effort, "low");
    sends++;
    return response(
      sends === 1
        ? { questions: expected, answer: "Unexpected business field" }
        : { questions: expected },
    );
  });
  const run = () =>
    adapters.generateFollowups(env, questionFixture(), async () => {
      revisions++;
      return "SYNTHETIC_SOURCE_ONLY. Explain B and C.";
    });
  await assert.rejects(run());
  const failed = await db
    .prepare("SELECT status,questions FROM recall_followups")
    .first();
  assert.equal(failed.status, "failed");
  assert.equal(failed.questions, null);
  assert.deepEqual(await run(), { nextQuestions: expected });
  assert.deepEqual(await run(), { nextQuestions: expected });
  const ready = await db
    .prepare("SELECT status,questions FROM recall_followups")
    .first();
  assert.equal(ready.status, "ready");
  assert.deepEqual(JSON.parse(ready.questions), expected);
  const question = questionFixture();
  await adapters.loadFollowups(env, [question]);
  assert.deepEqual(question.drillQuestions, expected);
  assert.equal(question.drillReason, "");
  assert.equal(sends, 2);
  assert.equal(revisions, 2);
  assert.equal(network.externalAttempts, 0);
  assert.equal(network.externalCompleted, 0);
  assert.equal(workerEgress, 0);
  t.diagnostic(
    JSON.stringify({ network, workerEgress, syntheticModelSends: sends }),
  );
});
