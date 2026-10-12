// Real temporary Git repositories with synthetic content; no remote requests.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const guard = path.resolve(
  import.meta.dirname,
  "../../scripts/local-study-pre-push.py",
);
test("local protection stops old main publishing but permits backup branches and a reviewed disabled publisher", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-push-guard-"));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: temp, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (name, body) => {
    const file = path.join(temp, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  const commit = () => {
    git("add", ".");
    git("commit", "-m", "Synthetic fixture");
    return git("rev-parse", "HEAD");
  };
  const check = (local, remote, destination = "refs/heads/main") =>
    spawnSync("/usr/bin/python3", [guard], {
      cwd: temp,
      encoding: "utf8",
      input: `refs/heads/local ${local} ${destination} ${remote}\n`,
    });
  try {
    git("init", "-q");
    git("config", "user.name", "Synthetic");
    git("config", "user.email", "synthetic@example.test");
    write(
      ".github/workflows/publish-site.yml",
      "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n",
    );
    write("10-Semester-1/SYNTH/lecture.txt", "retained synthetic original");
    const remote = commit();
    write("10-Semester-1/SYNTH/lecture.txt", "synthetic new intake");
    const intake = commit();
    const blocked = check(intake, remote);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /远端 main 仍会自动发布/);
    assert.equal(
      check(intake, remote, "refs/heads/local-study-backup").status,
      0,
    );
    // Non-website records still have their normal backup path.
    write("90-System/Logs/synthetic.md", "synthetic Notion result");
    const logs = commit();
    assert.equal(check(logs, intake).status, 0);
    write(".github/workflows/publish-site.yml", "on:\n  workflow_dispatch:\n");
    const reviewed = commit();
    write("10-Semester-1/SYNTH/lecture.txt", "synthetic later intake");
    const next = commit();
    assert.equal(check(next, reviewed).status, 0);
    assert.equal(check(next, "f".repeat(40)).status, 1);
    assert.equal(
      fs.readFileSync(
        path.join(temp, "10-Semester-1/SYNTH/lecture.txt"),
        "utf8",
      ),
      "synthetic later intake",
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
