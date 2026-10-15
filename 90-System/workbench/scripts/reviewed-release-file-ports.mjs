// Linux server-only, read-only local adapters. No default approval, cloud API,
// credential lookup, environment approval flag or upload transport is installed.
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stagedEvidenceDigest } from "./staged-build-provenance.mjs";

const execute = promisify(execFile);
const hash = (raw) => createHash("sha256").update(raw).digest("hex");
const sha = /^[a-f0-9]{64}$/;
const maximum = 128 * 1024 * 1024;
const commit = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fixedSources = new Set([
  ".gitignore",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vite.config.ts",
  "eslint.config.mjs",
  "next-env.d.ts",
  "next.config.ts",
  "postcss.config.mjs",
  "components.json",
  "wrangler.json",
  "wrangler.jsonc",
]);
const sourceDirectories = new Set([
  "app",
  "build",
  "cloud",
  "components",
  "db",
  "hooks",
  "lib",
  "scripts",
  "types",
  "tests",
]);
const sourceExtension = /\.(?:[cm]?[jt]sx?|css|json|sql)$/;
const configFiles = new Set([
  "wrangler.json",
  "wrangler.jsonc",
  "vite.config.ts",
]);
const blocked =
  /^(?:\.env(?:\..*)?|\.aws|\.codex|\.ssh|\.git|\.npmrc|\.wrangler|\.sites-runtime|keys|credentials?(?:\..*)?|secrets?(?:\..*)?|01-收到的文件|90-System|data|study|learning-materials|course-materials|uploads)$/i;
