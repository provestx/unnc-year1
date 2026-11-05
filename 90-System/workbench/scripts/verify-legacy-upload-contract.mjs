// This exact historical source issued a version-upload POST carrying a DO
// migration. Cloudflare documents that version upload cannot apply lifecycle
// changes and does not select traffic; this does not claim its request ended.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const legacySha = "ec11424af44cd02cdb99e3dfb4fefccb82c4ab2f";
const files = Object.freeze({
  "90-System/workbench/scripts/coordinate-large-worker-candidate.mjs":
    "2113f25cb93b0b2c4076b3d145e1094b3827047cc46aa3f524cc4842f022f841",
  "90-System/workbench/scripts/serialize-large-worker-candidate.mjs":
    "ded965a41707d111703a8c5ca7f2f8f07ed7f67a624318fa83a561943405da69",
  "90-System/workbench/scripts/large-release-cloudflare-adapter.mjs":
    "cf956507ac835c528e5bc5238ddc9fa3e9023d5a3e2ea93a8d34f7f279a8ef81",
});
export function verifyLegacyUploadContract(
  oldSha,
  newSha,
  { run = execFileSync } = {},
) {
  if (oldSha !== legacySha || !/^[a-f0-9]{40}$/.test(newSha ?? ""))
    throw Error("Historical upload contract unverified");
  for (const [file, expected] of Object.entries(files)) {
    let bytes;
    try {
      bytes = run("git", ["show", `${oldSha}:${file}`], {
        maxBuffer: 5_000_000,
      });
    } catch {
      throw Error("Historical upload source unavailable");
    }
    if (createHash("sha256").update(bytes).digest("hex") !== expected)
      throw Error("Historical upload source changed");
  }
  // The old pushed images must still match all potential parser and build inputs.
  try {
    run(
      "git",
      [
        "diff",
        "--exit-code",
        "--quiet",
        oldSha,
        newSha,
        "--",
        "90-System/workbench/services",
        "90-System/workbench/lib",
        "90-System/workbench/package-lock.json",
        "90-System/workbench/scripts/prepare-large-office-context.mjs",
        "90-System/workbench/scripts/prepare-large-image-context.mjs",
        "90-System/workbench/scripts/prepare-large-container-candidate.mjs",
      ],
      { stdio: "ignore" },
    );
  } catch (error) {
    if (error?.status === 1) throw Error("Image build inputs differ");
    throw Error("Image input history unavailable");
  }
  return true;
}
