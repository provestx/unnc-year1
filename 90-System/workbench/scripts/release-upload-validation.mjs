// Temporary user-clicked upload validation. There is deliberately no traffic
// selection, D1 write, asset import, secret update or rollback operation.
import fs from "node:fs";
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
  uploadRetained,
  releaseVariables,
} from "./release-retained-upload.mjs";
import { verifyTestedBuild } from "./release-tested-build.mjs";

const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
const bindings = (version) =>
  version.resources.bindings
    .map(({ name, type }) => ({ name, type }))
    .sort((a, b) => a.name.localeCompare(b.name));
const flags = (version) =>
  Object.fromEntries(
    Object.entries(releaseVariables).map(([name, expected]) => {
      const row = version.resources.bindings.find((item) => item.name === name);
      return [
        name,
        {
          present: Boolean(row),
          plainText: row?.type === "plain_text",
          satisfiesDesired: row?.text === expected,
        },
      ];
    }),
  );
const assets = (version) => version.resources.script_runtime.assets;
const retainedAssetSettings = (version) =>
  Object.fromEntries(
    Object.entries(assets(version)).filter(
      ([key]) => !["raw_run_worker_first", "run_worker_first"].includes(key),
    ),
  );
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
export async function validateUpload({
  sha,
  readActive = readActiveVersion,
  readPublic = publicVersion,
  upload = uploadRetained,
  read = cloudflare,
  writeReport,
}) {
  const before = await readActive(),
    visibleBefore = await readPublic();
  const report = {
    sourceCommit: sha,
    before: {
      bindingStructure: bindings(before.version),
      requiredFlags: flags(before.version),
      assetSettingKeys: Object.keys(assets(before.version)).sort(),
      publicVersion: visibleBefore,
    },
    candidateUploaded: false,
  };
  try {
    const id = await upload({ active: before, sha });
    report.candidateUploaded = true;
    const candidate = await read(
      `/workers/scripts/${workerName}/versions/${encodeURIComponent(id)}`,
    );
    report.candidate = {
      bindingStructure: bindings(candidate),
      requiredFlags: flags(candidate),
      assetSettingKeys: Object.keys(assets(candidate)).sort(),
    };
    report.bindingNamesAndTypesPreserved =
      canonical(bindings(before.version)) === canonical(bindings(candidate));
    report.retainedAssetSettingsPreserved =
      canonical(retainedAssetSettings(before.version)) ===
      canonical(retainedAssetSettings(candidate));
    report.workerFirst =
      assets(candidate).raw_run_worker_first === true ||
      assets(candidate).run_worker_first === true;
    report.requiredFlagsSatisfied = Object.values(flags(candidate)).every(
      (item) => item.present && item.plainText && item.satisfiesDesired,
    );
    if (
      ![
        report.bindingNamesAndTypesPreserved,
        report.retainedAssetSettingsPreserved,
        report.workerFirst,
        report.requiredFlagsSatisfied,
      ].every(Boolean)
    )
      throw new Error("Candidate configuration validation failed");
    report.status = "uploaded-configuration-verified";
  } finally {
    // Even a lost upload response must not be mistaken for a traffic change.
    const after = await readActive(),
      visibleAfter = await readPublic();
    report.activeVersionUnchanged = before.id === after.id;
    report.publicVersionUnchanged =
      canonical(visibleBefore) === canonical(visibleAfter);
    await writeReport(report);
    if (!report.activeVersionUnchanged || !report.publicVersionUnchanged)
      throw new Error(
        "Active production changed during upload validation; no deployment was performed by this runner",
      );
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
    verifyTestedBuild({ sha: process.env.RELEASE_SOURCE_SHA });
    const result = await validateUpload({
      sha: process.env.RELEASE_SOURCE_SHA,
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
      `仅上传验证成功：候选绑定名称/类型、资产设置与必要配置已回读；活动版本 ID 及公开版本未改变。没有切流。\n\n详细结构和布尔结果见本 run 的 upload-validation artifact。\n`,
    );
    console.log(
      JSON.stringify({
        status: result.status,
        activeVersionUnchanged: result.activeVersionUnchanged,
        publicVersionUnchanged: result.publicVersionUnchanged,
      }),
    );
  } catch (error) {
    console.error(
      error instanceof ReleaseOperationError
        ? error.message
        : "Upload validation failed; no traffic selection exists in this runner",
    );
    process.exitCode = 1;
  }
}
