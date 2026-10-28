// Explicit operator code release when the user has waived this build's regression.
// No Actions impersonation, migrations, credential creation or academic writes.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { regressionProvenance, childOutcome } from "./node-regression.mjs";
import { verifiedMergedMainSource } from "./release-ci-status.mjs";
import { verifyBuildFiles } from "./release-tested-build.mjs";
import { backupDatabase, accountId, databaseId } from "./release-backup.mjs";
import { readActiveVersion } from "./release-retained-upload.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { createWranglerOAuthTransport } from "./release-wrangler-oauth.mjs";

const repository = "provestx/unnc-year1";
const scope = "user-authorized-no-regression";
const digest = (data) => createHash("sha256").update(data).digest("hex");
const hashFile = (file) => digest(fs.readFileSync(file));
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 30000,
  }).trim();
const save = (file, value) =>
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
  });

function sourceIdentity(source, sha) {
  const root = git(source, "rev-parse", "--show-toplevel");
  if (
    path.relative(root, source) !== "90-System/workbench" ||
    git(source, "rev-parse", "HEAD") !== sha ||
    git(source, "status", "--porcelain") !== ""
  )
    throw Error("A clean, exact candidate workbench checkout is required");
  return { root, tree: git(source, "rev-parse", "HEAD^{tree}") };
}

function isolatedBuildInputs(source, root) {
  const unsafe = fs
    .readdirSync(source)
    .some(
      (name) =>
        (/^\.env(?:$|\.)/.test(name) && !name.endsWith(".example")) ||
        /^\.dev\.vars(?:$|\.)/.test(name),
    );
  if (unsafe)
    throw Error(
      "Use a fresh source worktree without dotenv/dev-vars or npm credentials",
    );
  for (const dir of [source, root]) {
    const file = path.join(dir, ".npmrc");
    if (!fs.existsSync(file)) continue;
    const relative = path.relative(root, file);
    const entries = fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^[#;]/.test(line));
    if (
      git(root, "ls-files", "--", relative) !== relative ||
      entries.some(
        (line) =>
          !/^(audit|fund|update-notifier)\s*=\s*(true|false)$/.test(line),
      )
    )
      throw Error(
        "Only the tracked non-authentication npm notification settings are allowed",
      );
  }
}

async function withSourceLock(options, operation, run) {
  sourceIdentity(options.source, options.sha);
  const directory = path.join(options.source, "outputs");
  fs.mkdirSync(directory, { recursive: true });
  if (fs.lstatSync(directory).isSymbolicLink())
    throw Error("Source outputs must not be a link");
  const lock = path.join(directory, "operator-code-release.lock");
  if (git(options.source, "check-ignore", "--", lock) !== lock)
    throw Error(
      "Source lock must be in the existing ignored outputs directory",
    );
  let handle;
  try {
    handle = fs.openSync(lock, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST")
      throw Error(
        "Source is busy or was interrupted; inspect its operator lock before retry",
      );
    throw error;
  }
  try {
    fs.writeFileSync(
      handle,
      JSON.stringify({ pid: process.pid, operation, sha: options.sha }),
    );
    return await run();
  } finally {
    fs.closeSync(handle);
    fs.unlinkSync(lock);
  }
}

async function githubRequest(url) {
  const prefix = `https://api.github.com/repos/${repository}/`;
  if (!url.startsWith(prefix)) throw Error("Unsupported source metadata route");
  const target = new URL(url);
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = spawnSync(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        target.pathname.slice(1) + target.search,
      ],
      {
        encoding: "utf8",
        timeout: 30000,
      },
    );
    if (result.error || result.status !== 0) {
      const transient =
        result.error?.code === "ETIMEDOUT" ||
        /\bEOF\b|TLS handshake timeout|ECONNRESET|ETIMEDOUT|socket.*disconnect|fetch failed/i.test(
          String(result.stderr ?? ""),
        );
      if (transient && attempt < 3) {
        await new Promise((resolve) =>
          setTimeout(resolve, 500 * (attempt + 1)),
        );
        continue;
      }
      throw Error(
        "Existing GitHub CLI authentication could not read source metadata",
      );
    }
    return new Response(result.stdout, { status: 200 });
  }
}

