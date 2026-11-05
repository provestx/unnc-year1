import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  safeReleaseDiagnostic,
  releaseFailure,
  releaseFailureText,
} from "../scripts/release-safe-diagnostics.mjs";
import {
  cloudflare,
  ReleaseOperationError,
} from "../scripts/release-backup.mjs";
import { OwnerBindingError } from "../scripts/bind-native-owner.mjs";
import { publishRelease } from "../scripts/release-1-1.mjs";
import { emergencyRollback } from "../scripts/release-emergency-rollback.mjs";
const sensitive = "PRIVATE_TOKEN_OR_RESPONSE_MUST_NOT_APPEAR";
const sha = "1".repeat(40),
  tree = "2".repeat(40),
  main = "3".repeat(40);
const noLeak = (text) => assert.ok(!text.includes(sensitive), text);
function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-safe-release-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test("only exact fixed diagnostics and constrained service status messages are emitted", () => {
  for (const [error, phase, code] of [
    [
      new Error(
        "Final integration has no successful exact-scope validation run",
      ),
      "verify-promoted-main",
      "SOURCE_CI_NOT_GREEN",
    ],
    [
      new Error(
        "Required exact-scope validation jobs must pass for this source SHA",
      ),
      "verify-promoted-main",
      "SOURCE_CI_NOT_GREEN",
    ],
    [
      new Error("Tested build does not belong to the release commit"),
      "verify-tested-build",
      "BUILD_IDENTITY_MISMATCH",
    ],
    [
      new OwnerBindingError("OWNER_BINDING_CONFLICT"),
      "prepare-owner",
      "OWNER_BINDING_CONFLICT",
    ],
    [
      new Error("Merged main tree differs from the tested integration source"),
      "verify-promoted-main",
      "PROMOTION_PROVENANCE_FAILED",
    ],
    [
      new Error("Recovery backup is incomplete"),
      "verify-backup",
      "BACKUP_INCOMPLETE",
    ],
    [
      new SyntaxError(`Unexpected token in {"token":"${sensitive}"}`),
      "read-recovery-point",
      "INVALID_JSON",
    ],
    [
      Object.assign(new Error(`/private/${sensitive}`), { code: "ENOENT" }),
      "verify-backup",
      "EVIDENCE_FILE_MISSING",
    ],
    [
      new ReleaseOperationError(
        "Cloudflare POST failed: HTTP 403; codes 10000,unknown",
      ),
      "upload-retained-version",
      "CLOUDFLARE_API_FAILED",
    ],
    [
      new ReleaseOperationError(
        "Wrangler versions deploy 12345678-1234-1234-1234-123456789abc@100% failed (exit 1); private command output suppressed",
      ),
      "select-version",
      "WRANGLER_COMMAND_FAILED",
    ],
    [
      new ReleaseOperationError(
        "Smoke /api/local/v2/learning/grade failed: HTTP 503",
      ),
      "ordinary-account-smoke",
      "SMOKE_HTTP_FAILED",
    ],
    [
      new Error("GitHub CI read failed: HTTP 403"),
      "verify-promoted-main",
      "REMOTE_QUERY_FAILED",
    ],
  ]) {
    const diagnostic = safeReleaseDiagnostic(error, phase);
    assert.equal(diagnostic.code, code);
    assert.equal(diagnostic.phase, phase);
    noLeak(JSON.stringify(diagnostic));
  }
  for (const error of [
    new Error(sensitive),
    new ReleaseOperationError(
      `Cloudflare GET failed: HTTP 403; codes 10000 ${sensitive}`,
    ),
    new ReleaseOperationError(
      `Smoke /api/local/v2/${sensitive} failed: HTTP 503`,
    ),
    Object.assign(new Error(sensitive), {
      code: sensitive,
      release: { phase: sensitive },
    }),
    {
      get message() {
        throw Error(sensitive);
      },
    },
    null,
    sensitive,
  ]) {
    const line = releaseFailureText(error, sensitive);
    assert.match(line, /code=UNKNOWN_FAILURE/);
    noLeak(line);
  }
  const tagged = releaseFailure(
    new Error("Smoke retirement did not read back"),
    "smoke-account-cleanup",
  );
  tagged.message = sensitive; // A later mutation cannot bypass the safe renderer.
  assert.match(releaseFailureText(tagged), /SMOKE_CLEANUP_UNCONFIRMED/);
  noLeak(releaseFailureText(tagged));
});
function publication(t, overrides = {}) {
  let current = { id: "old", version: { annotations: {} } };
  const maintenance = [];
  return {
    maintenance,
    options: {
      sha,
      mainSha: main,
      tree,
      backupDirectory: temporary(t),
      assertLease: async () => {},
      query: async () => ({}),
      readActive: async () => current,
      recordEmergency: async () => {},
      maintenance: async (_query, enabled) => maintenance.push(enabled),
      bindOwner: async () => {},
      prepareSmoke: async () => ({}),
      upload: async () => "candidate",
      assertMain: async () => {},
      select: async (id) => {
        current = { id, version: { annotations: {} } };
      },
      readPublic: async () => {},
      smoke: async () => ({ ai: "passed" }),
      cleanupSmoke: async () => ({ status: "retired-audit-links-preserved" }),
      ...overrides,
    },
  };
}
test("publish errors retain owner/tree/selection/cleanup reasons with maintenance and no raw details", async (t) => {
  const cases = [
    [
      {
        bindOwner: async () => {
          throw new OwnerBindingError("NATIVE_PROVEST_NOT_ACTIVE_UNIQUE");
        },
      },
      "prepare-owner",
      "NATIVE_PROVEST_NOT_ACTIVE_UNIQUE",
    ],
    [
      {
        assertMain: async () => {
          throw Error(
            "Merged main tree differs from the tested integration source",
          );
        },
      },
      "verify-promoted-main",
      "PROMOTION_PROVENANCE_FAILED",
    ],
    [
      {
        prepareSmoke: async () => {
          throw Object.assign(new Error(sensitive), {
            release: { raw: sensitive },
          });
        },
      },
      "prepare-smoke",
      "UNKNOWN_FAILURE",
    ],
    [
      {
        select: async () => {
          throw new ReleaseOperationError(
            "Wrangler versions deploy 12345678-1234-1234-1234-123456789abc@100% failed (exit 1); private command output suppressed",
          );
        },
      },
      "select-version",
      "TRAFFIC_SELECTION_UNCONFIRMED",
    ],
    [
      {
        cleanupSmoke: async () => {
          throw Error(sensitive);
        },
      },
      "smoke-account-cleanup",
      "UNKNOWN_FAILURE",
    ],
  ];
  for (const [overrides, phase, code] of cases) {
    const run = publication(t, overrides);
    await assert.rejects(publishRelease(run.options), (error) => {
      const output = releaseFailureText(error);
      assert.match(output, new RegExp(`phase=${phase}; code=${code}`));
      noLeak(output);
      noLeak(error.message);
      assert.ok(run.maintenance.every(Boolean));
      if (phase === "select-version")
        assert.match(output, /WRANGLER_COMMAND_FAILED/);
      return true;
    });
  }
  const run = publication(t, {
    bindOwner: async () => {
      throw new OwnerBindingError("OWNER_BINDING_CONFLICT");
    },
    cleanupSmoke: async () => {
      throw Error("Smoke retirement did not read back");
    },
  });
  await assert.rejects(publishRelease(run.options), (error) => {
    const output = releaseFailureText(error);
    assert.match(output, /OWNER_BINDING_CONFLICT/);
    assert.match(
      output,
      /phase=smoke-account-cleanup; code=SMOKE_CLEANUP_UNCONFIRMED/,
    );
    assert.match(output, /cleanup=unconfirmed/);
    return true;
  });
});
test("emergency errors distinguish recovery JSON, point provenance, lease and traffic readback", async (t) => {
  const point = {
    version: "1.0",
    versionId: "12345678-1234-1234-1234-123456789abc",
    commit: sha,
  };
  const base = {
    directory: temporary(t),
    query: async () => ({ results: [{ payload: JSON.stringify(point) }] }),
    read: async () => ({
      annotations: { "workers/message": `Approved 1.0 ${sha}` },
    }),
    assertLease: async () => {},
    select: async () => {},
    active: async () => ({ id: point.versionId }),
    readPublic: async () => {},
  };
  for (const [override, phase, code] of [
    [
      { query: async () => ({ results: [{ payload: `{${sensitive}` }] }) },
      "read-recovery-point",
      "INVALID_JSON",
    ],
    [
      { query: async () => ({ results: [] }) },
      "read-recovery-point",
      "RECOVERY_POINT_INVALID",
    ],
    [
      { read: async () => ({}) },
      "verify-recovery-version",
      "RECOVERY_POINT_INVALID",
    ],
    [
      {
        assertLease: async () => {
          throw Error("租约已失效，停止写入并重新拉取核对");
        },
      },
      "verify-recovery-lease",
      "LEASE_INVALID",
    ],
    [
      {
        select: async () => {
          throw new ReleaseOperationError(
            "Cloudflare POST failed: HTTP 403; codes 10000",
          );
        },
        active: async () => ({ id: "old" }),
      },
      "recovery-traffic-readback",
      "TRAFFIC_SELECTION_UNCONFIRMED",
    ],
    [
      {
        readPublic: async () => {
          throw Error("Public release version did not read back");
        },
      },
      "recovery-public-readback",
      "PUBLIC_VERSION_UNCONFIRMED",
    ],
  ])
    await assert.rejects(
      emergencyRollback({ ...base, ...override }),
      (error) => {
        const output = releaseFailureText(error);
        assert.match(output, new RegExp(`phase=${phase}; code=${code}`));
        noLeak(output);
        noLeak(error.message);
        if (phase === "recovery-traffic-readback")
          assert.match(output, /CLOUDFLARE_API_FAILED/);
        return true;
      },
    );
});
function buildFixture(root) {
  for (const dir of [
    "dist/server",
    "dist/client",
    "outputs/release-build/regression",
    "backup",
  ])
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, "package-lock.json"), "lock");
  fs.writeFileSync(path.join(root, "dist/server/index.js"), "worker");
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const record = {
    actualCheckout: sha,
    githubSha: sha,
    gitTree: tree,
    packageLockSha256: digest("lock"),
    buildHashes: { "dist/server/index.js": digest("worker") },
  };
  fs.writeFileSync(
    path.join(root, "outputs/release-build/regression/build.json"),
    JSON.stringify(record),
  );
  return record;
}
test("actual CLI preflights and summaries identify failures without leaking JSON fragments or private paths", (t) => {
  const root = temporary(t),
    record = buildFixture(root),
    summary = path.join(root, "summary.md"),
    manifest = path.join(root, "outputs/release-build/regression/build.json");
  const guard = path.join(root, "deny-network.mjs");
  fs.writeFileSync(
    guard,
    "globalThis.fetch=()=>{throw new Error('Test forbids network')}",
  );
  const run = (script, env = {}, args = []) => {
    fs.writeFileSync(summary, "");
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        guard,
        new URL(`../scripts/${script}`, import.meta.url).pathname,
        ...args,
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_ACTIONS: "true",
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_REF: "refs/heads/main",
          GITHUB_SHA: main,
          RELEASE_SOURCE_SHA: sha,
          RELEASE_SOURCE_TREE: tree,
          RELEASE_BACKUP_DIR: path.join(root, "backup"),
          GITHUB_STEP_SUMMARY: summary,
          CLOUDFLARE_API_TOKEN: sensitive,
          ...env,
        },
      },
    );
    assert.equal(result.status, 1);
    assert.equal(result.signal, null);
    const output =
      result.stdout + result.stderr + fs.readFileSync(summary, "utf8");
    noLeak(output);
    return output;
  };
  assert.match(
    run("release-1-1.mjs", { GITHUB_EVENT_NAME: "push" }),
    /phase=authorize-dispatch; code=USER_DISPATCH_REQUIRED/,
  );
  assert.match(
    run("release-1-1.mjs", { RELEASE_SOURCE_SHA: sensitive }),
    /phase=verify-source; code=SOURCE_IDENTITY_REQUIRED/,
  );
  fs.writeFileSync(manifest, `{${sensitive}`);
  assert.match(
    run("release-1-1.mjs"),
    /phase=verify-tested-build; code=INVALID_JSON/,
  );
  fs.writeFileSync(
    manifest,
    JSON.stringify({ ...record, gitTree: "9".repeat(40) }),
  );
  assert.match(
    run("release-1-1.mjs"),
    /phase=verify-tested-build; code=BUILD_IDENTITY_MISMATCH/,
  );
  fs.writeFileSync(manifest, JSON.stringify(record));
  assert.match(
    run("release-1-1.mjs"),
    /phase=verify-backup; code=EVIDENCE_FILE_MISSING/,
  );
  fs.writeFileSync(path.join(root, "backup/recovery.json"), `{${sensitive}`);
  for (const script of ["release-1-1.mjs", "release-emergency-rollback.mjs"])
    assert.match(run(script), /phase=verify-backup; code=INVALID_JSON/);
  fs.writeFileSync(
    path.join(root, "backup/recovery.json"),
    JSON.stringify({ sha: main, recovery: {} }),
  );
  for (const script of ["release-1-1.mjs", "release-emergency-rollback.mjs"])
    assert.match(run(script), /phase=verify-backup; code=BACKUP_INCOMPLETE/);
  assert.match(
    run("release-emergency-rollback.mjs", {
      GITHUB_EVENT_NAME: "push",
      GITHUB_STEP_SUMMARY: path.join(root, sensitive, "missing.md"),
    }),
    /phase=write-summary; code=EVIDENCE_FILE_MISSING/,
  );
});

