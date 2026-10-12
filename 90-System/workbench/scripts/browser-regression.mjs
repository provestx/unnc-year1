import { spawnSync } from "node:child_process";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
// Tests use disposable local Workers/D1 or loopback mocks with synthetic data.
// Keep the list explicit so missing critical flows fail CI instead of disappearing.
const tests = [
  "workbench",
  "practice-refresh",
  "practice-read-timeout",
  "practice-close-confirmation",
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
];
const env = {
  ...process.env,
  CHROMIUM_EXECUTABLE:
    process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
};
for (const name of tests) {
  const result = spawnSync(process.execPath, [`tests/browser/${name}.mjs`], {
    env,
    stdio: "inherit",
    timeout: 180000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