const fail = () => {
  throw new Error(
    "Reviewed release local files unavailable or mismatched; release closed",
  );
};
export async function reviewedGitBlob(root, revision, name, expectedHash) {
  if (
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    !/^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(
      name ?? "",
    ) ||
    !commit.test(revision ?? "") ||
    !sha.test(expectedHash ?? "")
  )
    fail();
  const { stdout } = await execute(
    "/usr/bin/git",
    ["cat-file", "blob", revision + "^{commit}:" + name],
    {
      cwd: root,
      encoding: "buffer",
      maxBuffer: maximum,
      timeout: 30000,
      env: {
        PATH: "/usr/bin:/bin",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_NO_LAZY_FETCH: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    },
  ).catch(fail);
  if (!Buffer.isBuffer(stdout) || hash(stdout) !== expectedHash) fail();
  return stdout;
}
function active(signal) {
  if (!(signal instanceof AbortSignal) || signal.aborted) fail();
}
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function keys(value, names) {
  return (
    value && Object.keys(value).sort().join(",") === names.sort().join(",")
  );
}
function relative(value) {
  return (
    typeof value === "string" &&
    value.length <= 240 &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    !value.startsWith("/") &&
    value
      .split("/")
      .every(
        (part) => part && part !== "." && part !== ".." && !blocked.test(part),
      )
  );
}
function sourceName(value) {
  return (
    relative(value) &&
    !value.includes("@") &&
    (fixedSources.has(value) ||
      (sourceDirectories.has(value.split("/")[0]) &&
        sourceExtension.test(value)))
  );
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
export const reviewedReleaseFileJsonBytes = (value) =>
  Buffer.from(JSON.stringify(canonical(value)) + "\n");
function json(raw) {
  const value = JSON.parse(raw.toString("utf8"));
  if (!raw.equals(reviewedReleaseFileJsonBytes(value))) fail();
  return value;
}
export function identity(stat) {
  return {
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    mode: stat.mode,
    nlink: stat.nlink,
  };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function rootStatMatches(stat, record) {
  return (
    stat.isDirectory() &&
    stat.dev === record.dev &&
    stat.ino === record.ino &&
    stat.mtimeMs === record.mtimeMs &&
    stat.ctimeMs === record.ctimeMs
  );
}
function inside(a, b) {
  return a === b || b.startsWith(a + path.sep);
}
async function root(value, signal) {
  if (signal) active(signal);
  if (
    typeof value !== "string" ||
    !path.isAbsolute(value) ||
    path.resolve(value) !== value ||
    value === path.parse(value).root ||
    value
      .split(path.sep)
      .some((part) => blocked.test(part) && part !== "90-System")
  )
    fail();
  let current = path.parse(value).root;
  for (const segment of value.slice(current.length).split(path.sep)) {
    if (signal) active(signal);
    current = path.join(current, segment);
    const stat = await fs.lstat(current);
    if (signal) active(signal);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail();
  }
  if ((await fs.realpath(value)) !== value) fail();
  const stat = await fs.stat(value);
  return Object.freeze({
    path: value,
    dev: stat.dev,
    ino: stat.ino,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
  });
}
async function checkedRoot(record, signal) {
  const current = await root(record.path, signal);
  if (!same(current, record)) fail();
}
function directoryPin(state, rootRecord, name, stat) {
  if (!stat.isDirectory()) fail();
  const record = {
    dev: stat.dev,
    ino: stat.ino,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
  };
  const key = rootRecord.path + "/" + name,
    saved = state.directories.get(key);
  if (saved && !same(saved, record)) fail();
  if (!saved) {
    if (!state.capturing) fail();
    state.directories.set(key, freeze(record));
  }
}
async function leaf(state, rootRecord, name, signal) {
  active(signal);
  await checkedRoot(rootRecord, signal);
  const handles = [];
  try {
    active(signal);
    let directory = await fs.open(
      rootRecord.path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    handles.push(directory);
    const stat = await directory.stat();
    if (!rootStatMatches(stat, rootRecord)) fail();
    const parts = name.split("/");
    let prefix = "";
    for (const segment of parts.slice(0, -1)) {
      active(signal);
      directory = await fs.open(
        `/proc/self/fd/${directory.fd}/${segment}`,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      handles.push(directory);
      prefix = prefix ? prefix + "/" + segment : segment;
      directoryPin(state, rootRecord, prefix, await directory.stat());
    }
    active(signal);
    const file = await fs.open(
      `/proc/self/fd/${directory.fd}/${parts.at(-1)}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    return {
      file,
      close: async () => {
        await file.close();
        await Promise.all(handles.map((handle) => handle.close()));
      },
    };
  } catch (error) {
    await Promise.all(handles.map((handle) => handle.close().catch(() => {})));
    throw error;
  }
}
async function read(
  state,
  rootRecord,
  fileName,
  bound,
  signal,
  { hashOnly = false, native = false } = {},
) {
  active(signal);
  if (!relative(fileName)) fail();
  const opened = await leaf(state, rootRecord, fileName, signal);
  try {
    active(signal);
    const before = await opened.file.stat();
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      !Number.isSafeInteger(before.size) ||
      before.size < 0 ||
      before.size > bound ||
      (native && !(before.mode & 0o111))
    )
      fail();
    const id = identity(before),
      key = rootRecord.path + "/" + fileName;
    const pinned = state.identities.get(key);
    if (pinned && !same(pinned, id)) fail();
    const digest = createHash("sha256"),
      chunks = [];
    let position = 0,
      first;
    for (;;) {
      active(signal);
      const buffer = Buffer.alloc(Math.min(65536, bound - position + 1));
      const result = await opened.file.read(buffer, 0, buffer.length, position);
      active(signal);
      if (!result.bytesRead) break;
      position += result.bytesRead;
      if (position > bound) fail();
      const raw = buffer.subarray(0, result.bytesRead);
      first ??= raw.subarray(0, 4);
      digest.update(raw);
      if (!hashOnly) chunks.push(raw);
    }
    if (
      position !== before.size ||
      !same(id, identity(await opened.file.stat())) ||
      (native &&
        (!first || !first.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))))
    )
      fail();
    const again = await leaf(state, rootRecord, fileName, signal);
    try {
      if (!same(id, identity(await again.file.stat()))) fail();
    } finally {
      await again.close();
    }
    await checkedRoot(rootRecord, signal);
    active(signal);
    if (!pinned) {
      if (!state.capturing) fail();
      state.identities.set(key, freeze(id));
    }
    return {
      raw: hashOnly ? null : Buffer.concat(chunks),
      bytes: position,
      sha256: digest.digest("hex"),
    };
  } finally {
    await opened.close();
  }
}
function row(value, predicate, max) {
  if (
    !keys(value, ["name", "bytes", "sha256"]) ||
    !predicate(value.name) ||
    !sha.test(value.sha256) ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes < 0 ||
    value.bytes > max
  )
    fail();
}
function anchor(value) {
  if (
    !keys(value, [
      "schemaVersion",
      "approvalSha256",
      "accountId",
      "workerName",
      "sourceCommit",
      "version",
      "versionId",
      "sourceManifestSha256",
      "configSha256",
      "lockSha256",
      "toolchainSha256",
      "expiresAt",
    ]) ||
    value.schemaVersion !== "unnc-reviewed-release-anchor-v1" ||
    value.accountId !== "b47e61f0f5f8d4c78c85f941a07ffa50" ||
    value.workerName !== "unncstudy-workbench" ||
    !commit.test(value.sourceCommit) ||
    (value.version !== "1.0" && !/^v\d+\.\d+\.\d+$/.test(value.version)) ||
    !uuid.test(value.versionId) ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt < 1 ||
    [
      value.approvalSha256,
      value.sourceManifestSha256,
      value.configSha256,
      value.lockSha256,
      value.toolchainSha256,
    ].some((value) => !sha.test(value))
  )
    fail();
}
function checkBuildRun(value) {
  if (
    !keys(value, [
      "command",
      "exitCode",
      "signal",
      "spawnError",
      "timedOut",
      "timeoutMs",
      "startedAt",
      "finishedAt",
    ]) ||
    JSON.stringify(value.command) !== '["npm","run","build"]' ||
    value.exitCode !== 0 ||
    value.signal !== null ||
    value.spawnError !== null ||
    value.timedOut !== false ||
    !Number.isSafeInteger(value.timeoutMs) ||
    value.timeoutMs < 1 ||
    value.timeoutMs > 1800000 ||
    !Number.isSafeInteger(value.startedAt) ||
    value.startedAt < 0 ||
    !Number.isSafeInteger(value.finishedAt) ||
    value.finishedAt < value.startedAt ||
    value.finishedAt - value.startedAt > value.timeoutMs
  )
    fail();
}
function toolchainName(value, kind) {
  if (!relative(value)) return false;
  if (kind === "package-json")
    return /^(?:[A-Za-z0-9_.-]+\/node_modules\/)*(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+\/package\.json$/.test(
      value,
    );
  return (
    kind === "native-binary" &&
    /^(?:[A-Za-z0-9_.-]+\/node_modules\/)*(?:@esbuild\/linux-x64\/bin\/esbuild|@cloudflare\/workerd-linux-64\/bin\/workerd)$/.test(
      value,
    )
  );
}
async function fixedRead(state, rootRecord, record, signal, options) {
  const result = await read(
    state,
    rootRecord,
    record.name,
    record.bytes,
    signal,
    options,
  );
  if (result.bytes !== record.bytes || result.sha256 !== record.sha256) fail();
  return result.raw;
}
async function gitState(state, signal) {
  active(signal);
  await checkedRoot(state.repositoryRoot, signal);
  active(signal);
  const base = [
    "-c",
    "core.worktree=" + state.repositoryRoot.path,
    "-c",
    "core.bare=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.excludesFile=/dev/null",
    "-c",
    "core.attributesFile=/dev/null",
    "-c",
    "diff.external=",
    "-C",
    state.repositoryRoot.path,
  ];
  const options = {
    signal,
    timeout: 30000,
    maxBuffer: 1024 * 1024,
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      LC_ALL: "C",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  };
  const head = (
    await execute(
      "/usr/bin/git",
      [...base, "rev-parse", "--verify", "HEAD"],
      options,
    )
  ).stdout.trim();
  active(signal);
  const top = (
    await execute(
      "/usr/bin/git",
      [...base, "rev-parse", "--show-toplevel"],
      options,
    )
  ).stdout.trim();
  active(signal);
  if (
    top !== state.repositoryRoot.path ||
    head !== state.catalog.anchor.sourceCommit
  )
    fail();
  const status = (
    await execute(
      "/usr/bin/git",
      [...base, "status", "--porcelain=v1", "--untracked-files=all"],
      options,
    )
  ).stdout;
  active(signal);
  const finalHead = (
    await execute(
      "/usr/bin/git",
      [...base, "rev-parse", "--verify", "HEAD"],
      options,
    )
  ).stdout.trim();
  active(signal);
  await checkedRoot(state.repositoryRoot, signal);
  if (
    top !== state.repositoryRoot.path ||
    head !== state.catalog.anchor.sourceCommit ||
    finalHead !== head ||
    status !== ""
  )
    fail();
  return head;
}
async function currentCatalog(state, signal) {
  const raw = await fixedRead(
    state,
    state.catalogRoot,
    state.catalogFile,
    signal,
  );
  if (hash(raw) !== state.catalogSha256) fail();
  const value = json(raw);
  if (stagedEvidenceDigest(value) !== stagedEvidenceDigest(state.catalog))
    fail();
  const now = state.now();
  if (!Number.isSafeInteger(now) || now < 0 || now >= value.anchor.expiresAt)
    fail();
  return value;
}
async function members(state, rootRecord, initial, selectRoot, signal) {
  const names = [],
    todo = [initial];
  let visited = 0;
  while (todo.length) {
    active(signal);
    const prefix = todo.pop();
    let opened;
    if (prefix) opened = await leaf(state, rootRecord, prefix, signal);
    else {
      await checkedRoot(rootRecord, signal);
      active(signal);
      const file = await fs.open(
        rootRecord.path,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      opened = { file, close: () => file.close() };
    }
    try {
      active(signal);
      if (!prefix && !rootStatMatches(await opened.file.stat(), rootRecord))
        fail();
      if (prefix)
        directoryPin(state, rootRecord, prefix, await opened.file.stat());
      const entries = await fs.readdir(`/proc/self/fd/${opened.file.fd}`, {
        withFileTypes: true,
      });
      active(signal);
      for (const entry of entries) {
        if (++visited > 8192) fail();
        const name = prefix ? prefix + "/" + entry.name : entry.name;
        if (
          !prefix &&
          selectRoot &&
          !fixedSources.has(name) &&
          !sourceDirectories.has(name)
        )
          continue;
        if (!relative(name) || entry.isSymbolicLink()) fail();
        if (entry.isDirectory()) todo.push(name);
        else if (!entry.isFile()) fail();
        else {
          if (selectRoot && sourceExtension.test(name) && !sourceName(name))
            fail();
          if (!selectRoot || sourceName(name)) names.push(name);
        }
      }
      if (prefix)
        directoryPin(state, rootRecord, prefix, await opened.file.stat());
    } finally {
      await opened.close();
    }
  }
  await checkedRoot(rootRecord, signal);
  return names.sort();
}
async function checkMembers(state, signal) {
  active(signal);
  const source = await members(state, state.sourceRoot, "", true, signal);
  active(signal);
  const modules = await members(
    state,
    state.artifactRoot,
    "modules",
    false,
    signal,
  );
  active(signal);
  if (
    JSON.stringify(source) !==
      JSON.stringify(
        state.catalog.sourceFiles.map((record) => record.name).sort(),
      ) ||
    JSON.stringify(modules) !==
      JSON.stringify(
        state.catalog.artifactManifest.modules
          .map((record) => "modules/" + record.name)
          .sort(),
      )
  )
    fail();
}
async function input(state, signal) {
  await currentCatalog(state, signal);
  const sourceCommit = await gitState(state, signal),
    files = [];
  await checkMembers(state, signal);
  for (const record of state.catalog.sourceFiles)
    files.push({
      name: record.name,
      bytes: await fixedRead(state, state.sourceRoot, record, signal),
    });
  const configBytes = await fixedRead(
    state,
    state.sourceRoot,
    state.catalog.configFile,
    signal,
  );
  const lockBytes = await fixedRead(
    state,
    state.sourceRoot,
    state.catalog.lockFile,
    signal,
  );
  const toolchainFiles = [];
  for (const record of state.catalog.toolchainFiles) {
    await fixedRead(state, state.dependencyRoot, record, signal, {
      hashOnly: true,
      native: record.kind === "native-binary",
    });
    toolchainFiles.push({ ...record });
  }
  const toolchainBytes = reviewedReleaseFileJsonBytes({
    schemaVersion: "unnc-installed-toolchain-files-v1",
    nodeVersion: process.version,
    files: toolchainFiles,
  });
  const buildRun = json(
    await fixedRead(
      state,
      state.artifactRoot,
      state.catalog.buildRunFile,
      signal,
    ),
  );
  // The file must be the retained actual child record of the trusted build
  // runner, pinned in the independent catalog, never a request-supplied claim.
  checkBuildRun(buildRun);
  const derivedSource = {
    schemaVersion: "unnc-build-source-files-v1",
    files: files
      .map((file) => ({
        name: file.name,
        bytes: file.bytes.length,
        sha256: hash(file.bytes),
      }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  };
  if (
    stagedEvidenceDigest(derivedSource) !==
      state.catalog.anchor.sourceManifestSha256 ||
    hash(configBytes) !== state.catalog.anchor.configSha256 ||
    hash(lockBytes) !== state.catalog.anchor.lockSha256 ||
    hash(toolchainBytes) !== state.catalog.anchor.toolchainSha256
  )
    fail();
  await gitState(state, signal);
  await checkMembers(state, signal);
  await currentCatalog(state, signal);
  return {
    sourceCommit,
    cleanCheckout: true,
    files,
    configBytes,
    lockBytes,
    toolchainBytes,
    buildRun,
  };
}

export async function createReviewedReleaseFilePorts({
  approvalCatalog,
  repositoryRoot,
  sourceRoot,
  artifactRoot,
  dependencyRoot,
  now = Date.now,
  signal = AbortSignal.timeout(30000),
} = {}) {
  try {
    if (
      process.platform !== "linux" ||
      typeof now !== "function" ||
      !keys(approvalCatalog, ["root", "name", "sha256"]) ||
      !relative(approvalCatalog.name) ||
      !sha.test(approvalCatalog.sha256)
    )
      fail();
    active(signal);
    const state = {
      catalogRoot: await root(approvalCatalog.root, signal),
      repositoryRoot: await root(repositoryRoot, signal),
      sourceRoot: await root(sourceRoot, signal),
      artifactRoot: await root(artifactRoot, signal),
      dependencyRoot: await root(dependencyRoot, signal),
      now,
      identities: new Map(),
      directories: new Map(),
      capturing: true,
      catalogSha256: approvalCatalog.sha256,
    };
    if (
      (state.sourceRoot.path !== state.repositoryRoot.path &&
        state.sourceRoot.path !==
          path.join(state.repositoryRoot.path, "90-System/workbench")) ||
      [
        state.repositoryRoot,
        state.sourceRoot,
        state.artifactRoot,
        state.dependencyRoot,
      ].some(
        (other) =>
          inside(state.catalogRoot.path, other.path) ||
          inside(other.path, state.catalogRoot.path),
      )
    )
      fail();
    const loaded = await read(
      state,
      state.catalogRoot,
      approvalCatalog.name,
      4 * 1024 * 1024,
      signal,
    );
    if (loaded.sha256 !== approvalCatalog.sha256) fail();
    state.catalogFile = freeze({
      name: approvalCatalog.name,
      bytes: loaded.bytes,
      sha256: loaded.sha256,
    });
    const catalog = json(loaded.raw);
    if (
      !keys(catalog, [
        "schemaVersion",
        "anchor",
        "sourceFiles",
        "configFile",
        "lockFile",
        "toolchainFiles",
        "evidenceFile",
        "buildRunFile",
        "artifactManifest",
      ]) ||
      catalog.schemaVersion !== "unnc-reviewed-local-files-v1" ||
      !Array.isArray(catalog.sourceFiles) ||
      !catalog.sourceFiles.length ||
      catalog.sourceFiles.length > 4096 ||
      !Array.isArray(catalog.toolchainFiles) ||
      !catalog.toolchainFiles.length ||
      catalog.toolchainFiles.length > 256
    )
      fail();
    anchor(catalog.anchor);
    const names = new Set();
    let total = 0;
    for (const record of catalog.sourceFiles) {
      row(record, sourceName, 64 * 1024 * 1024);
      if (names.has(record.name)) fail();
      names.add(record.name);
      total += record.bytes;
    }
    if (total > maximum) fail();
    row(catalog.configFile, (name) => configFiles.has(name), 4 * 1024 * 1024);
    row(
      catalog.lockFile,
      (name) => name === "package-lock.json",
      4 * 1024 * 1024,
    );
    row(
      catalog.evidenceFile,
      (name) => name === "evidence.json",
      4 * 1024 * 1024,
    );
    row(catalog.buildRunFile, (name) => name === "build-run.json", 65536);
    names.clear();
    for (const record of catalog.toolchainFiles) {
      if (
        !keys(record, ["name", "kind", "bytes", "sha256"]) ||
        !toolchainName(record.name, record.kind)
      )
        fail();
      row(
        { name: record.name, bytes: record.bytes, sha256: record.sha256 },
        () => true,
        record.kind === "native-binary" ? 512 * 1024 * 1024 : 2 * 1024 * 1024,
      );
      if (names.has(record.name)) fail();
      names.add(record.name);
    }
    if (
      !keys(catalog.artifactManifest, [
        "schemaVersion",
        "entrypoint",
        "modules",
      ]) ||
      !relative(catalog.artifactManifest.entrypoint) ||
      catalog.artifactManifest.entrypoint.includes("@") ||
      catalog.artifactManifest.schemaVersion !== "unnc-worker-modules-v1" ||
      !Array.isArray(catalog.artifactManifest.modules) ||
      !catalog.artifactManifest.modules.length ||
      catalog.artifactManifest.modules.length > 4096
    )
      fail();
    names.clear();
    total = 0;
    for (const record of catalog.artifactManifest.modules) {
      if (
        !keys(record, ["name", "type", "bytes", "sha256"]) ||
        ![
          "application/javascript+module",
          "application/javascript",
          "application/wasm",
          "text/plain",
          "application/octet-stream",
        ].includes(record.type)
      )
        fail();
      row(
        { name: record.name, bytes: record.bytes, sha256: record.sha256 },
        (name) => relative(name) && !name.includes("@"),
        64 * 1024 * 1024,
      );
      if (names.has(record.name)) fail();
      names.add(record.name);
      total += record.bytes;
    }
    if (total > maximum) fail();
    if (
      !catalog.artifactManifest.modules.some(
        (record) =>
          record.name === catalog.artifactManifest.entrypoint &&
          record.type === "application/javascript+module",
      )
    )
      fail();
    state.catalog = freeze(catalog);
    const first = await input(state, signal);
    const evidenceRaw = await fixedRead(
      state,
      state.artifactRoot,
      catalog.evidenceFile,
      signal,
    );
    const evidence = json(evidenceRaw);
    if (
      !keys(evidence, [
        "approval",
        "buildEvidence",
        "uploadReceipt",
        "artifactManifest",
      ]) ||
      stagedEvidenceDigest(evidence.approval) !==
        catalog.anchor.approvalSha256 ||
      stagedEvidenceDigest(evidence.artifactManifest) !==
        stagedEvidenceDigest(catalog.artifactManifest)
    )
      fail();
    for (const record of catalog.artifactManifest.modules)
      await fixedRead(
        state,
        state.artifactRoot,
        { ...record, name: "modules/" + record.name },
        signal,
      );
    await gitState(state, signal);
    await currentCatalog(state, signal);
    state.capturing = false;
    const snapshot = freeze({
      schemaVersion: "unnc-reviewed-local-snapshot-v1",
      sourceCommit: first.sourceCommit,
      catalogSha256: state.catalogSha256,
      sourceManifestSha256: catalog.anchor.sourceManifestSha256,
      configSha256: hash(first.configBytes),
      lockSha256: hash(first.lockBytes),
      toolchainSha256: hash(first.toolchainBytes),
      buildRun: structuredClone(first.buildRun),
      artifactManifestSha256: stagedEvidenceDigest(catalog.artifactManifest),
    });
    const wrapped = (action) =>
      Object.freeze({
        read: async (query, options = {}) => {
          try {
            active(options.signal);
            return await action(query, options.signal);
          } catch {
            fail();
          }
        },
      });
    const assertScope = (query) => {
      if (
        !keys(query, [
          "expectedCommit",
          "expectedVersion",
          "stagedVersionId",
        ]) ||
        query.expectedCommit !== catalog.anchor.sourceCommit ||
        query.expectedVersion !== catalog.anchor.version ||
        query.stagedVersionId !== catalog.anchor.versionId
      )
        fail();
    };
    return Object.freeze({
      approvalRoot: wrapped(async (query, signal) => {
        assertScope(query);
        await currentCatalog(state, signal);
        return structuredClone(catalog.anchor);
      }),
      evidenceStore: wrapped(async (query, signal) => {
        if (
          !keys(query, ["approvalSha256", "sourceCommit", "versionId"]) ||
          query.approvalSha256 !== catalog.anchor.approvalSha256 ||
          query.sourceCommit !== catalog.anchor.sourceCommit ||
          query.versionId !== catalog.anchor.versionId
        )
          fail();
        await currentCatalog(state, signal);
        return json(
          await fixedRead(
            state,
            state.artifactRoot,
            catalog.evidenceFile,
            signal,
          ),
        );
      }),
      buildInputReader: wrapped(async (query, signal) => {
        assertScope(query);
        return input(state, signal);
      }),
      moduleReader: wrapped(async (query, signal) => {
        if (
          !keys(query, ["sourceCommit", "name", "bytes", "sha256"]) ||
          query.sourceCommit !== catalog.anchor.sourceCommit
        )
          fail();
        const record = catalog.artifactManifest.modules.find(
          (record) =>
            record.name === query.name &&
            record.bytes === query.bytes &&
            record.sha256 === query.sha256,
        );
        if (!record) fail();
        await currentCatalog(state, signal);
        return fixedRead(
          state,
          state.artifactRoot,
          { ...record, name: "modules/" + record.name },
          signal,
        );
      }),
      fileSnapshot: snapshot,
    });
  } catch {
    fail();
  }
}
