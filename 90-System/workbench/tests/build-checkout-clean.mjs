import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assertCleanBuildCheckout } from "../build/version-plugin.mjs";

test("build identity requires a clean checkout, including untracked files", () => {
  const cwd = mkdtempSync(join(tmpdir(), "build-identity-"));
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "ignore" });
  try {
    git("init", "-q");
    writeFileSync(join(cwd, "source"), "original");
    git("add", "source");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "baseline",
    );
    assert.doesNotThrow(() => assertCleanBuildCheckout(cwd));
    writeFileSync(join(cwd, "source"), "modified");
    assert.throws(() => assertCleanBuildCheckout(cwd), /未提交变更/);
    git("checkout", "--", "source");
    writeFileSync(join(cwd, "new-source"), "untracked");
    assert.throws(() => assertCleanBuildCheckout(cwd), /未提交变更/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
