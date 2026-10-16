// Three runner phases: trusted GET, offline serialization, trusted POST/readback.
// The token-bearing phases never install or execute candidate dependencies.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  cloudflare,
  workerName,
  productionOrigin,
  requireDispatch,
  ReleaseOperationError,
} from "./release-backup.mjs";
import {
  readActiveVersion,
  serializeRetained,
} from "./release-retained-upload.mjs";
import {
  bindingStructure as bindings,
  requiredFlags as flags,
  candidateConfiguration,
  bindingDeclarations,
} from "./release-candidate-config.mjs";
import { verifyTestedBuild } from "./release-tested-build.mjs";
import { verifiedBuild } from "./release-ci-status.mjs";
const route = `/workers/scripts/${workerName}`;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (value) => JSON.stringify(value);
export const validationMessage = (sha) =>
  `UNNC upload-validation ${sha} DO-NOT-DEPLOY`;
const assets = (version) => version.resources.script_runtime.assets;
async function publicVersion() {
  const response = await fetch(`${productionOrigin}/api/public/app-version`, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { "Cache-Control": "no-cache" },
  });
  const data = await response.json();
  if (
    !response.ok ||
    !/^[a-f0-9]{40}$/.test(data.commit ?? "") ||
    typeof data.version !== "string"
  )
    throw new ReleaseOperationError(
      `Public version read failed: HTTP ${response.status}`,
    );
  return { version: data.version, commit: data.commit };
}
async function assertLatest(active, read) {
  if ((await read(`${route}/versions`)).items?.[0]?.id !== active.id)
    throw new Error(
      "Latest version is not the active release; stop before upload",
    );
}
export async function captureUploadContext({
  sha,
  tree,
  mainSha,
  readActive = readActiveVersion,
  readPublic = publicVersion,
  read = cloudflare,
}) {
  const active = await readActive();
  await assertLatest(active, read);
  return {
    sourceCommit: sha,
    sourceTree: tree,
    promotedMainSha: mainSha,
    activeFingerprint: digest(active.id),
    publicVersion: await readPublic(),
    bindingStructure: bindings(active.version),
  };
}
export async function verifyUploadPromotion({
  sha,
  tree,
  mainSha,
  verify = verifiedBuild,
}) {
  if (
    !/^[a-f0-9]{40}$/.test(mainSha ?? "") ||
    !/^[a-f0-9]{40}$/.test(tree ?? "")
  )
    throw new Error(
      "Reviewed main promotion identity is required before upload",
    );
  const result = await verify({
    sha: mainSha,
    repository: process.env.GITHUB_REPOSITORY,
    token: process.env.GH_TOKEN,
  });
  if (result.sha !== sha || result.tree !== tree || result.mainSha !== mainSha)
    throw new Error("Main promotion changed before upload");
  return result;
}
export async function serializeUploadOnly({
  context,
  sha,
  serialize = serializeRetained,
}) {
  if (context.sourceCommit !== sha)
    throw new Error("Upload context source mismatch");
  if (process.env.CLOUDFLARE_API_TOKEN || process.env.CLOUDFLARE_API_KEY)
    throw new Error(
      "Offline serialization must not receive production credentials",
    );
  verifyTestedBuild({ sha, tree: context.sourceTree });
  return serialize({
    sha,
    validation: true,
    active: { version: { resources: { bindings: context.bindingStructure } } },
  });
}
export async function postPreparedUpload({
  bytes,
  contentType,
  context,
  sha,
  read = cloudflare,
}) {
  if (
    context.sourceCommit !== sha ||
    !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(contentType)
  )
    throw new Error("Invalid prepared upload context");
  const form = await new Response(bytes, {
    headers: { "Content-Type": contentType },
  }).formData();
  const metadata = JSON.parse(form.get("metadata"));
  if (
    form.getAll("metadata").length !== 1 ||
    metadata.annotations?.["workers/message"] !== validationMessage(sha) ||
    metadata.keep_assets !== true ||
    canonical(metadata.assets) !==
      canonical({ config: { run_worker_first: true } }) ||
    canonical(metadata.bindings) !==
      canonical(bindingDeclarations(context.bindingStructure))
  )
    throw new Error("Prepared upload safety metadata failed");
  const result = await read(`${route}/versions?bindings_inherit=strict`, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: bytes,
  });
  if (typeof result?.id !== "string")
    throw new Error("Version upload returned no candidate ID");
  return result.id;
}
export async function validateUpload({
  sha,
  context,
  readActive = readActiveVersion,
  readPublic = publicVersion,
  upload,
  read = cloudflare,
  writeReport,
}) {
  const report = { sourceCommit: sha, candidateUploaded: false };
  let before, visibleBefore;
  try {
    before = await readActive();
    visibleBefore = await readPublic();
    report.before = {
      bindingStructure: bindings(before.version),
      requiredFlags: flags(before.version),
      assetSettingKeys: Object.keys(assets(before.version)).sort(),
      publicVersion: visibleBefore,
    };
    if (
      context &&
      (context.sourceCommit !== sha ||
        context.activeFingerprint !== digest(before.id) ||
        canonical(context.publicVersion) !== canonical(visibleBefore) ||
        canonical(context.bindingStructure) !==
          canonical(bindings(before.version)))
    )
      throw new Error("Active production changed before upload");
    await assertLatest(before, read);
    const id = await upload({ active: before, sha });
    report.candidateUploaded = true;
    const candidate = await read(`${route}/versions/${encodeURIComponent(id)}`);
    report.candidate = {
      bindingStructure: bindings(candidate),
      requiredFlags: flags(candidate),
      assetSettingKeys: Object.keys(assets(candidate)).sort(),
    };
    Object.assign(report, candidateConfiguration(before.version, candidate));
    if (!report.valid)
      throw new Error("Candidate configuration validation failed");
    if (candidate.annotations?.["workers/message"] !== validationMessage(sha))
      throw new Error("Candidate upload-only annotation did not read back");
    report.status = "uploaded-configuration-verified";
  } finally {
    // A lost response is inconclusive. Always save that fact, even when the
    // final GET itself fails; never replace it with a successful no-change claim.
    try {
      const after = await readActive(),
        visibleAfter = await readPublic();
      report.activeVersionUnchanged = before ? before.id === after.id : null;
      report.publicVersionUnchanged = visibleBefore
        ? canonical(visibleBefore) === canonical(visibleAfter)
        : null;
      report.liveReadback =
        before && visibleBefore ? "confirmed" : "unconfirmed";
    } catch {
      report.liveReadback = "unconfirmed";
    }
    await writeReport(report);
    if (report.liveReadback !== "confirmed")
      throw new Error("Post-upload live verification unconfirmed");
    if (!report.activeVersionUnchanged || !report.publicVersionUnchanged)
      throw new Error("Active production changed during upload validation");
  }
  return report;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    requireDispatch();
    if (process.env.UPLOAD_OPERATION !== "validate-upload-only")
      throw new Error("Explicit upload-only operation required");
    const sha = process.env.RELEASE_SOURCE_SHA;
    if (!/^[a-f0-9]{40}$/.test(sha ?? ""))
      throw new Error("Invalid release source");
    const directory = "outputs/upload-validation-work";
    fs.mkdirSync(directory, { recursive: true });
    const file = (name) => path.join(directory, name);
    const load = (name) => JSON.parse(fs.readFileSync(file(name), "utf8"));
    if (process.argv[2] === "--inspect") {
      fs.writeFileSync(
        file("context.json"),
        JSON.stringify(
          await captureUploadContext({
            sha,
            tree: process.env.RELEASE_SOURCE_TREE,
            mainSha: process.env.RELEASE_PROMOTED_MAIN_SHA,
          }),
        ),
      );
    } else if (process.argv[2] === "--serialize") {
      const result = await serializeUploadOnly({
        context: load("context.json"),
        sha,
      });
      fs.writeFileSync(file("multipart.bin"), result.bytes);
      fs.writeFileSync(
        file("multipart.json"),
        JSON.stringify({
          contentType: result.contentType,
          sha256: digest(result.bytes),
        }),
      );
    } else if (process.argv[2] === "--upload") {
      const context = load("context.json"),
        multipart = load("multipart.json"),
        bytes = fs.readFileSync(file("multipart.bin"));
      if (
        context.promotedMainSha !== process.env.RELEASE_PROMOTED_MAIN_SHA ||
        context.promotedMainSha !== process.env.GITHUB_SHA
      )
        throw new Error(
          "Reviewed main promotion identity is required before upload",
        );
      if (digest(bytes) !== multipart.sha256)
        throw new Error("Prepared upload checksum failed");
      const result = await validateUpload({
        sha,
        context,
        upload: async () => {
          await verifyUploadPromotion({
            sha,
            tree: context.sourceTree,
            mainSha: context.promotedMainSha,
          });
          return postPreparedUpload({
            bytes,
            contentType: multipart.contentType,
            context,
            sha,
          });
        },
        writeReport: async (report) => {
          fs.mkdirSync("outputs/upload-validation", { recursive: true });
          fs.writeFileSync(
            "outputs/upload-validation/observations.json",
            JSON.stringify(report, null, 2) + "\n",
          );
        },
      });
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `仅上传验证成功：候选 DO-NOT-DEPLOY 标记、绑定与资产设置已回读；活动版本及公开版本未改变，没有切流。\n\n候选成为 latest 后，在正式 1.1 发布前不要运行旧 1.0 hotfix 或更改 dashboard 设置/secret；请安排临近正式发布时验证。验证完成后应删除临时验证工作流。\n`,
      );
      console.log(
        JSON.stringify({
          status: result.status,
          activeVersionUnchanged: result.activeVersionUnchanged,
          publicVersionUnchanged: result.publicVersionUnchanged,
        }),
      );
    } else throw new Error("Unsupported validation phase");
  } catch (error) {
    const safe =
      /^(?:Candidate configuration validation failed|Candidate upload-only annotation did not read back|Active production changed|Post-upload live verification unconfirmed|Latest version is not the active release|Prepared upload safety metadata failed|Main promotion changed before upload|Reviewed main promotion identity is required before upload)/.test(
        error.message,
      );
    console.error(
      error instanceof ReleaseOperationError || safe
        ? error.message
        : "Upload validation failed; no traffic selection exists in this runner",
    );
    process.exitCode = 1;
  }
}
