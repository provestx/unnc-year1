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

test("direct code-only publishing stops before snapshot, build, lease, migration or upload", (t) => {
  const raw = path.join(app, "dist/server/wrangler.json");
  const valid = JSON.stringify({
    fileAssets: { file: { url: "/__private/retained.txt" } },
  });
  const scenarios = [
    ["missing", undefined],
    ["invalid", "malformed snapshot"],
    ["valid", valid],
  ];
  // After a build, exercise the actual Vite output in an isolated directory too.
  if (fs.existsSync(raw)) {
    scenarios.push(["built", valid]);
    t.diagnostic("Including real dist/server/wrangler.json");
  }
  const fence =
    "data:text/javascript," +
    encodeURIComponent(`
      import fs from "node:fs";
      import cp from "node:child_process";
      import { syncBuiltinESMExports } from "node:module";
      const stop = () => { throw new Error("forbidden-publish-io") };
      globalThis.fetch = cp.spawnSync = stop;
      const read = fs.readFileSync;
      fs.readFileSync = (file, ...args) => String(file).endsWith("snapshot.json") ? stop() : read(file, ...args);
      syncBuiltinESMExports();
    `);
  for (const [name, snapshot] of scenarios) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-code-only-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const state = path.join(temp, ".sites-runtime/cloud/snapshot.json");
    const asset = path.join(temp, "dist/client/__private/retained.txt");
    const config = path.join(temp, "dist/server/wrangler.json");
    if (snapshot) {
      fs.mkdirSync(path.dirname(state), { recursive: true });
      fs.writeFileSync(state, snapshot);
      fs.mkdirSync(path.dirname(asset), { recursive: true });
      fs.writeFileSync(asset, "synthetic private asset");
    }
    if (name === "built") {
      fs.mkdirSync(path.dirname(config), { recursive: true });
      fs.copyFileSync(raw, config);
    }
    for (const optIn of ["false", "true"]) {
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          fence,
          path.join(app, "scripts/publish-cloud.mjs"),
          "--code-only",
          "--yes",
        ],
        {
          cwd: temp,
          encoding: "utf8",
          env: {
            HOME: temp,
            CLOUDFLARE_API_TOKEN: "synthetic-token-never-used",
            UNNC_LEASE_OWNER: "synthetic-owner-never-used",
            UNNC_APPROVE_1_0_BINDINGS: optIn,
          },
        },
      );
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /直部署已停用.*Publish site.*npm run deploy:quick/,
      );
      assert.doesNotMatch(result.stderr, /forbidden-publish-io/);
      assert.doesNotMatch(result.stderr, message);
      if (snapshot) {
        assert.equal(fs.readFileSync(state, "utf8"), snapshot);
        assert.equal(fs.readFileSync(asset, "utf8"), "synthetic private asset");
      } else assert.deepEqual(fs.readdirSync(temp), []);
      if (name === "built")
        assert.deepEqual(fs.readFileSync(config), fs.readFileSync(raw));
      else assert.equal(fs.existsSync(config), false);
    }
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
  assert.match(publish, /run: npm run deploy:quick/);
  assert.doesNotMatch(
    publish,
    /run: node scripts\/(?:node|browser)-regression\.mjs/,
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
