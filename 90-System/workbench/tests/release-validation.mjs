import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  checkReleaseSource,
  runReleaseValidation,
} from "../scripts/release-validation.mjs";

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "release-validation-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  fs.writeFileSync(path.join(cwd, "source"), "synthetic\n");
  git("add", "source");
  git(
    "-c",
    "user.name=Synthetic",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "source",
  );
  const head = git("rev-parse", "HEAD");
  const env = {
    EXPECTED_SOURCE_SHA: head,
    GITHUB_SHA: head,
    GITHUB_ACTIONS: "true",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_RUN_ID: "23",
    GITHUB_RUN_ATTEMPT: "2",
    STUDY_ROOT: path.join(cwd, "study"),
  };
  return { cwd, env, head };
}
test("wrong source and non-main dispatch reject before any child command", async (t) => {
  const f = fixture(t);
  for (const override of [
    { EXPECTED_SOURCE_SHA: "a".repeat(40) },
    { GITHUB_SHA: "b".repeat(40) },
    { GITHUB_REF: "refs/heads/other" },
    { GITHUB_EVENT_NAME: "push" },
  ]) {
    let invoked = false;
    await assert.rejects(
      runReleaseValidation({
        ...f,
        env: { ...f.env, ...override },
        spawn: () => {
          invoked = true;
        },
      }),
    );
    assert.equal(invoked, false);
    assert.equal(fs.existsSync(path.join(f.cwd, "outputs")), false);
  }
  assert.equal(checkReleaseSource(f), f.head);
});
test("validation failure records the actual child outcome and cannot build or seal", async (t) => {
  const f = fixture(t);
  const commands = [];
  await assert.rejects(
    runReleaseValidation({
      ...f,
      select: async () => ({
        nodeFiles: ["tests/synthetic.mjs"],
        browserFiles: [],
        fullRegression: false,
      }),
      spawn: (executable, args) => {
        commands.push([executable, ...args]);
        return args.includes("test:release-runtime")
          ? { status: null, signal: "SIGTERM" }
          : { status: 0 };
      },
    }),
    /test:release-runtime/,
  );
  const result = JSON.parse(
    fs.readFileSync(path.join(f.cwd, "outputs/targeted/result.json")),
  );
  assert.equal(result.result, "failure");
  assert.equal(result.commands.at(-1).exitCode, 1);
  assert.equal(result.commands.at(-1).signal, "SIGTERM");
  assert.equal(
    commands.some((args) => args.includes("build") || args.includes("tar")),
    false,
  );
  assert.equal(
    fs.existsSync(path.join(f.cwd, "outputs/regression/build.json")),
    false,
  );
});
test("a failed Chromium runtime cannot build or seal an artifact", async (t) => {
  const f = fixture(t);
  const commands = [];
  await assert.rejects(
    runReleaseValidation({
      ...f,
      select: async () => ({
        nodeFiles: [],
        browserFiles: ["tests/browser/synthetic.mjs"],
        fullRegression: false,
      }),
      spawn: (executable, args, options) => {
        commands.push({ executable, args, timeout: options.timeout });
        return args.includes("scripts/verify-chromium-runtime.mjs")
          ? { status: 1 }
          : { status: 0 };
      },
    }),
    /chromium-executable/,
  );
  const installer = commands.find((command) =>
    command.args.includes("chromium"),
  );
  assert.deepEqual(installer.args, [
    "exec",
    "playwright",
    "--",
    "install",
    "--no-shell",
    "chromium",
  ]);
  assert.equal(installer.timeout, 300000);
  assert.equal(
    commands.some(
      ({ executable, args }) => executable === "tar" || args.includes("build"),
    ),
    false,
  );
  const result = JSON.parse(
    fs.readFileSync(path.join(f.cwd, "outputs/targeted/result.json")),
  );
  assert.equal(result.result, "failure");
  assert.equal(result.phase, "chromium-executable");
  assert.equal(
    fs.existsSync(path.join(f.cwd, "outputs/regression/build.json")),
    false,
  );
});

