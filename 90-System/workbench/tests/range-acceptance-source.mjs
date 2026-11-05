import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { compareRangeAcceptanceSource } from "../scripts/range-acceptance-source.mjs";
const a = "a".repeat(40),
  b = "b".repeat(40),
  root = "/synthetic";
test("source comparison identifies changed runtime inputs without claiming a remote pass", () => {
  const calls = [];
  const result = compareRangeAcceptanceSource({
    testedSha: a,
    candidateSha: b,
    cwd: root,
    run(command, args, options) {
      calls.push({ command, args, options });
      return args[0] === "diff"
        ? "90-System/workbench/cloud/stage2-modules.ts\0"
        : "";
    },
  });
  assert.deepEqual(result.changed, [
    "90-System/workbench/cloud/stage2-modules.ts",
  ]);
  assert.equal(result.scopedInputsUnchanged, false);
  assert.equal(result.provesRemoteAcceptance, false);
  assert.equal(calls.filter((c) => c.args[0] === "cat-file").length, 2);
});
test("unchanged scope remains narrower than exact-source or acceptance proof", () => {
  const result = compareRangeAcceptanceSource({
    testedSha: a,
    candidateSha: b,
    cwd: root,
    run() {
      return "";
    },
  });
  assert.equal(result.exactSource, false);
  assert.equal(result.scopedInputsUnchanged, true);
  assert.equal(result.provesRemoteAcceptance, false);
  assert.throws(
    () =>
      compareRangeAcceptanceSource({
        testedSha: "a;unsafe",
        candidateSha: b,
        cwd: root,
      }),
    /revisions/,
  );
  assert.throws(
    () =>
      compareRangeAcceptanceSource({
        testedSha: a,
        candidateSha: b,
        cwd: root,
        run() {
          throw Error("missing");
        },
      }),
    /unavailable/,
  );
});

test("nested working directory still compares real repository-root paths", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-source-git-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  const folder = path.join(dir, "90-System/workbench/cloud");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "stage2-modules.ts");
  fs.writeFileSync(file, "first");
  git("add", ".");
  git(
    "-c",
    "user.name=synthetic",
    "-c",
    "user.email=synthetic@example.invalid",
    "commit",
    "-qm",
    "first",
  );
  const first = git("rev-parse", "HEAD");
  fs.writeFileSync(file, "second");
  git("add", ".");
  git(
    "-c",
    "user.name=synthetic",
    "-c",
    "user.email=synthetic@example.invalid",
    "commit",
    "-qm",
    "second",
  );
  const second = git("rev-parse", "HEAD");
  const result = compareRangeAcceptanceSource({
    testedSha: first,
    candidateSha: second,
    cwd: path.join(dir, "90-System/workbench"),
  });
  assert.deepEqual(result.changed, [
    "90-System/workbench/cloud/stage2-modules.ts",
  ]);
  assert.equal(result.scopedInputsUnchanged, false);
});
