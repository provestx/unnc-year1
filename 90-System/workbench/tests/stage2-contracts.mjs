// Contract validation only; synthetic fixtures, no production/paid model calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage2-contracts-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
for (const [entry, name] of [
  ["lib/stage2-contracts.ts", "contracts"],
  ["tests/fixtures/stage2-adapters.ts", "adapters"],
]) {
  await build({
    entryPoints: [path.join(app, entry)],
    outfile: path.join(temp, name + ".mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
  });
}
const c = await import(pathToFileURL(path.join(temp, "contracts.mjs")));
const f = await import(pathToFileURL(path.join(temp, "adapters.mjs")));

test("AI draft is strict and provider stays synthetic/disabled", async () => {
  assert.equal(f.syntheticDraftProvider.provider, "deepseek");
  assert.equal(f.syntheticDraftProvider.mode, "synthetic");
  assert.deepEqual(
    c.aiDraftSchema.parse(await f.syntheticDraftProvider.classify({})),
    f.syntheticDraft,
  );
  await assert.rejects(f.disabledDraftProvider.classify({}), /MODEL_DISABLED/);
});
test("untrusted model authority, storage references and nested extra fields are rejected", () => {
  for (const change of [
    (d) => {
      d.ownerId = f.syntheticAccountId;
    },
    (d) => {
      d.classification.role = "administrator";
    },
    (d) => {
      d.classification.privateStorageKey = "private/source.pdf";
    },
    (d) => {
      d.tasks[0].deadline.owner = "legacy:admin";
    },
    (d) => {
      d.tasks[0].evidence[0].cleanRef = "private/source.pdf";
    },
  ]) {
    const draft = structuredClone(f.syntheticDraft);
    change(draft);
    assert.equal(c.aiDraftSchema.safeParse(draft).success, false);
  }
});
test("malformed enums, IDs and excessive model output are rejected", () => {
  for (const change of [
    (d) => {
      d.classification.term = "Autumn";
    },
    (d) => {
      d.classification.courseId = "ECON";
    },
    (d) => {
      d.tasks[0].title = "x".repeat(201);
    },
    (d) => {
      d.tasks[0].evidence[0].page = 0;
    },
    (d) => {
      d.tasks = Array(31).fill(d.tasks[0]);
    },
    (d) => {
      d.warnings = ["x".repeat(501)];
    },
  ]) {
    const draft = structuredClone(f.syntheticDraft);
    change(draft);
    assert.equal(c.aiDraftSchema.safeParse(draft).success, false);
  }
});
test("confirmation binds operation, intake and draft revisions, never client owner/hash", () => {
  const input = {
    contractVersion: c.CONTRACT_VERSION,
    operationId: "44444444-4444-4444-8444-444444444444",
    expectedRevision: "intake-2",
    intakeId: "55555555-5555-4555-8555-555555555555",
    draftRevision: "draft-1",
    classification: f.syntheticDraft.classification,
    tasks: f.syntheticDraft.tasks,
  };
  assert.deepEqual(c.confirmationSchema.parse(input), input);
  for (const extra of [
    { ownerId: f.syntheticAccountId },
    { requestHash: "0".repeat(64) },
    { capabilities: ["platform:admins:assign"] },
  ]) {
    assert.equal(
      c.confirmationSchema.safeParse({ ...input, ...extra }).success,
      false,
    );
  }
  assert.equal(
    c.confirmationSchema.safeParse({ ...input, draftRevision: "" }).success,
    false,
  );
});
test("username case is retained while original 5–15 ASCII input constraint holds", () => {
  assert.equal(c.usernameInput.parse("Alice_1"), "Alice_1");
  for (const invalid of ["abcd", "a".repeat(16), "用户123", "hello-world"]) {
    assert.equal(c.usernameInput.safeParse(invalid).success, false);
  }
});
test("route matrix has no wildcard writes or shared-answer mutation", () => {
  const seen = new Set();
  for (const route of c.STAGE2_ROUTES) {
    const key = route.method + " " + route.path;
    assert.equal(seen.has(key), false);
    seen.add(key);
    assert.equal(route.path.includes("*"), false);
    assert.equal(route.path.startsWith("/api/local/v2/"), true);
    if (route.method === "POST" && route.scope !== "exact-version") {
      assert.notEqual(route.capability, "authenticated");
    }
  }
  assert.equal(seen.has("POST /api/local/v2/sessions/grade"), false);
  assert.equal(seen.has("POST /api/local/v2/admins/assign"), true);
});
test("mock A boundary supplies own UUID and denies role appointment", async () => {
  const principal = await f.syntheticIdentityPort.resolve(
    new Request("https://synthetic.invalid"),
  );
  assert.deepEqual(await f.syntheticIdentityPort.taskScope(principal), {
    ownerId: f.syntheticAccountId,
    source: "provided",
  });
  const route = c.STAGE2_ROUTES.find(
    (r) => r.path === "/api/local/v2/admins/assign",
  );
  await assert.rejects(
    f.syntheticIdentityPort.authorize(principal, route),
    /FORBIDDEN/,
  );
});
test("committed and reclaimed states cannot be resumed; failed/cancelled revalidate", () => {
  assert.deepEqual(c.INTAKE_TRANSITIONS.committed, []);
  assert.deepEqual(c.INTAKE_TRANSITIONS.reclaimed, []);
  assert.deepEqual(c.INTAKE_TRANSITIONS.reclaim_pending, ["reclaimed"]);
  assert.equal(c.INTAKE_TRANSITIONS.failed.includes("validating"), true);
  assert.equal(c.INTAKE_TRANSITIONS.cancelled.includes("validating"), true);
  assert.equal(c.INTAKE_TRANSITIONS.cancelled.includes("committed"), false);
});
