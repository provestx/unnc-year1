import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { childOutcome, regressionProvenance } from "./node-regression.mjs";

// Both workflow entry points execute this implementation. No credentials or
// dispatch are needed; all database and browser fixtures are disposable/local.
export function checkReleaseSource({
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
  }).trim();
  if (
    !/^[a-f0-9]{40}$/.test(env.EXPECTED_SOURCE_SHA || "") ||
    head !== env.EXPECTED_SOURCE_SHA
  )
    throw Error("Expected source SHA differs from actual checkout");
  if (env.GITHUB_SHA && head !== env.GITHUB_SHA)
    throw Error("Event SHA differs from actual checkout");
  if (
    env.GITHUB_ACTIONS === "true" &&
    (env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch")
  )
    throw Error("Release validation requires an exact main dispatch");
  return head;
}

export async function runReleaseValidation({
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnSync,
  select,
  provenance = regressionProvenance,
} = {}) {
  const head = checkReleaseSource({ cwd, env });
  const directory = path.resolve(
    cwd,
    env.REGRESSION_EVIDENCE_DIR || "outputs/targeted",
  );
  fs.mkdirSync(directory, { recursive: true });
  fs.mkdirSync(path.join(cwd, "outputs/regression"), { recursive: true });
  if (!env.STUDY_ROOT) throw Error("An isolated STUDY_ROOT is required");
  fs.mkdirSync(env.STUDY_ROOT, { recursive: true });
  const childEnv = { ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const report = {
    head,
    runId: env.GITHUB_RUN_ID || null,
    runAttempt: env.GITHUB_RUN_ATTEMPT || null,
    phase: "selection",
    commands: [],
    result: "running",
  };
  const save = () =>
    fs.writeFileSync(
      path.join(directory, "result.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
  const command = (phase, executable, args, timeout = 180000) => {
    report.phase = phase;
    save();
    const outcome = childOutcome(
      spawn(executable, args, {
        cwd,
        env: childEnv,
        stdio: "inherit",
        timeout,
      }),
    );
    report.commands.push({ phase, executable, args, ...outcome });
    save();
    if (outcome.exitCode !== 0)
      throw Error(
        `Release validation failed at ${phase}: ${JSON.stringify(outcome)}`,
      );
  };
  const stableTests = (phase, run) => {
    const before = provenance(cwd, childEnv, true);
    try {
      run();
    } finally {
      const after = provenance(cwd, childEnv, true);
      const stable = JSON.stringify(before) === JSON.stringify(after);
      report.provenance ??= {};
      report.provenance[phase] = { before, after, stable };
      save();
      if (!stable)
        throw Error(
          `Source, dependencies or tested build changed during ${phase}`,
        );
    }
  };
  try {
    if (!select) {
      const { resolveReleaseBaseline, selectCandidateRegression } =
        await import("./related-regression.mjs");
      select = async () => {
        const baseline = await resolveReleaseBaseline({});
        return selectCandidateRegression({
          cwd,
          head,
          base: baseline.base,
          kind: "release",
          baselineReason: baseline.reason,
        });
      };
    }
    report.selection = await select();
    save();
    command(
      "install",
      "npm",
      [
        "ci",
        "--workspaces=false",
        "--include=dev",
        "--include=optional",
        "--no-audit",
        "--no-fund",
      ],
      480000,
    );
    for (const task of ["test:release-docs", "test:release-runtime"])
      command(task, "npm", ["run", task]);
    command("typescript", "npm", ["exec", "tsc", "--", "--noEmit"]);
    command("lint", "npm", ["run", "lint"]);
    command("format", "npm", ["run", "format:check"]);
    command(
      "chromium-install",
      "npm",
      ["exec", "playwright", "--", "install", "--with-deps", "chromium"],
      300000,
    );
    command("chromium-executable", process.execPath, [
      "--input-type=module",
      "-e",
      "import fs from 'node:fs';import {chromium} from 'playwright';const p=chromium.executablePath();if(!fs.statSync(p).isFile()||/headless[_-]shell/.test(p))throw Error('Complete Chromium required');fs.writeFileSync('outputs/targeted/chromium.json',JSON.stringify({executable:p}));",
    ]);
    const chromiumPath = path.join(cwd, "outputs/targeted/chromium.json");
    if (fs.existsSync(chromiumPath))
      childEnv.CHROMIUM_EXECUTABLE = JSON.parse(
        fs.readFileSync(chromiumPath),
      ).executable;
    command("build", "npm", ["run", "build"], 480000);
    const manifest = {
      ...provenance(cwd, childEnv, true),
      runId: report.runId,
      runAttempt: report.runAttempt,
      validationScope: env.RELEASE_VALIDATION_SCOPE || "targeted-main",
      fullRegression: report.selection.fullRegression,
      selection: report.selection,
    };
    const manifestPath = path.join(cwd, "outputs/regression/build.json");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    // Seal original bytes before the retained fixture changes build bindings.
    command("seal-original-build", "tar", [
      "-czf",
      "outputs/workbench-build.tar.gz",
      "dist",
    ]);
    if (report.selection.nodeFiles.length)
      stableTests("selected-node", () =>
        command(
          "selected-node",
          process.execPath,
          [
            "--test",
            report.selection.fullRegression
              ? "--test-concurrency=2"
              : "--test-concurrency=1",
            ...report.selection.nodeFiles,
          ],
          1800000,
        ),
      );
    if (report.selection.browserFiles.length) {
      command("retained-fixture", process.execPath, [
        "scripts/prepare-retained-test-build.mjs",
      ]);
      // The fixture deliberately adjusts bindings; establish its own baseline
      // after wrapping, then retain the same before/after stability safeguard.
      stableTests("selected-browser", () => {
        for (const file of report.selection.browserFiles)
          command("selected-browser", process.execPath, [file]);
      });
    }
    report.result = "success";
    report.phase = "complete";
    manifest.validation = { result: report.result, commands: report.commands };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    save();
    if (env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `Validated ${head}; baseline ${report.selection.base || "unknown (broad fallback)"}; ${report.selection.nodeFiles.length} Node and ${report.selection.browserFiles.length} browser files. Selection reasons and actual command results are in the validation artifact. Original build sealed once.\n`,
      );
    return report;
  } catch (error) {
    report.result = "failure";
    report.error = error.message;
    save();
    throw error;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    if (process.argv[2] === "check-source") checkReleaseSource();
    else if (process.argv[2] === "validate") await runReleaseValidation();
    else
      throw Error(
        "Usage: node scripts/release-validation.mjs check-source|validate",
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
