import test from "node:test";
import assert from "node:assert/strict";
import { runRemoteBrowser } from "../scripts/range-remote-browser.mjs";
const accountId = "33333333-3333-4333-8333-333333333333",
  context = {
    endpoint: "http://127.0.0.1:9222/",
    sourceSha: "a".repeat(40),
    candidateVersionId: "11111111-1111-4111-8111-111111111111",
    accountId,
    operationId: "44444444-4444-4444-8444-444444444444",
    courseId: "55555555-5555-4555-8555-555555555555",
    runId: "42",
    leaseOwner: "release:42",
  };
function fixture(path = "/api/local/v2/intake/candidate-receipt") {
  const states = [
    { state: "waiting", sequence: 1, path },
    {
      state: "done",
      sequence: 1,
      result: { uploadBytes: 100000000, archived: true, retrieved: true },
    },
  ];
  let permits = 0,
    closed = false;
  const browser = {
    evaluate: async () => ({
      id: accountId,
      username: "provest",
      role: "user",
    }),
    openHandle: async () => "h",
    invoke: async (_h, method) => {
      if (method === "status") return states.shift();
      if (method === "permit") permits++;
      return true;
    },
    release: async () => {},
    close: () => {
      closed = true;
    },
  };
  return {
    input: {
      ...context,
      open: async () => browser,
      buildScript: async () => "var UNNCRuntimeAcceptance={};",
      pause: async () => {},
    },
    counts: () => ({ permits, closed }),
  };
}
test("browser returns only recorded status and permits exact candidate paths", async () => {
  const f = fixture();
  assert.deepEqual(await runRemoteBrowser(f.input), { recorded: true });
  assert.deepEqual(f.counts(), { permits: 1, closed: true });
});
test("browser refuses unexpected mutations before dispatch", async () => {
  const f = fixture("/api/local/v2/admin/maintenance");
  await assert.rejects(
    runRemoteBrowser(f.input),
    /Unexpected acceptance mutation/,
  );
  assert.deepEqual(f.counts(), { permits: 0, closed: true });
});
