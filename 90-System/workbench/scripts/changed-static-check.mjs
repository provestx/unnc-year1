// PR static checks use the exact base/head diff; manual runs remain full checks.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const sha = /^[a-f0-9]{40}$/;
const code = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/;
const format = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts|css)$/;
const formatDirs =
  /^(?:app|build|cloud|components|db|hooks|lib|scripts|tests)\//;
const globalConfig =
  /^(?:package(?:-lock)?\.json|(?:eslint|prettier|tsconfig|next|vite|postcss|wrangler)[^/]*|\.(?:prettier|eslint|editorconfig|npmrc)[^/]*|\.github\/workflows\/)/;

export function planStaticChecks({ cwd = process.cwd(), base, head }) {
  if (!sha.test(base ?? "") || !sha.test(head ?? ""))
    throw Error("Static check requires full base and head SHAs");
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
    });
  const root = git("rev-parse", "--show-toplevel").trim();
  if (git("rev-parse", "HEAD").trim() !== head)
    throw Error("Static check head differs from checkout");
  const prefix = path.relative(root, cwd).split(path.sep).join("/") + "/";
  const changed = git(
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    `${base}...${head}`,
  )
    .split("\0")
    .filter(Boolean);
  const paths = changed.map((file) =>
    file.startsWith(prefix) ? file.slice(prefix.length) : file,
  );
  if (paths.some((file) => globalConfig.test(file)))
    return { mode: "full", reason: "shared-static-configuration", changed };
  if (
    paths.some(
      (file, index) =>
        changed[index].startsWith(prefix) &&
        fs.existsSync(path.join(cwd, file)) &&
        fs.lstatSync(path.join(cwd, file)).isSymbolicLink(),
    )
  )
    return { mode: "full", reason: "changed-symlink", changed };
  const local = paths.filter(
    (file, index) =>
      changed[index].startsWith(prefix) &&
      fs.existsSync(path.join(cwd, file)) &&
      fs.lstatSync(path.join(cwd, file)).isFile(),
  );
  return {
    mode: "changed",
    reason: "changed-files",
    changed,
    lint: local.filter((file) => code.test(file)),
    format: local.filter(
      (file) =>
        (formatDirs.test(file) && format.test(file)) ||
        (!file.includes("/") && /\.(?:js|mjs|cjs|ts|json)$/.test(file)),
    ),
  };
}

export function runStaticChecks({
  kind,
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnSync,
}) {
  if (!["lint", "format"].includes(kind)) throw Error("Unknown static check");
  let plan;
  try {
    plan = planStaticChecks({
      cwd,
      base: env.RELATED_BASE_SHA,
      head: env.RELATED_HEAD_SHA,
    });
  } catch (error) {
    // Missing or unreliable history must never silently narrow coverage.
    plan = { mode: "full", reason: `unreliable-diff:${error.message}` };
  }
  console.log("STATIC_CHECK_PLAN " + JSON.stringify({ kind, ...plan }));
  const args =
    plan.mode === "full"
      ? ["run", kind === "lint" ? "lint" : "format:check"]
      : kind === "lint"
        ? ["exec", "eslint", "--", "--no-warn-ignored", "--", ...plan.lint]
        : [
            "exec",
            "prettier",
            "--",
            "--check",
            "--ignore-unknown",
            "--",
            ...plan.format,
          ];
  if (plan.mode === "changed" && plan[kind].length === 0) return 0;
  const result = spawn("npm", args, { cwd, env, stdio: "inherit" });
  return result.status === 0 ? 0 : result.status || 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    process.exitCode = runStaticChecks({ kind: process.argv[2] });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
