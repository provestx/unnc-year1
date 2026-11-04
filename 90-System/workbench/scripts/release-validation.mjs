import { spawnSync, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function checkReleaseSource({
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
  }).trim();
  if (env.EXPECTED_SOURCE_SHA && env.EXPECTED_SOURCE_SHA !== head)
    throw new Error("Expected source SHA differs from actual checkout");
  return head;
}

export function runReleaseValidation({
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnSync,
} = {}) {
  const result = spawn(
    process.platform === "win32" ? "npm.cmd" : "npm",
    ["run", "build"],
    {
      cwd,
      env: {
        ...env,
        CLOUDFLARE_DEPLOY: "1",
        CLOUDFLARE_CF_FETCH_ENABLED: "false",
      },
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Build failed (${result.status ?? result.signal})`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === "check-source") checkReleaseSource();
  else if (process.argv[2] === "validate") runReleaseValidation();
  else throw new Error("Expected check-source or validate");
}