async function currentMain(sha, tree) {
  const identity = await verifiedMergedMainSource({
    sha,
    repository,
    request: githubRequest,
  });
  if (identity.tree !== tree)
    throw Error("Candidate tree differs from current merged main");
  return { ...identity, sha };
}

function privateOutput(directory, root) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(directory);
  const actual = fs.realpathSync(directory);
  const relative = path.relative(fs.realpathSync(root), actual);
  let insideGit = false;
  try {
    insideGit = git(actual, "rev-parse", "--is-inside-work-tree") === "true";
  } catch {
    /* An external private directory normally has no Git metadata. */
  }
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    insideGit ||
    (info.mode & 0o077) !== 0 ||
    (!relative.startsWith(".." + path.sep) && relative !== "..")
  )
    throw Error(
      "Release output must be a private directory outside the repository",
    );
  return actual;
}

function buildEnvironment(output) {
  const env = Object.fromEntries(
    [
      "PATH",
      "TMPDIR",
      "TMP",
      "TEMP",
      "SYSTEMROOT",
      "WINDIR",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "ALL_PROXY",
      "NO_PROXY",
      "NODE_EXTRA_CA_CERTS",
    ]
      .filter((key) => process.env[key])
      .map((key) => [key, process.env[key]]),
  );
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"])
    if (env[key] && (new URL(env[key]).username || new URL(env[key]).password))
      throw Error("Build proxy must not carry credentials");
  const home = path.join(output, "build-home");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const userConfig = path.join(home, "user.npmrc");
  const globalConfig = path.join(home, "global.npmrc");
  for (const file of [userConfig, globalConfig])
    fs.writeFileSync(file, "", { mode: 0o600 });
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: home,
    WRANGLER_REGISTRY_PATH: home,
    MINIFLARE_REGISTRY_PATH: home,
    NPM_CONFIG_USERCONFIG: userConfig,
    NPM_CONFIG_GLOBALCONFIG: globalConfig,
    COPYFILE_DISABLE: "1",
    CLOUDFLARE_DEPLOY: "1",
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_WRITE_LOGS: "false",
    STUDY_ROOT: path.join(output, "study"),
  };
}

export async function prepareOperatorBuild(options) {
  return withSourceLock(options, "prepare", () => prepareBuild(options));
}

async function prepareBuild({ source, sha, output }) {
  const { root, tree } = sourceIdentity(source, sha);
  isolatedBuildInputs(source, root);
  output = privateOutput(output, root);
  const receiptFile = path.join(output, "build.json");
  const archive = path.join(output, "build.tar.gz");
  if (fs.existsSync(receiptFile) || fs.existsSync(archive))
    throw Error(
      "Use a new output directory; existing build evidence is not overwritten",
    );
  await currentMain(sha, tree);
  const env = buildEnvironment(output);
  fs.mkdirSync(env.STUDY_ROOT, { recursive: true, mode: 0o700 });
  const commands = [];
  const run = (phase, executable, args) => {
    const outcome = childOutcome(
      spawnSync(executable, args, {
        cwd: source,
        env,
        stdio: "inherit",
        timeout: 480000,
      }),
    );
    commands.push({ phase, executable, args, ...outcome });
    save(path.join(output, "preparation.json"), { sha, tree, commands, scope });
    if (outcome.exitCode !== 0)
      throw Error(`Operator ${phase} failed; no publishable build receipt`);
  };
  run("install", "npm", [
    "ci",
    "--workspaces=false",
    "--include=dev",
    "--include=optional",
    "--no-audit",
    "--no-fund",
  ]);
  run("build", "npm", ["run", "build"]);
  const provenance = regressionProvenance(source, env, true);
  sourceIdentity(source, sha);
  await currentMain(sha, tree);
  run("seal-build", "tar", ["-czf", archive, "dist"]);
  const receipt = {
    ...provenance,
    format: "unnc-operator-code-build-v1",
    executionId: randomUUID(),
    scope,
    buildResult: "success",
    commands,
    archiveSha256: hashFile(archive),
    testsRun: false,
    fullRegression: false,
    regression: "not-run-user-requested",
    ciQualification: "not-claimed",
  };
  save(receiptFile, receipt);
  return {
    sourceSha: sha,
    sourceTree: tree,
    buildResult: "success",
    regression: receipt.regression,
    output,
  };
}

