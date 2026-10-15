// Read-only, no paid calls. Real repository samples remain private and unchanged.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { startParserWorker } from "../tests/fixtures/stage2-workerd.mjs";

const app = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(app, "../..");
const files = [
  "10-Semester-1/CALC/Week03/week03-lecture-01-functions.pdf",
  "10-Semester-1/ECON/Week03/week03-lecture-01-topic1-intro.pdf",
  "10-Semester-1/RWAC/Week03/week03-other-01-lesson1-email-genre.pptx",
  "10-Semester-1/RWAC/Week03/week03-lecture-01-lesson1-1-introduction-to-rwac.pptx",
  "20-Admin/ITSTP/course-guide-itstp-autumn-2026.docx",
];
export async function verifyRepositorySamples() {
  const cleanup = [];
  try {
    const worker = await startParserWorker({ after: (fn) => cleanup.push(fn) });
    const samples = [];
    for (const relative of files) {
      const full = path.join(repo, relative);
      const bytes = fs.readFileSync(full);
      const before = createHash("sha256").update(bytes).digest("hex");
      const result = await worker.parse(bytes, path.basename(full));
      const after = createHash("sha256")
        .update(fs.readFileSync(full))
        .digest("hex");
      if (before !== after) throw Error("Read-only sample changed");
      samples.push({
        path: relative,
        sha256: before,
        byteLength: bytes.length,
        ...result,
      });
    }
    return {
      codeSha: spawnSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).stdout.trim(),
      dirtyWorkingTree:
        spawnSync("git", ["diff", "--quiet"], { cwd: repo }).status !== 0,
      limits: worker.limits,
      bundleBytes: worker.bundleBytes,
      samples,
      metrics: worker.metrics(),
      scope:
        "local workerd, read-only samples, no source text returned, no OCR/AI/network",
    };
  } finally {
    for (const fn of cleanup.reverse()) await fn();
  }
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
)
  console.log(JSON.stringify(await verifyRepositorySamples(), null, 2));
