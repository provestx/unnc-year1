// Public anonymous checks only. Never send cookies or follow a redirect.
// Versions upload/deploy does not attach, replace, or repair custom domains.
import { pathToFileURL } from "node:url";
import {
  primaryOrigin,
  legacyOrigin,
  legacyPortalOrigin,
} from "../lib/study-sites.mjs";

// Existing Cloudflare page rule. Never construct a request from Location.
const pageOrigin = "https://sal.salistudy.com";
const versionPath = "/api/public/app-version";
const read = (request, origin, path, method = "GET") =>
  request(origin + path, {
    method,
    redirect: "manual",
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(30000),
  });

// The two old entry points must still serve the site directly. A redirect
// would break an open tab and cannot stand in for a release identity check.
class VersionMismatch extends Error {}
async function verifyOnce(request, expectedCommit) {
  let commit = expectedCommit;
  const origins = [primaryOrigin, legacyOrigin, legacyPortalOrigin];
  for (const origin of origins) {
    const home = await read(request, origin, "/");
    await home.body?.cancel();
    const redirected =
      origin === primaryOrigin &&
      home.status === 302 &&
      home.headers.get("location") === pageOrigin + "/";
    if (redirected) origins.push(pageOrigin);
    else if (home.status !== 200)
      throw new Error(`Homepage returned HTTP ${home.status} on ${origin}`);
    const version = await read(request, origin, versionPath);
    if (version.status !== 200)
      throw new Error(`Version unavailable on ${origin}`);
    const actual = (await version.json()).commit;
    if (
      typeof actual !== "string" ||
      !/^[a-f0-9]{40}$/.test(actual) ||
      (commit && commit !== actual) ||
      (!redirected && home.headers.get("x-workbench-commit") !== actual) ||
      version.headers.get("x-workbench-commit") !== actual
    )
      throw new VersionMismatch(
        `Public release identity mismatch on ${origin}`,
      );
    commit = actual;
  }
  return 200;
}

// After version selection the edges can briefly disagree. Repeat only the
// anonymous reads, never the deployment, migration or any authenticated write.
export async function verifySiteOrigins(request, expectedCommit) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await verifyOnce(request, expectedCommit);
    } catch (error) {
      if (
        !expectedCommit ||
        !(error instanceof VersionMismatch) ||
        attempt >= 3
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 2) throw new Error("Expected no arguments");
  await verifySiteOrigins(fetch);
  console.log("Primary site and both legacy entry points verified");
}
