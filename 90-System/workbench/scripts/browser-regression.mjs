import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { childOutcome, regressionEvidence } from "./node-regression.mjs";
// Tests use disposable local Workers/D1 or loopback mocks with synthetic data.
// Keep the list explicit so missing critical flows fail CI instead of disappearing.
export const browserRegressionNames = Object.freeze([
  "workbench",
  "practice-refresh",
  "practice-prompt-once",
  "tasks-and-archives",
  "site-tasks",
  "navigation",
  "navigation-guard",
  "practice-delete",
  "privacy",
  "multiuser-accounts",
  "course-history",
  "task-details",
  "session-revalidation",
  "password-reset",
  "stage2-access-tasks-ui",
  "stage2-access-audit-ui",
  "stage2-access-assignment-ui",
  "stage2-intake-ui",
  "stage2-joint-preview",
  "stage2-review-recovery",
  "stage6-maintenance",
  "stage6-focus-scope",
  "stage7-draft-leave",
  "stage6-workspace-recovery",
  "stage6-material-lifecycle-recovery",
  "stage6-private-recovery",
  "stage7-material-integration",
  "question-regeneration-ui",
  "registration-transient",
  "native-course-navigation-ui",
  "frontend-focus-usability",
  "production-smoke-pdf",
  "pdf-reader-touch",
  "pdf-passive-upload",
  "saved-practice-dialog-layout",
  "learning-history-summary",
  "admin-target-controls",
  "admin-body-directory",
  "site-maintenance-page",
  "login-challenge-recovery",
  "recall-completion",
  "recall-question-navigation",
  "retired-mastery-ui",
  "course-monitor-ui",
  "review-monitor-flow",
  "course-cold-warm",
  "history-cold-warm",
  "monitor-cold-warm",
  "history-background-identity",
  "large-upload-selection",
  "background-provider-scope",
  "queue-visual-continue",
  "today-calendar",
  "calendar-layout-stability",
  "calendar-independent-reads",
  "today-first-paint",
  "learning-continuation",
]);
export function selectBrowserRegression(cwd = process.cwd()) {
  const files = browserRegressionNames.map(
    (name) => `tests/browser/${name}.mjs`,
  );
  for (const file of files)
    if (!fs.statSync(path.join(cwd, file)).isFile())
      throw new Error("Missing browser regression: " + file);
  return files;
}
export async function runBrowserRegression({
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnSync,
} = {}) {
  const files = selectBrowserRegression(cwd);
  console.log("BROWSER_REGRESSION_SELECTED " + JSON.stringify(files));
  const { chromium } = await import(env.PLAYWRIGHT_MODULE || "playwright");
  const childEnv = {
    ...env,
    CHROMIUM_EXECUTABLE: env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
  };
  delete childEnv.NODE_TEST_CONTEXT;
  const evidence = regressionEvidence("browser", files, {
    cwd,
    env: childEnv,
    includeBuild: true,
  });
  for (const file of files) {
    const args = [file];
    const outcome = childOutcome(
      spawn(process.execPath, args, {
        cwd,
        env: childEnv,
        stdio: "inherit",
        timeout: 180000,
      }),
    );
    evidence.report.commands.push({
      executable: process.execPath,
      args,
      ...outcome,
    });
    evidence.save();
    console.log(
      "BROWSER_REGRESSION_RESULT " + JSON.stringify({ file, ...outcome }),
    );
    if (outcome.exitCode !== 0) return evidence.finish(outcome.exitCode);
  }
  return evidence.finish(0);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    if (process.argv.length !== 2)
      throw new Error("Usage: node scripts/browser-regression.mjs");
    process.exitCode = await runBrowserRegression();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
