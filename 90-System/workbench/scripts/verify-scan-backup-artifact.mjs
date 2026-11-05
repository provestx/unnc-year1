// Verify the exact private Actions artifact from this workflow run, including
// its archived D1 bytes, without exposing credentials or archive contents.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";

export async function verifyScanBackupArtifact({
  artifactId,
  runId,
  sourceSha,
  backupSha256,
  directory,
  env = process.env,
  request = fetch,
}) {
  if (
    !/^[1-9][0-9]*$/.test(artifactId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
    !env.GH_TOKEN ||
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "")
  )
    return false;
  const base = `https://api.github.com/repos/provestx/unnc-year1/actions/artifacts/${artifactId}`;
  const headers = {
    Authorization: `Bearer ${env.GH_TOKEN}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const metadataResponse = await request(base, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!metadataResponse.ok) return false;
  const metadata = await metadataResponse.json();
  if (
    String(metadata.id) !== artifactId ||
    String(metadata.workflow_run?.id) !== runId ||
    metadata.workflow_run?.head_sha !== sourceSha ||
    metadata.expired !== false ||
    !Number.isSafeInteger(metadata.size_in_bytes) ||
    metadata.size_in_bytes <= 0 ||
    metadata.size_in_bytes > 500_000_000 ||
    !/^sha256:[a-f0-9]{64}$/.test(metadata.digest ?? "")
  )
    return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-cutover-proof-"));
  const zip = path.join(dir, "artifact.zip"),
    digest = createHash("sha256");
  try {
    const response = await request(`${base}/zip`, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok || !response.body) return false;
    let size = 0;
    const bounded = new Transform({
      transform(chunk, _encoding, cb) {
        size += chunk.length;
        if (size > 500_000_000) return cb(Error("artifact too large"));
        digest.update(chunk);
        cb(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body),
      bounded,
      fs.createWriteStream(zip, { mode: 0o600, flags: "wx" }),
    );
    if (`sha256:${digest.digest("hex")}` !== metadata.digest) return false;
    const names = execFileSync("unzip", ["-Z", "-1", zip], {
      encoding: "utf8",
      maxBuffer: 4096,
    })
      .trim()
      .split(/\r?\n/)
      .sort();
    if (names.join(",") !== "database.sql,recovery.json") return false;
    const archivedRecovery = execFileSync(
      "unzip",
      ["-p", zip, "recovery.json"],
      { maxBuffer: 65536 },
    );
    const localRecovery = fs.readFileSync(
      path.join(directory, "recovery.json"),
    );
    if (!archivedRecovery.equals(localRecovery)) return false;
    const hasher = createHash("sha256"),
      unzip = spawn("unzip", ["-p", zip, "database.sql"], {
        stdio: ["ignore", "pipe", "ignore"],
      });
    const done = new Promise((resolve, reject) => {
      unzip.once("error", reject);
      unzip.once("close", (code) =>
        code === 0 ? resolve() : reject(Error("archive read failed")),
      );
    });
    let total = 0;
    for await (const chunk of unzip.stdout) {
      total += chunk.length;
      if (total > 2_000_000_000) {
        unzip.kill();
        throw Error("backup too large");
      }
      hasher.update(chunk);
    }
    await done;
    return total > 0 && hasher.digest("hex") === backupSha256;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