test("Node-only validation does not install or verify Chromium", async (t) => {
  const f = fixture(t);
  const result = await runReleaseValidation({
    ...f,
    select: async () => ({
      nodeFiles: ["tests/synthetic.mjs"],
      browserFiles: [],
      fullRegression: false,
    }),
    spawn: () => ({ status: 0 }),
    provenance: () => ({ actualCheckout: f.head }),
  });
  const phases = result.commands.map((command) => command.phase);
  assert.ok(phases.includes("selected-node"));
  assert.ok(phases.includes("build"));
  assert.ok(!phases.includes("chromium-install"));
  assert.ok(!phases.includes("chromium-executable"));
  assert.ok(!phases.includes("selected-browser"));
});

test("original artifact seals once before fixtures, retains identity and actual wider scope", async (t) => {
  const f = fixture(t);
  const result = await runReleaseValidation({
    ...f,
    select: async () => ({
      base: null,
      nodeFiles: ["tests/synthetic.mjs"],
      browserFiles: ["tests/browser/synthetic.mjs"],
      fullRegression: true,
      reason: "unknown baseline; broad fallback",
    }),
    spawn: () => ({ status: 0 }),
    provenance: () => ({
      actualCheckout: f.head,
      buildHashes: { "dist/server/index.js": "synthetic-hash" },
    }),
  });
  const manifest = JSON.parse(
    fs.readFileSync(path.join(f.cwd, "outputs/regression/build.json")),
  );
  assert.equal(manifest.runId, "23");
  assert.equal(manifest.runAttempt, "2");
  assert.equal(manifest.fullRegression, true);
  assert.equal(manifest.validation.result, "success");
  const phases = result.commands.map((command) => command.phase);
  assert.equal(phases.filter((phase) => phase === "build").length, 1);
  assert.ok(
    phases.indexOf("seal-original-build") < phases.indexOf("retained-fixture"),
  );
  assert.ok(
    phases.indexOf("retained-fixture") < phases.indexOf("selected-browser"),
  );
});

test("a passing test that mutates tested provenance cannot qualify the sealed build", async (t) => {
  const f = fixture(t);
  let reads = 0;
  await assert.rejects(
    runReleaseValidation({
      ...f,
      select: async () => ({
        nodeFiles: ["tests/synthetic.mjs"],
        browserFiles: [],
        fullRegression: false,
      }),
      spawn: () => ({ status: 0 }),
      provenance: () => ({
        actualCheckout: f.head,
        sourceHashes: { source: ++reads < 3 ? "before" : "changed" },
      }),
    }),
    /changed during selected-node/,
  );
  const result = JSON.parse(
    fs.readFileSync(path.join(f.cwd, "outputs/targeted/result.json")),
  );
  assert.equal(result.result, "failure");
  assert.equal(result.provenance["selected-node"].stable, false);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(f.cwd, "outputs/regression/build.json")),
  );
  assert.equal(manifest.validation, undefined);
});

test("selected Node batches cover every file and fail closed on a child error", async (t) => {
  const f = fixture(t);
  const files = Array.from({ length: 17 }, (_, i) => `tests/item-${i}.mjs`);
  const select = async () => ({
    nodeFiles: files,
    browserFiles: [],
    fullRegression: true,
  });
  const provenance = () => ({
    actualCheckout: f.head,
    buildHashes: { test: "fixed" },
  });
  const seen = [];
  const result = await runReleaseValidation({
    ...f,
    select,
    provenance,
    spawn: (executable, args, options) => {
      if (args[0] === "--test") {
        seen.push(...args.slice(2));
        assert.equal(options.timeout, 1800000);
      }
      return { status: 0 };
    },
  });
  assert.deepEqual(seen, files);
  assert.equal(
    result.commands.filter((entry) => entry.phase === "selected-node").length,
    3,
  );
  let batches = 0;
  await assert.rejects(
    runReleaseValidation({
      ...f,
      select,
      provenance,
      spawn: (executable, args) =>
        args[0] === "--test" && ++batches === 2 ? { status: 1 } : { status: 0 },
    }),
    /Release validation failed at selected-node/,
  );
  assert.equal(batches, 2);
  const failed = JSON.parse(
    fs.readFileSync(path.join(f.cwd, "outputs/targeted/result.json")),
  );
  assert.equal(failed.result, "failure");
});