function verifiedReceipt({ source, sha, output }) {
  const { root, tree } = sourceIdentity(source, sha);
  isolatedBuildInputs(source, root);
  output = privateOutput(output, root);
  const record = json(path.join(output, "build.json"));
  if (
    record.format !== "unnc-operator-code-build-v1" ||
    record.scope !== scope ||
    record.actualCheckout !== sha ||
    record.gitTree !== tree ||
    record.status !== "" ||
    record.githubSha !== null ||
    record.githubEvent !== null ||
    record.githubRef !== null ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      record.executionId ?? "",
    ) ||
    record.buildResult !== "success" ||
    record.regression !== "not-run-user-requested" ||
    record.testsRun !== false ||
    record.fullRegression !== false ||
    record.ciQualification !== "not-claimed" ||
    record.packageLockSha256 !==
      hashFile(path.join(source, "package-lock.json")) ||
    record.buildManifestSha256 !== digest(JSON.stringify(record.buildHashes)) ||
    !record.buildHashes ||
    !Object.keys(record.buildHashes).length ||
    !Array.isArray(record.commands) ||
    record.commands.length !== 3 ||
    record.commands.map((c) => c.phase).join(",") !==
      "install,build,seal-build" ||
    record.commands.some((c) => c.exitCode !== 0 || c.signal || c.spawnError) ||
    hashFile(path.join(output, "build.tar.gz")) !== record.archiveSha256
  )
    throw Error(
      "Operator build receipt, source or original archive does not match",
    );
  return { record, output, tree };
}

function restoreOriginal(source, output) {
  const archive = path.join(output, "build.tar.gz");
  const names = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" })
    .trim()
    .split("\n");
  const types = execFileSync("tar", ["-tvzf", archive], { encoding: "utf8" })
    .trim()
    .split("\n");
  if (
    names.some(
      (name) =>
        !(name === "dist" || name.startsWith("dist/")) ||
        name.includes("\\") ||
        name.split("/").includes(".."),
    ) ||
    types.some((line) => !/^[d-]/.test(line))
  )
    throw Error("Build archive contains an unsupported path or link");
  fs.rmSync(path.join(source, "dist"), { recursive: true, force: true });
  execFileSync("tar", ["-xzf", archive, "-C", source], { stdio: "ignore" });
}

export async function verifyOperatorBuild(options) {
  return withSourceLock(options, "verify", () => verifyBuild(options));
}

async function verifyBuild(options) {
  const { record, output, tree } = verifiedReceipt(options);
  await currentMain(options.sha, tree);
  restoreOriginal(options.source, output);
  const files = verifyBuildFiles({
    root: options.source,
    buildHashes: record.buildHashes,
  });
  return {
    sourceSha: options.sha,
    sourceTree: tree,
    files,
    regression: record.regression,
    ciQualification: "not-claimed",
  };
}

export async function publishOperatorBuild(options) {
  return withSourceLock(options, "publish", () => publishBuild(options));
}

