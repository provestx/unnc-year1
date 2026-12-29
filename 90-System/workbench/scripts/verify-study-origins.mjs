// Public anonymous checks only. Never send cookies or follow a redirect.
// Versions upload/deploy does not attach, replace, or repair custom domains.
import { pathToFileURL } from "node:url";
import {
  primaryOrigin,
  legacyOrigin,
  legacyPortalOrigin,
} from "../lib/study-sites.mjs";

const versionPath = "/api/public/app-version";
const redirects = new Set([301, 302, 307, 308]);
const read = (request, origin, path, method = "GET") =>
  request(origin + path, {
    method,
    redirect: "manual",
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(30000),
  });

function exactRedirect(response, path) {
  return (
    redirects.has(response.status) &&
    response.headers?.get("location") === primaryOrigin + path
  );
}

// Accept the two planned states: an intact old origin serving the same build,
// or an exact one-hop redirect after the separately coordinated edge cutover.
export async function verifySiteOrigins(request, expectedCommit) {
  let commit = expectedCommit;
  for (const origin of [primaryOrigin, legacyOrigin]) {
    const home = await read(request, origin, "/");
    await home.body?.cancel();
    if (origin === legacyOrigin && exactRedirect(home, "/")) continue;
    if (home.status !== 200)
      throw new Error(`Homepage returned HTTP ${home.status} on ${origin}`);
    const version = await read(request, origin, versionPath);
    if (version.status !== 200)
      throw new Error(`Version unavailable on ${origin}`);
    const actual = (await version.json()).commit;
    if (
      typeof actual !== "string" ||
      !/^[a-f0-9]{40}$/.test(actual) ||
      (commit && commit !== actual) ||
      home.headers.get("x-workbench-commit") !== actual ||
      version.headers.get("x-workbench-commit") !== actual
    )
      throw new Error(`Public release identity mismatch on ${origin}`);
    commit = actual;
  }
  return 200;
}

// Run explicitly after the last old-device and in-flight-operation exceptions
// have been cleared. No login/reset form is loaded by this probe.
export async function verifyLegacyRedirects(request) {
  for (const origin of [legacyOrigin, legacyPortalOrigin]) {
    for (const path of [
      "/",
      "/hub?check=study%2Fsite&tab=1&tab=2",
      versionPath,
      "/public/inscpvp",
      "/public/inscpvp/",
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await read(request, origin, path, method);
        await response.body?.cancel();
        if (!exactRedirect(response, path))
          throw new Error(
            `Legacy redirect not confirmed on ${origin}${path} (${method}, HTTP ${response.status})`,
          );
      }
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--redirects"))
    throw new Error("Expected no arguments or --redirects");
  await verifySiteOrigins(fetch);
  if (args.length) await verifyLegacyRedirects(fetch);
  console.log(
    args.length
      ? "Primary site and both legacy redirects verified"
      : "Primary and compatibility entry points verified",
  );
}
