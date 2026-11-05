// Explicitly isolated synthetic test. The supplied Worker ID is a label, not
// production readback and not authorization to deploy or select a version.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { runRangeBrowserAcceptance } from "./range-browser-acceptance.mjs";

export async function runIsolatedRangeAcceptance({
  env = process.env,
  git = execFileSync,
  probe = runRangeBrowserAcceptance,
} = {}) {
  const sha = env.EXPECTED_RELEASE_SHA;
  const label = env.RANGE_EXPECTED_CLOSED_VERSION;
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(label ?? "") ||
    typeof probe !== "function"
  )
    throw Error("Exact source and closed-version label required");
  const head = git("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const status = git(
    "git",
    ["status", "--porcelain=v1", "--untracked-files=all"],
    { encoding: "utf8" },
  );
  if (head !== sha || status.trim())
    throw Error("Exact clean checkout required");
  const result = await probe({ sourceSha: sha, activeVersionId: label });
  if (
    result?.sourceSha !== sha ||
    result.activeVersionId !== label ||
    !/^[a-f0-9]{64}$/.test(result.bundleSha256 ?? "") ||
    result.pdf !== true ||
    result.office !== true ||
    result.image !== true ||
    result.remote !== true
  )
    throw Error("Isolated browser result unconfirmed");
  if (
    git("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== sha ||
    git("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
      encoding: "utf8",
    }).trim()
  )
    throw Error("Checkout changed during browser acceptance");
  return {
    ...result,
    isolatedOnly: true,
    activeVersionIdVerified: false,
    fullUploadVerified: false,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runIsolatedRangeAcceptance()));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (
      /^Remote probe (?:pdf|docx|pptx|image) failed at (?:pdf_assets|renderer_setup|browser_launch|pdf_render|image_render|office_parse) \((?:TypeError|RangeError|AbortError|TimeoutError|error); (?:0|[1-9][0-9]{0,5}) ms\)$/.test(
        message,
      )
    )
      console.error(message);
    else
      console.error(
        "Isolated range browser acceptance unavailable or failed; no deployment was attempted.",
      );
    process.exitCode = 1;
  }
}
