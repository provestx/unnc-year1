import { spawnSync } from "node:child_process";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
// Every test starts a disposable local Worker and synthetic D1 database.
// Keep the list explicit so missing critical flows fail CI instead of disappearing.
const tests = [
  "workbench",
  "practice-refresh",
  "tasks-and-archives",
  "navigation",
  "practice-delete",
  "privacy",
  "multiuser-accounts",
  "course-history",
  "task-details",
  "session-revalidation",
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
