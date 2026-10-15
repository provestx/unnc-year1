import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

test("legacy staged CLI arguments close at the operator opt-in gate before config, study reads or transport", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage10-cli-"));
  try {
    const preload =
      "data:text/javascript," +
      encodeURIComponent(
        'globalThis.fetch=()=>{throw Error("synthetic-network-forbidden")}',
      );
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        preload,
        path.resolve(import.meta.dirname, "../scripts/publish-cloud.mjs"),
        "--yes",
        "--code-only",
        "--retain-production-assets",
        "--deploy-retained-version",
        "--expected-commit=" + "c".repeat(40),
        "--expected-version=1.0.0",
        "--staged-version-id=bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb",
        "--baseline-sha256=" + "a".repeat(64),
      ],
      {
        cwd: temp,
        encoding: "utf8",
        env: {
          ...process.env,
          STUDY_ROOT: path.join(temp, "absent-study"),
          CLOUDFLARE_API_TOKEN: "synthetic-never-used",
          UNNC_APPROVE_1_0_BINDINGS: "false",
          UNNC_RETAINED_BASELINE: "{",
          UNNC_RETAINED_VERSION_ID: "invalid-environment-input",
        },
      },
    );
    assert.equal(child.error, undefined);
    assert.equal(child.signal, null);
    assert.equal(child.status, 1);
    assert.match(
      child.stderr,
      /1\.0 retained release requires the explicit binding opt-in and three operator flags/,
    );
    assert.doesNotMatch(
      child.stderr,
      /synthetic-never-used|invalid-environment-input/,
    );
    assert.doesNotMatch(
      child.stderr,
      /synthetic-network-forbidden|ENOENT|SyntaxError/,
    );
    assert.deepEqual(fs.readdirSync(temp), []);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