import {
  releasePhase,
  SafeReleaseDiagnostic,
} from "../scripts/release-safe-diagnostics.mjs";
test("provider errors report bounded numeric service codes without response text", async () => {
  const logs = [];
  const failure = Object.assign(new ReleaseOperationError("private response"), {
    httpStatus: 400,
    serviceCodes: [1234, "secret", 0, 9999999],
  });
  await assert.rejects(
    releasePhase(
      "container-create",
      () =>
        releasePhase(
          "migration-prepare",
          async () => {
            throw failure;
          },
          { log: (line) => logs.push(line) },
        ),
      { log: (line) => logs.push(line) },
    ),
    (error) =>
      error.code === "PROVIDER_HTTP_400" &&
      error.providerCodes.join(",") === "1234",
  );
  const failures = logs
    .map((line) => JSON.parse(line))
    .filter((line) => line.outcome === "failed");
  assert.equal(failures.length, 2);
  assert.ok(
    failures.every((line) => JSON.stringify(line.providerCodes) === "[1234]"),
  );
  assert.ok(
    logs.every((line) => !line.includes("private") && !line.includes("secret")),
  );
});
test("container error category survives Cloudflare and nested safe diagnostics", async () => {
  const logs = [];
  await assert.rejects(
    releasePhase(
      "container-create",
      () =>
        cloudflare("/synthetic", {}, async () =>
          Response.json(
            {
              success: false,
              error: "SURPASSED_TOTAL_LIMITS",
              details: { secret: sensitive },
              errors: [{ code: 1024, message: sensitive }],
            },
            { status: 400 },
          ),
        ),
      { log: (line) => logs.push(line) },
    ),
    (error) =>
      error.providerKind === "SURPASSED_TOTAL_LIMITS" &&
      error.providerCodes.join(",") === "1024",
  );
  assert.ok(logs.every((line) => !line.includes(sensitive)));
  assert.equal(JSON.parse(logs.at(-1)).providerKind, "SURPASSED_TOTAL_LIMITS");
});
test("diagnostics expose only fixed stage and safe code, never raw secrets", async () => {
  const logs = [];
  await assert.rejects(
    releasePhase(
      "image-verification",
      async () => {
        throw Object.assign(new Error("Authorization: synthetic-secret"), {
          httpStatus: 403,
        });
      },
      { log: (line) => logs.push(line) },
    ),
    (error) =>
      error instanceof SafeReleaseDiagnostic &&
      error.phase === "image-verification" &&
      error.code === "PROVIDER_HTTP_403" &&
      !String(error).includes("synthetic-secret"),
  );
  assert.equal(logs.length, 2);
  assert.ok(logs.every((line) => !line.includes("synthetic-secret")));
  assert.deepEqual(JSON.parse(logs[1]), {
    event: "release-step",
    phase: "image-verification",
    outcome: "failed",
    code: "PROVIDER_HTTP_403",
  });
});
test("known and unknown failures remain distinct without exposing input", async () => {
  const logs = [];
  await assert.rejects(
    releasePhase(
      "legacy-contract",
      async () => {
        throw Error("Image build inputs differ");
      },
      { log: (line) => logs.push(line) },
    ),
    (error) => error.code === "IMAGE_SOURCE_CHANGED",
  );
  await assert.rejects(
    releasePhase(
      "backup",
      async () => {
        throw Object.assign(Error("private/path"), { code: "ENOENT" });
      },
      { log: (line) => logs.push(line) },
    ),
    (error) => error.code === "BACKUP_FILES_MISSING",
  );
  await assert.rejects(
    releasePhase(
      "checkpoint-read",
      async () => {
        throw Error("private input");
      },
      { log: (line) => logs.push(line) },
    ),
    (error) => error.code === "UNCONFIRMED",
  );
  assert.ok(logs.every((line) => !line.includes("private")));
});