async function publishBuild(options) {
  const { assertBackup, publishRelease } = await import("./release-1-1.mjs");
  if (!options.wranglerOAuth && !process.env.CLOUDFLARE_API_TOKEN)
    throw Error(
      "Existing CLOUDFLARE_API_TOKEN is required; no credential or login is created",
    );
  if (
    process.env.CLOUDFLARE_ACCOUNT_ID &&
    process.env.CLOUDFLARE_ACCOUNT_ID !== accountId
  )
    throw Error(
      "Existing Cloudflare account differs from the fixed production target",
    );
  const settings = json(
    new URL("../data/cloud-settings.json", import.meta.url),
  );
  if (settings.database_id !== databaseId)
    throw Error("Production database identity differs");
  const verified = await verifyBuild(options);
  const { output, record } = verifiedReceipt(options);
  const recordDigest = hashFile(path.join(output, "build.json"));
  const assertMain = async () => {
    verifiedReceipt(options);
    if (hashFile(path.join(output, "build.json")) !== recordDigest)
      throw Error("Operator build receipt changed during publication");
    return currentMain(options.sha, verified.sourceTree);
  };
  const backup = path.join(output, "backup");
  const publicationFile = path.join(output, "publication.json");
  const saved =
    options.resumePublicReadback || options.resumeBeforeUpload
      ? json(publicationFile)
      : null;
  if (saved) {
    const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
    const beforeFirstUpload =
      (saved.lease === "release-unconfirmed" &&
        saved.phase === "backup" &&
        saved.release?.phase === "enable-maintenance") ||
      (saved.continuation === "same-build-before-first-upload-own-lease" &&
        saved.phase === "read-current-release" &&
        saved.lease === "not-acquired" &&
        saved.release === null);
    if (
      !options.wranglerOAuth ||
      !options.reopen ||
      saved.sourceSha !== options.sha ||
      saved.scope !== scope ||
      saved.authentication !== "existing-wrangler-oauth" ||
      saved.status !== "failed" ||
      (options.resumeBeforeUpload
        ? !beforeFirstUpload ||
          saved.candidateVersionId ||
          !/^operator-[a-f0-9-]{36}$/.test(saved.leaseOwner ?? "")
        : saved.lease !== "released" ||
          saved.phase !== "traffic-selected" ||
          saved.release?.phase !== "public-version-readback" ||
          !id.test(saved.candidateVersionId)) ||
      !id.test(saved.previousVersionId)
    )
      throw Error(
        "Saved release does not match the narrowly allowed continuation",
      );
    assertBackup(backup, options.sha);
  }
  if (!saved && (fs.existsSync(backup) || fs.existsSync(publicationFile)))
    throw Error(
      "Publication already attempted here; inspect saved live/candidate state before any retry",
    );
  if (
    !fs.existsSync(
      path.join(options.source, "node_modules/wrangler/bin/wrangler.js"),
    )
  )
    throw Error(
      "Install the locked release tools in the source checkout first",
    );
  const owner = options.resumeBeforeUpload
    ? saved.leaseOwner
    : `operator-${randomUUID()}`;
  const transport = options.wranglerOAuth
    ? createWranglerOAuthTransport({
        source: options.source,
        directory: path.join(output, "wrangler"),
      })
    : null;
  const ownLease = (action) =>
    lease(action, owner, transport ? { query: transport.query } : {});
  let acquired = false;
  const state = {
    ...(saved
      ? {
          previousVersionId: saved.previousVersionId,
          candidateVersionId: saved.candidateVersionId,
          continuation: options.resumeBeforeUpload
            ? "same-build-before-first-upload-own-lease"
            : "same-uploaded-candidate-public-readback",
          status: "resuming",
        }
      : {}),
    sourceSha: options.sha,
    scope,
    authentication: transport
      ? "existing-wrangler-oauth"
      : "existing-api-token",
    regression: record.regression,
    phase: "read-current-release",
    lease: "not-acquired",
    leaseOwner: owner,
  };
  if (saved)
    fs.writeFileSync(
      path.join(output, `publication-before-resume-${randomUUID()}.json`),
      JSON.stringify(saved, null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  fs.writeFileSync(
    path.join(output, "publication.json"),
    JSON.stringify(state, null, 2) + "\n",
    { flag: saved ? "w" : "wx", mode: 0o600 },
  );
  const checkpoint = async (value) => {
    Object.assign(state, value);
    save(path.join(output, "publication.json"), state);
  };
  const previousCwd = process.cwd();
  process.chdir(options.source);
  try {
    if (transport) {
      const live = await transport.preflight();
      if (
        saved &&
        (options.resumeBeforeUpload
          ? live.versionId !== saved.previousVersionId
          : live.versionId !== saved.candidateVersionId ||
            live.sourceMessage !== `UNNC Study 1.1 ${options.sha}`)
      )
        throw Error(
          "Saved candidate is no longer live; no upload or selection is retried",
        );
    } else await readActiveVersion();
    await checkpoint({
      phase: options.resumeBeforeUpload
        ? "assert-saved-lease"
        : "acquire-lease",
      lease: options.resumeBeforeUpload
        ? "assertion-started"
        : "acquisition-started",
    });
    const acquiredLease = await ownLease(
      options.resumeBeforeUpload ? "assert" : "acquire",
    );
    if (acquiredLease.held !== true) {
      await checkpoint({
        lease: "not-acquired",
        phase: "blocked-by-existing-lease",
      });
      throw Error(
        "Shared study lease is already held; no backup or deployment started",
      );
    }
    acquired = true;
    await checkpoint({ lease: "acquired", phase: "backup" });
    if (!saved)
      await backupDatabase({
        directory: backup,
        sourceSha: options.sha,
        ...(transport ? { read: transport.read, run: transport.run } : {}),
        authorize: async () => {
          await ownLease("renew");
          await assertMain();
        },
      });
    assertBackup(backup, options.sha);
    const result = await publishRelease({
      sha: options.sha,
      mainSha: options.sha,
      tree: verified.sourceTree,
      backupDirectory: backup,
      readOnly: true,
      regressionWaived: true,
      reopen: options.reopen,
      assertMain,
      checkpoint,
      ...(saved
        ? {
            ...(options.resumeBeforeUpload
              ? {}
              : { resumeCandidate: saved.candidateVersionId }),
            previousVersionId: saved.previousVersionId,
          }
        : {}),
      ...(transport ? transport.publication : {}),
      assertLease: async () => ownLease("renew"),
    });
    await checkpoint({ phase: "complete", status: "complete", result });
    return result;
  } catch (error) {
    await checkpoint({
      phase: state.phase,
      status: "failed",
      release: error.release ?? null,
    });
    throw error;
  } finally {
    try {
      if (acquired) {
        try {
          await ownLease("release");
          await checkpoint({ lease: "released" });
        } catch {
          await checkpoint({ lease: "release-unconfirmed" });
          throw Error("Own lease release unconfirmed; inspect before retry");
        }
      }
    } finally {
      process.chdir(previousCwd);
    }
  }
}

function argumentsFor(argv) {
  if (process.env.GITHUB_ACTIONS === "true")
    throw Error("Operator entry must not impersonate an Actions run");
  const [operation, ...args] = argv;
  if (!["prepare", "verify", "publish"].includes(operation))
    throw Error("Expected prepare, verify or publish");
  const values = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (Object.hasOwn(values, key)) throw Error("Duplicate operator argument");
    if (
      [
        "--waive-regression",
        "--reopen-after-verification",
        "--wrangler-oauth",
        "--resume-public-readback",
        "--resume-before-upload",
      ].includes(key)
    )
      values[key] = true;
    else if (
      ["--sha", "--source", "--output"].includes(key) &&
      args[i + 1] &&
      !args[i + 1].startsWith("--")
    )
      values[key] = args[++i];
    else throw Error("Unsupported operator argument");
  }
  if (
    !/^[a-f0-9]{40}$/.test(values["--sha"] ?? "") ||
    !values["--source"] ||
    !values["--output"] ||
    !values["--waive-regression"]
  )
    throw Error(
      "Explicit --sha, --source, --output and --waive-regression are required",
    );
  if (operation !== "publish" && values["--reopen-after-verification"])
    throw Error("Reopening is only a publish option");
  if (operation !== "publish" && values["--resume-public-readback"])
    throw Error("Public readback continuation is only a publish option");
  if (
    values["--resume-before-upload"] &&
    (operation !== "publish" || values["--resume-public-readback"])
  )
    throw Error("Before-upload continuation is an exclusive publish option");
  return {
    operation,
    sha: values["--sha"],
    source: path.resolve(values["--source"]),
    output: path.resolve(values["--output"]),
    reopen: Boolean(values["--reopen-after-verification"]),
    wranglerOAuth: Boolean(values["--wrangler-oauth"]),
    resumePublicReadback: Boolean(values["--resume-public-readback"]),
    resumeBeforeUpload: Boolean(values["--resume-before-upload"]),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const options = argumentsFor(process.argv.slice(2));
    const operation = {
      prepare: prepareOperatorBuild,
      verify: verifyOperatorBuild,
      publish: publishOperatorBuild,
    }[options.operation];
    console.log(JSON.stringify(await operation(options)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
