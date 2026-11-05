// Read-only remote digest verification, using the existing Docker credentials
// established by the image build. Never logs manifests or credentials.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { accountId, releaseConfig } from "./release-backup.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

// Wrangler's existing release identity obtains a short-lived pull-only registry
// token. It is held only in memory and used solely for read-only manifest HEADs.
export async function issueTemporaryRegistryRead({ runWrangler } = {}) {
  if (typeof runWrangler !== "function")
    throw Error("Registry authority unavailable");
  let credentials;
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-registry-read-"),
  );
  try {
    const config = releaseConfig(directory);
    const result = await runWrangler([
      "containers",
      "registries",
      "credentials",
      "registry.cloudflare.com",
      "--pull",
      "--expiration-minutes",
      "5",
      "--json",
      "--config",
      config,
    ]);
    credentials = JSON.parse(result.stdout);
  } catch (error) {
    if ([401, 403].includes(error?.httpStatus))
      throw Error("Temporary registry authentication rejected");
    if (error?.httpStatus === 429)
      throw Error("Temporary registry rate limited");
    throw Error("Temporary registry authentication unavailable");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  if (
    credentials?.account_id !== accountId ||
    credentials.registry_host !== "registry.cloudflare.com" ||
    typeof credentials.username !== "string" ||
    !credentials.username ||
    typeof credentials.password !== "string" ||
    !credentials.password
  )
    throw Error("Temporary registry authentication unavailable");
  return credentials;
}
export async function verifyLargeRegistryImagesWithTemporaryRead(
  images,
  { issue, request = fetch } = {},
) {
  if (
    typeof issue !== "function" ||
    !images ||
    Object.keys(images).sort().join(",") !== "image,office,pdf"
  )
    throw Error("Image inventory invalid");
  for (const kind of ["pdf", "office", "image"])
    if (
      !new RegExp(
        `^registry\\.cloudflare\\.com/${accountId}/unnc-${kind}@sha256:[a-f0-9]{64}$`,
      ).test(images[kind] ?? "")
    )
      throw Error("Image digest invalid");
  const credentials = await issue();
  if (
    credentials?.account_id !== accountId ||
    credentials.registry_host !== "registry.cloudflare.com" ||
    typeof credentials.username !== "string" ||
    !credentials.username ||
    typeof credentials.password !== "string" ||
    !credentials.password
  )
    throw Error("Temporary registry authentication unavailable");
  const authorization = `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString("base64")}`;
  for (const kind of ["pdf", "office", "image"]) {
    const digest = images[kind].split("@")[1];
    const url = `https://registry.cloudflare.com/v2/${accountId}/unnc-${kind}/manifests/${digest}`;
    let response;
    try {
      response = await request(url, {
        method: "HEAD",
        headers: {
          Authorization: authorization,
          Accept:
            "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw Error("Remote image digest unavailable");
    }
    if ([401, 403].includes(response.status))
      throw Error("Temporary registry authentication rejected");
    if (!response.ok) throw Error("Remote image digest unavailable");
    if (response.headers.get("docker-content-digest") !== digest)
      throw Error("Remote image digest mismatch");
  }
  return true;
}
