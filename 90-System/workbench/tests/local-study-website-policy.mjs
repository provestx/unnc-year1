// Synthetic temporary paths only; no token, real account or network is used.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertLocalStudyWebsiteImportAllowed } from "../scripts/local-study-website-policy.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  root = path.resolve(app, "../.."),
  message = /已停用本地学习资料到网站的导入/;

test("old full-publish and prepare commands stop before reading sources or creating state", () => {
  for (const [script, args] of [
    ["publish-cloud.mjs", ["--yes"]],
    ["publish-cloud.mjs", ["--yes", "--allow-study-import"]],
    ["prepare-cloud.mjs", []],
  ]) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-no-website-"));
    try {
      const snapshot = path.join(temp, ".sites-runtime/cloud/snapshot.json");
      fs.mkdirSync(path.dirname(snapshot), { recursive: true });
      // A retained malformed snapshot proves rejection precedes any parsing.
      fs.writeFileSync(snapshot, "synthetic retained snapshot");
      const privateFile = path.join(temp, "dist/client/__private/retained.txt");
      fs.mkdirSync(path.dirname(privateFile), { recursive: true });
      fs.writeFileSync(privateFile, "synthetic retained asset");
      const result = spawnSync(
        process.execPath,
        [path.join(app, "scripts", script), ...args],
        {
          cwd: temp,
          encoding: "utf8",
          env: {
            ...process.env,
            STUDY_ROOT: path.join(temp, "nonexistent-study-root"),
            WORKBENCH_STATE: path.join(temp, "must-not-create"),
            // Synthetic values only: even a configured old caller is refused.
            CLOUDFLARE_API_TOKEN: "synthetic-token-never-used",
            UNNC_LEASE_OWNER: "synthetic-owner-never-used",
          },
        },
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, message);
      assert.equal(fs.existsSync(path.join(temp, "must-not-create")), false);
      assert.equal(fs.existsSync(path.join(temp, "node_modules")), false);
      assert.equal(
        fs.readFileSync(snapshot, "utf8"),
        "synthetic retained snapshot",
      );
      assert.equal(
        fs.readFileSync(privateFile, "utf8"),
        "synthetic retained asset",
      );
      assert.equal(
        fs.existsSync(path.join(temp, ".sites-runtime/cloud/seed.sql")),
        false,
      );
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
});

test("direct import policy rejects without an override", () => {
  assert.throws(() => assertLocalStudyWebsiteImportAllowed(), message);
});

test("code-only preserves the existing missing-asset safeguard", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-code-only-"));
  try {
    const result = spawnSync(
      process.execPath,
      [path.join(app, "scripts/publish-cloud.mjs"), "--code-only", "--yes"],
      {
        cwd: temp,
        encoding: "utf8",
        env: {
          ...process.env,
          WORKBENCH_STATE: path.join(temp, "synthetic-state"),
        },
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /还没有完整发布过，不能只发布代码/);
    assert.doesNotMatch(result.stderr, message);
    assert.equal(fs.existsSync(path.join(temp, "dist")), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("study pushes cannot trigger a website publish while independent study schedules remain", () => {
  const publish = fs.readFileSync(
      path.join(root, ".github/workflows/publish-site.yml"),
      "utf8",
    ),
    backup = fs.readFileSync(
      path.join(root, ".github/workflows/codex-study-backup.yml"),
      "utf8",
    ),
    prompt = fs.readFileSync(
      path.join(root, "90-System/cloud-backup/prompt.md"),
      "utf8",
    );
  assert.doesNotMatch(publish, /^  push:/m);
  assert.match(publish, /^  workflow_dispatch:/m);
  assert.match(publish, /run: node scripts\/release-1-1\.mjs/);
  assert.doesNotMatch(
    publish,
    /node-regression\.mjs|browser-regression\.mjs|npm run build/,
  );
  assert.match(backup, /cron: '45 23 \* \* \*'/);
  assert.match(backup, /cron: '45 14 \* \* \*'/);
  assert.doesNotMatch(prompt, /运行`gh workflow run publish-site\.yml/);
  assert.match(prompt, /Notion/);
  assert.match(prompt, /日历/);
});

test("old staged arguments cannot bypass the explicit operator opt-in or cause production reads", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-invalid-baseline-"));
  try {
    const forbidNetwork =
      "data:text/javascript," +
      encodeURIComponent(
        'globalThis.fetch=()=>{throw new Error("synthetic-network-forbidden")}',
      );
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        forbidNetwork,
        path.join(app, "scripts/publish-cloud.mjs"),
        "--code-only",
        "--retain-production-assets",
        "--deploy-retained-version",
        "--yes",
      ],
      {
        cwd: temp,
        encoding: "utf8",
        env: {
          ...process.env,
          CLOUDFLARE_API_TOKEN: "synthetic-token-never-used",
          UNNC_RETAINED_VERSION_ID: "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb",
          UNNC_RETAINED_BASELINE: "{",
        },
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /retained release requires the explicit binding opt-in and three operator flags/,
    );
    assert.doesNotMatch(result.stderr, /synthetic-network-forbidden/);
    assert.deepEqual(fs.readdirSync(temp), []);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("retained deployment without explicit binding opt-in cannot build, upload or read study files", () => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-no-staged-release-"),
  );
  try {
    const env = { ...process.env, STUDY_ROOT: path.join(temp, "absent-study") };
    delete env.UNNC_RETAINED_VERSION_ID;
    delete env.UNNC_RETAINED_BASELINE;
    const result = spawnSync(
      process.execPath,
      [
        path.join(app, "scripts/publish-cloud.mjs"),
        "--code-only",
        "--retain-production-assets",
        "--deploy-retained-version",
        "--yes",
      ],
      { cwd: temp, encoding: "utf8", env },
    );
    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /retained release requires the explicit binding opt-in and three operator flags/,
    );
    assert.equal(fs.existsSync(path.join(temp, "dist")), false);
    assert.equal(fs.existsSync(path.join(temp, ".sites-runtime")), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
