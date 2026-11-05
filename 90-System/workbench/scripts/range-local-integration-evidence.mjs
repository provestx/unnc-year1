// Execute the reviewed isolated integration in this release process. This is
// evidence of local SQLite/R2, local Chromium and a synthetic model only.
import { execFileSync, spawnSync } from "node:child_process";

export async function verifyLocalRangeIntegration({
  sourceSha,
  run = spawnSync,
  git = execFileSync,
  env = process.env,
} = {}) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha ?? ""))
    throw Error("Exact range integration source required");
  const check = () => {
    if (
      git("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !==
        sourceSha ||
      git("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
        encoding: "utf8",
      }).trim()
    )
      throw Error("Range integration checkout changed");
  };
  check();
  const safeEnv = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !/(?:TOKEN|SECRET|API_KEY)/i.test(key),
    ),
  );
  const result = run(
    process.execPath,
    [
      "--test",
      "--test-reporter=tap",
      "--test-name-pattern=100 MB mixed PDF range",
      "tests/phase15-production-model-ports.mjs",
    ],
    {
      env: safeEnv,
      encoding: "utf8",
      timeout: 180000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (
    result.error ||
    result.status !== 0 ||
    typeof result.stdout !== "string" ||
    !/^# tests 1$/m.test(result.stdout) ||
    !/^# pass 1$/m.test(result.stdout) ||
    !/^# fail 0$/m.test(result.stdout) ||
    !/^# skipped 0$/m.test(result.stdout) ||
    !/^ok 1 - D1: 100 MB mixed PDF range /m.test(result.stdout)
  )
    throw Error("Isolated 100 MB range integration unconfirmed");
  check();
  return Object.freeze({
    sourceSha,
    uploadBytes: 100_000_000,
    archived: true,
    retrieved: true,
    localBrowser: true,
    rangeConfiguration: true,
    syntheticModel: true,
  });
}
