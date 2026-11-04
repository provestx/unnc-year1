import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  planStaticChecks,
  runStaticChecks,
} from "../scripts/changed-static-check.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "static-plan-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "90-System/workbench");
  fs.mkdirSync(cwd, { recursive: true });
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const write = (name, value) => {
    const target = path.join(cwd, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  };
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("app/item.ts", "export const n = 1;\n");
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  return { cwd, write, commit, base: commit() };
}

test("only existing changed files are checked and command failure propagates", (t) => {
  const f = fixture(t);
  f.write("app/item.ts", "export const n = 2;\n");
  f.write("app/style.css", "body {}\n");
  f.write("docs/note.md", "note\n");
  const head = f.commit();
  const plan = planStaticChecks({ cwd: f.cwd, base: f.base, head });
  assert.equal(plan.mode, "changed");
  assert.deepEqual(plan.lint, ["app/item.ts"]);
  assert.deepEqual(plan.format, ["app/item.ts", "app/style.css"]);
  let args;
  const exit = runStaticChecks({
    cwd: f.cwd,
    kind: "lint",
    env: { RELATED_BASE_SHA: f.base, RELATED_HEAD_SHA: head },
    spawn: (_cmd, a) => {
      args = a;
      return { status: 3 };
    },
  });
  assert.equal(exit, 3);
  assert.ok(args.includes("app/item.ts"));
  assert.ok(!args.includes("app/style.css"));
});

test("shared configuration or unreliable source triggers full checks", (t) => {
  const f = fixture(t);
  f.write("eslint.config.mjs", "export default [];\n");
  const head = f.commit();
  assert.equal(
    planStaticChecks({ cwd: f.cwd, base: f.base, head }).mode,
    "full",
  );
  let args;
  assert.equal(
    runStaticChecks({
      cwd: f.cwd,
      kind: "format",
      env: {},
      spawn: (_cmd, a) => {
        args = a;
        return { status: 0 };
      },
    }),
    0,
  );
  assert.deepEqual(args, ["run", "format:check"]);
  assert.throws(
    () => planStaticChecks({ cwd: f.cwd, base: f.base, head: f.base }),
    /checkout/,
  );
});

test("real changed-file formatting rejects an incorrectly formatted file", (t) => {
  const f = fixture(t);
  const originalModules = fileURLToPath(
    new URL("../node_modules", import.meta.url),
  );
  fs.symlinkSync(originalModules, path.join(f.cwd, "node_modules"), "dir");
  fs.writeFileSync(path.join(f.cwd, ".gitignore"), "node_modules\n");
  f.write("app/item.ts", "export const n=2\n");
  const head = f.commit();
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(
        new URL("../scripts/changed-static-check.mjs", import.meta.url),
      ),
      "format",
    ],
    {
      cwd: f.cwd,
      env: { ...process.env, RELATED_BASE_SHA: f.base, RELATED_HEAD_SHA: head },
      encoding: "utf8",
    },
  );
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /app\/item\.ts/);
});
