// Compare the tested commit with the candidate. This proves only which source
// files changed; it does not prove the remote test happened or passed.
import { execFileSync } from "node:child_process";
const prefix = "90-System/workbench/";
const paths = Object.freeze([
  "build/range-pdf-assets-plugin.mjs",
  "vite.config.ts",
  "package.json",
  "package-lock.json",
  "cloud/worker.ts",
  "cloud/routine-fire.ts",
  "cloud/stage2-modules.ts",
  "cloud/production-assembly.ts",
  "cloud/production-model-ports.ts",
  "cloud/production-large-upload.ts",
  "cloud/production-range-entry.ts",
  "cloud/production-range-infrastructure.ts",
  "cloud/intake/large-range-browser.ts",
  "cloud/intake/large-range-browser-run.ts",
  "cloud/intake/large-range-pdf.ts",
  "cloud/intake/large-range-office.ts",
  "cloud/intake/large-range-office-parser.ts",
  "cloud/intake/large-range-image.ts",
  "cloud/intake/large-range-image-browser.ts",
  "cloud/intake/large-range-image-parser.ts",
  "cloud/intake/large-upload-api.ts",
  "cloud/intake/large-upload-repository.ts",
  "cloud/intake/large-upload-service.ts",
  "cloud/intake/large-upload-storage.ts",
  "cloud/intake/verified-large-range-source.ts",
  "lib/intake/parsing.ts",
]);
export function compareRangeAcceptanceSource({
  testedSha,
  candidateSha,
  cwd,
  run = execFileSync,
} = {}) {
  if (
    ![testedSha, candidateSha].every((value) =>
      /^[a-f0-9]{40}$/.test(value ?? ""),
    ) ||
    typeof cwd !== "string" ||
    !cwd
  )
    throw new Error("Exact acceptance source revisions required");
  let output;
  try {
    for (const sha of [testedSha, candidateSha])
      run("git", ["cat-file", "-e", `${sha}^{commit}`], {
        cwd,
        stdio: "ignore",
      });
    output = run(
      "git",
      [
        "diff",
        "--name-only",
        "-z",
        testedSha,
        candidateSha,
        "--",
        ...paths.map((name) => ":(top)" + prefix + name),
      ],
      { cwd, encoding: "utf8", maxBuffer: 1024 * 1024 },
    );
  } catch {
    throw new Error("Acceptance source comparison unavailable");
  }
  const changed = output.split("\0").filter(Boolean);
  if (changed.some((name) => !paths.some((path) => name === prefix + path)))
    throw new Error("Unexpected acceptance source path");
  return Object.freeze({
    testedSha,
    candidateSha,
    exactSource: testedSha === candidateSha,
    changed: Object.freeze(changed),
    scopedInputsUnchanged: changed.length === 0,
    provesRemoteAcceptance: false,
  });
}
