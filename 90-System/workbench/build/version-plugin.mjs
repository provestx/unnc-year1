import { reloadVirtualModuleOn } from "./reload-virtual-module.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function parseChangelogVersion(content, fallback = "v0.1") {
  if (typeof content !== "string" || !content.trim()) return fallback;
  // 忽略 HTML 注释
  const noComments = content.replace(/<!--[\s\S]*?-->/g, "");
  let fence = null;
  for (const line of noComments.split(/\r?\n/)) {
    const fm = line.match(/^\s*(`{3,}|~{3,})/);
    if (fm) {
      if (!fence) fence = { char: fm[1][0], length: fm[1].length };
      else if (fm[1][0] === fence.char && fm[1].length >= fence.length)
        fence = null;
      continue;
    }
    if (fence) continue;
    const match = line.match(
      /^##\s+(v?\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.]+)?)(?=\s|$)/,
    );
    if (match) return match[1].startsWith("v") ? match[1] : `v${match[1]}`;
  }
  return fallback;
}

export function getChangelogFilePath() {
  const candidates = [
    path.resolve(process.cwd(), "CHANGELOG.md"),
    path.resolve(__dirname, "../CHANGELOG.md"),
    path.resolve(
      process.env.STUDY_ROOT || "",
      "90-System/workbench/CHANGELOG.md",
    ),
  ];
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  return path.resolve(process.cwd(), "CHANGELOG.md");
}

export function displayProductVersion(version) {
  return /^v?(1\.[01])(?:\.0)?$/.exec(version)?.[1] ?? version;
}
export function readCurrentVersion(fallback = "v0.1") {
  try {
    const file = getChangelogFilePath();
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, "utf8");
      return displayProductVersion(parseChangelogVersion(text, fallback));
    }
  } catch {}
  return fallback;
}

// Commit IDs are public build metadata. Resolve the checkout itself rather
// than trusting a CI variable that may describe a different event/ref.
export function readBuildCommit({
  required = false,
  cwd = path.resolve(__dirname, ".."),
  githubSha = process.env.GITHUB_SHA,
} = {}) {
  let commit;
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    })
      .trim()
      .toLowerCase();
  } catch {
    if (required || githubSha)
      throw new Error("无法确定构建提交，停止生产构建。");
    return null;
  }
  if (!/^[a-f0-9]{40}$/.test(commit)) {
    if (required || githubSha)
      throw new Error("构建提交格式无效，停止生产构建。");
    return null;
  }
  if (
    githubSha &&
    (!/^[a-fA-F0-9]{40}$/.test(githubSha) || githubSha.toLowerCase() !== commit)
  )
    throw new Error("GITHUB_SHA 与实际 checkout HEAD 不一致，停止构建。");
  return commit;
}

// A checkout SHA cannot identify the compiled sources if the worktree has
// additional changes. Never attach that SHA to a production build.
export function assertCleanBuildCheckout(cwd = path.resolve(__dirname, "..")) {
  let status;
  try {
    status = execFileSync(
      "git",
      ["status", "--porcelain", "--untracked-files=all"],
      {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      },
    );
  } catch {
    throw new Error("无法验证构建工作区，停止生产构建。");
  }
  if (status.trim())
    throw new Error("构建工作区存在未提交变更，停止生产构建。");
}

export default function versionPlugin() {
  const virtualId = "virtual:workbench-version";
  const resolvedVirtualId = "\0" + virtualId;
  let commit;

  return {
    name: "workbench-version",
    configResolved(config) {
      // Validate before Vite starts either the client or Worker build, and
      // keep both outputs tied to the same checkout for this build.
      commit = readBuildCommit({ required: config.command === "build" });
      if (config.command === "build") assertCleanBuildCheckout();
    },
    resolveId(id) {
      if (id === virtualId) {
        return resolvedVirtualId;
      }
    },
    load(id) {
      if (id === resolvedVirtualId) {
        const file = getChangelogFilePath();
        try {
          this.addWatchFile(file);
        } catch {}
        const version = readCurrentVersion("v0.1");
        const appCommit = commit === undefined ? readBuildCommit() : commit;
        return `export default ${JSON.stringify(version)};\nexport const appCommit=${JSON.stringify(appCommit)};\n`;
      }
    },
    handleHotUpdate({ file, server }) {
      return reloadVirtualModuleOn(
        file,
        server,
        getChangelogFilePath(),
        resolvedVirtualId,
      );
    },
  };
}
