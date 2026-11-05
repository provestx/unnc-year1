// Read-only remote digest verification, using the existing Docker credentials
// established by the image build. Never logs manifests or credentials.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { accountId } from "./release-backup.mjs";
const execute = promisify(execFile);
export async function verifyLargeRegistryImages(
  images,
  { run = execute } = {},
) {
  if (!images || Object.keys(images).sort().join(",") !== "image,office,pdf")
    throw Error("Image inventory invalid");
  for (const kind of ["pdf", "office", "image"]) {
    const ref = images[kind];
    if (
      !new RegExp(
        `^registry\\.cloudflare\\.com/${accountId}/unnc-${kind}@sha256:[a-f0-9]{64}$`,
      ).test(ref ?? "")
    )
      throw Error("Image digest invalid");
    let stdout;
    try {
      ({ stdout } = await run("docker", ["manifest", "inspect", "-v", ref], {
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      }));
    } catch {
      throw Error("Remote image digest unavailable");
    }
    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      throw Error("Remote image digest unavailable");
    }
    if (parsed?.Descriptor?.digest !== ref.split("@")[1])
      throw Error("Remote image digest mismatch");
  }
  return true;
}
