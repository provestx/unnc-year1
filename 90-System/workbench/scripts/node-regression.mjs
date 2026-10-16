// Root and preflight tests are both mandatory; no shell glob or opt-out filter.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function selectNodeRegression(cwd = process.cwd()) {
  const files = ["tests", "tests/preflight"]
    .flatMap((directory) =>
      fs
        .readdirSync(path.join(cwd, directory), { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
        .map((entry) => `${directory}/${entry.name}`),
    )
    .sort();
  if (!files.length) throw new Error("No Node regression files selected");
  return files;
}
function packageRecord(cwd, file) {
  const bytes = fs.readFileSync(file);
  return {
    file: path.relative(cwd, file),
    version: JSON.parse(bytes).version,
    sha256: digest(bytes),
  };
}
function treeHashes(cwd, directory) {
  return Object.fromEntries(
    fs
      .readdirSync(path.join(cwd, directory), { withFileTypes: true })
      .flatMap((entry) => {
        const relative = `${directory}/${entry.name}`;
        if (entry.isDirectory())
          return Object.entries(treeHashes(cwd, relative));
        if (!entry.isFile())
          throw new Error(`Unexpected build entry: ${relative}`);
        return [[relative, digest(fs.readFileSync(path.join(cwd, relative)))]];
      })
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}
export function regressionProvenance(cwd, env, includeBuild = false) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", timeout: 5000 }).trim();
  const head = git("rev-parse", "HEAD");
  if (env.GITHUB_SHA && env.GITHUB_SHA !== head)
    throw new Error("GITHUB_SHA differs from actual regression checkout HEAD");
  const packageBytes = fs.readFileSync(path.join(cwd, "package.json"));
  const spec = JSON.parse(packageBytes);
  const dependencies = Object.fromEntries(
    Object.keys({ ...spec.dependencies, ...spec.devDependencies })
      .sort()
      .map((name) => [
        name,
        packageRecord(
          cwd,
          path.join(cwd, "node_modules", name, "package.json"),
        ),
      ]),
  );
  const require = createRequire(path.join(cwd, "package.json"));
  const wranglerRequire = createRequire(
    require.resolve("wrangler/package.json"),
  );
  const esbuildFile = wranglerRequire.resolve("esbuild/package.json");
  dependencies["wrangler/esbuild"] = packageRecord(cwd, esbuildFile);
  const esbuildRequire = createRequire(esbuildFile);
  const nativeEsbuild = esbuildRequire.resolve(
    `@esbuild/${process.platform}-${process.arch}/package.json`,
  );
  dependencies["wrangler/esbuild-native"] = packageRecord(cwd, nativeEsbuild);
  const workerdFile = require.resolve("workerd/package.json");
  dependencies.workerd = packageRecord(cwd, workerdFile);
  const workerdRequire = createRequire(workerdFile);
  const workerdSpec = JSON.parse(fs.readFileSync(workerdFile));
  for (const name of Object.keys(workerdSpec.optionalDependencies ?? {})) {
    let file;
    try {
      file = workerdRequire.resolve(name + "/package.json");
    } catch (error) {
      if (error.code === "MODULE_NOT_FOUND") continue;
      throw error;
    }
    dependencies[name] = packageRecord(cwd, file);
    const bin = path.join(path.dirname(file), "bin/workerd");
    dependencies[name].binarySha256 = digest(fs.readFileSync(bin));
  }
  const sourceFiles = git(
    "ls-files",
    "app",
    "build",
    "cloud",
    "components",
    "hooks",
    "lib",
    "scripts",
    "tests",
    "package.json",
    "package-lock.json",
  )
    .split("\n")
    .filter(Boolean);
  const result = {
    actualCheckout: head,
    gitTree: git("rev-parse", "HEAD^{tree}"),
    githubSha: env.GITHUB_SHA ?? null,
    githubRef: env.GITHUB_REF ?? null,
    githubEvent: env.GITHUB_EVENT_NAME ?? null,
    status: git("status", "--porcelain"),
    node: process.version,
    npm: execFileSync("npm", ["--version"], {
      cwd,
      encoding: "utf8",
      timeout: 5000,
    }).trim(),
    packageLockSha256: digest(
      fs.readFileSync(path.join(cwd, "package-lock.json")),
    ),
    dependencies,
    configuration: Object.fromEntries(
      [
        "CLOUDFLARE_DEPLOY",
        "CLOUDFLARE_CF_FETCH_ENABLED",
        "WRANGLER_SEND_METRICS",
        "WRANGLER_WRITE_LOGS",
        "CHROMIUM_EXECUTABLE",
        "STUDY_ROOT",
      ].map((name) => [name, env[name] ?? null]),
    ),
    sourceHashes: Object.fromEntries(
      sourceFiles.map((file) => [
        file,
        digest(fs.readFileSync(path.join(cwd, file))),
      ]),
    ),
  };
  if (includeBuild) {
    for (const file of [
      "dist/server/index.js",
      "dist/server/wrangler.json",
      "dist/server/BUILD_ID",
    ])
      if (!fs.statSync(path.join(cwd, file)).isFile())
        throw new Error("Missing tested Worker build: " + file);
    result.buildHashes = {
      ...treeHashes(cwd, "dist/server"),
      ...treeHashes(cwd, "dist/client"),
    };
    result.buildManifestSha256 = digest(JSON.stringify(result.buildHashes));
    if (env.CHROMIUM_EXECUTABLE) {
      result.chromium = {
        executable: env.CHROMIUM_EXECUTABLE,
        version: execFileSync(env.CHROMIUM_EXECUTABLE, ["--version"], {
          cwd,
          encoding: "utf8",
          timeout: 5000,
        }).trim(),
        sha256: digest(fs.readFileSync(env.CHROMIUM_EXECUTABLE)),
      };
    }
  }
  return result;
}
export function regressionEvidence(
  kind,
  files,
  { cwd, env, includeBuild = false },
) {
  const report = { kind, selectedFiles: files, commands: [], exitCode: null };
  let directory;
  if (env.REGRESSION_EVIDENCE_DIR) {
    report.before = regressionProvenance(cwd, env, includeBuild);
    directory = path.resolve(cwd, env.REGRESSION_EVIDENCE_DIR);
    fs.mkdirSync(directory, { recursive: true });
  }
  const save = () => {
    if (directory)
      fs.writeFileSync(
        path.join(directory, `${kind}-regression.json`),
        JSON.stringify(report, null, 2) + "\n",
      );
  };
  save();
  return {
    report,
    save,
    finish(exitCode) {
      report.exitCode = exitCode;
      save();
      if (directory) {
        try {
          report.after = regressionProvenance(cwd, env, includeBuild);
        } catch (error) {
          report.exitCode = 1;
          report.provenanceError = error.message;
          save();
          throw error;
        }
        const stable =
          JSON.stringify(report.before) === JSON.stringify(report.after);
        report.provenanceStable = stable;
        if (!stable) report.exitCode = 1;
      }
      save();
      return report.exitCode;
    },
  };
}
export function childOutcome(result) {
  return {
    status: result.status ?? null,
    signal: result.signal ?? null,
    spawnError: result.error
      ? { code: result.error.code ?? null, message: result.error.message }
      : null,
    exitCode:
      result.error || result.signal || result.status === null
        ? 1
        : result.status,
  };
}
export function runNodeRegression({
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnSync,
} = {}) {
  const files = selectNodeRegression(cwd);
  console.log("NODE_REGRESSION_SELECTED " + JSON.stringify(files));
  const evidence = regressionEvidence("node", files, { cwd, env });
  const childEnv = { ...env };
  // A runner invoked by a Node test must start a fresh test context. Inheriting
  // this internal marker makes Node silently skip the selected test files.
  delete childEnv.NODE_TEST_CONTEXT;
  const args = ["--test", ...files];
  const outcome = childOutcome(
    spawn(process.execPath, args, { cwd, env: childEnv, stdio: "inherit" }),
  );
  evidence.report.commands.push({
    executable: process.execPath,
    args,
    ...outcome,
  });
  evidence.save();
  console.log("NODE_REGRESSION_RESULT " + JSON.stringify(outcome));
  return evidence.finish(outcome.exitCode);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    if (process.argv.length !== 2)
      throw new Error("Usage: node scripts/node-regression.mjs");
    process.exitCode = runNodeRegression();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
