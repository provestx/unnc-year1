// Fixed, user-authorized combined release. No secret values are read or logged.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { accountId, requireDispatch } from "./release-backup.mjs";
import { readActiveVersion } from "./release-retained-upload.mjs";

requireDispatch();
if (
  ![
    "openai-email-once",
    "invite-openai-once",
    "grade-fix-once",
    "learning-email-20261102-once",
    "tutorial-guide-20261102-once",
    "fixes-1-20-20261102-once",
    "recall-followup-20261102-once",
    "guided-valid-feedback-20261102-once",
    "learning-batch-20261102-once",
    "temporary-unlimited-20261102-once",
    "audit-fixes-20261102-once",
    "archived-ocr-20261102-once",
    "regeneration-denied-20261103-once",
    "provider-diagnostic-20261103-once",
    "one-time-openai-diagnostic-20261103-once",
    "scheduled-openai-diagnostic-20261103-once",
    "cleanup-openai-diagnostic-20261103-once",
    "rejected-question-retry-20261103-once",
    "queue-read-deadline-20261103-once",
    "long-question-evidence-20261103-once",
    "compact-question-evidence-20261103-once",
    "background-question-queue-20261103-once",
    "today-loading-20261103-once",
    "intake-guard-read-20261103-once",
    "serial-upload-wakeup-20261103-once",
    "grade-readbacks-20261103-once",
    "idle-prefetch-20261103-once",
    "intake-stage-timing-20261103-once",
    "verified-assets-save-20261103-once",
    "grade-identity-20261103-once",
    "queue-archive-refresh-20261103-once",
    "archived-scan-pipeline-20261103-once",
    "background-question-compat-20261103-once",
    "combined-source-records-20261104-once",
  ].includes(process.env.RELEASE_VALIDATION_SCOPE) ||
  ([
    "learning-email-20261102-once",
    "tutorial-guide-20261102-once",
    "fixes-1-20-20261102-once",
    "recall-followup-20261102-once",
    "guided-valid-feedback-20261102-once",
    "learning-batch-20261102-once",
    "temporary-unlimited-20261102-once",
    "audit-fixes-20261102-once",
    "archived-ocr-20261102-once",
    "regeneration-denied-20261103-once",
    "provider-diagnostic-20261103-once",
    "one-time-openai-diagnostic-20261103-once",
    "scheduled-openai-diagnostic-20261103-once",
    "cleanup-openai-diagnostic-20261103-once",
    "rejected-question-retry-20261103-once",
    "queue-read-deadline-20261103-once",
    "long-question-evidence-20261103-once",
    "compact-question-evidence-20261103-once",
    "background-question-queue-20261103-once",
    "today-loading-20261103-once",
    "intake-guard-read-20261103-once",
    "serial-upload-wakeup-20261103-once",
    "grade-readbacks-20261103-once",
    "idle-prefetch-20261103-once",
    "intake-stage-timing-20261103-once",
    "verified-assets-save-20261103-once",
    "grade-identity-20261103-once",
    "queue-archive-refresh-20261103-once",
    "archived-scan-pipeline-20261103-once",
    "background-question-compat-20261103-once",
    "combined-source-records-20261104-once",
  ].includes(process.env.RELEASE_VALIDATION_SCOPE)
    ? process.env.RELEASE_ADD_EMAIL_BINDING !== "false"
    : process.env.RELEASE_ADD_EMAIL_BINDING !== "true") ||
  (![
    "grade-fix-once",
    "learning-email-20261102-once",
    "tutorial-guide-20261102-once",
    "fixes-1-20-20261102-once",
    "recall-followup-20261102-once",
    "guided-valid-feedback-20261102-once",
    "learning-batch-20261102-once",
    "temporary-unlimited-20261102-once",
    "audit-fixes-20261102-once",
    "archived-ocr-20261102-once",
    "regeneration-denied-20261103-once",
    "provider-diagnostic-20261103-once",
    "one-time-openai-diagnostic-20261103-once",
    "scheduled-openai-diagnostic-20261103-once",
    "cleanup-openai-diagnostic-20261103-once",
    "rejected-question-retry-20261103-once",
    "queue-read-deadline-20261103-once",
    "long-question-evidence-20261103-once",
    "compact-question-evidence-20261103-once",
    "background-question-queue-20261103-once",
    "today-loading-20261103-once",
    "intake-guard-read-20261103-once",
    "serial-upload-wakeup-20261103-once",
    "grade-readbacks-20261103-once",
    "idle-prefetch-20261103-once",
    "intake-stage-timing-20261103-once",
    "verified-assets-save-20261103-once",
    "grade-identity-20261103-once",
    "queue-archive-refresh-20261103-once",
    "archived-scan-pipeline-20261103-once",
    "background-question-compat-20261103-once",
    "combined-source-records-20261104-once",
  ].includes(process.env.RELEASE_VALIDATION_SCOPE) &&
    process.env.RELEASE_EMAIL_TEST_RECIPIENT !== "provestx@gmail.com")
)
  throw Error("Incorrect combined release inputs");
const sha = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
if (
  !/^[a-f0-9]{40}$/.test(sha) ||
  sha !== process.env.EXPECTED_RELEASE_SHA ||
  sha !== process.env.GITHUB_SHA
)
  throw Error("Combined records source mismatch");
const mainResponse = await fetch(
  `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/git/ref/heads/main`,
  {
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
    },
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  },
);
if (
  !mainResponse.ok ||
  (await mainResponse.json()).object?.sha !== sha ||
  process.env.GITHUB_REPOSITORY !== "provestx/unnc-year1"
)
  throw Error("Main changed before record upload");
const { version } = await readActiveVersion();
const bindings = version.resources.bindings;
if (
  !["OPENAI_API_KEY", "EMAIL_CODE_SECRET"].every((name) =>
    bindings.some((row) => row.name === name && row.type === "secret_text"),
  )
)
  throw Error("Both approved secrets must exist before record upload");
const enabled = bindings.find(
  (row) => row.name === "EMAIL_VERIFICATION_ENABLED",
);
if (
  enabled &&
  (enabled.type !== "plain_text" ||
    ([
      "grade-fix-once",
      "learning-email-20261102-once",
      "tutorial-guide-20261102-once",
      "fixes-1-20-20261102-once",
      "recall-followup-20261102-once",
      "guided-valid-feedback-20261102-once",
      "learning-batch-20261102-once",
      "temporary-unlimited-20261102-once",
      "audit-fixes-20261102-once",
      "archived-ocr-20261102-once",
      "regeneration-denied-20261103-once",
      "provider-diagnostic-20261103-once",
      "one-time-openai-diagnostic-20261103-once",
      "scheduled-openai-diagnostic-20261103-once",
      "cleanup-openai-diagnostic-20261103-once",
      "rejected-question-retry-20261103-once",
      "queue-read-deadline-20261103-once",
      "long-question-evidence-20261103-once",
      "compact-question-evidence-20261103-once",
      "background-question-queue-20261103-once",
      "today-loading-20261103-once",
      "intake-guard-read-20261103-once",
      "serial-upload-wakeup-20261103-once",
      "grade-readbacks-20261103-once",
      "idle-prefetch-20261103-once",
      "intake-stage-timing-20261103-once",
      "verified-assets-save-20261103-once",
      "grade-identity-20261103-once",
      "queue-archive-refresh-20261103-once",
      "archived-scan-pipeline-20261103-once",
      "background-question-compat-20261103-once",
      "combined-source-records-20261104-once",
    ].includes(process.env.RELEASE_VALIDATION_SCOPE)
      ? !["true", "false"].includes(enabled.text)
      : enabled.text !== "false"))
)
  throw Error("Email verification must remain disabled");
const bucket = bindings.find(
  (row) => row.name === "MATERIAL_ORIGINALS" && row.type === "r2_bucket",
)?.bucket_name;
if (typeof bucket !== "string" || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(bucket))
  throw Error("Active material bucket is unavailable");
const destination = resolve(process.env.OPENAI_RECORDS_PATH || "");
if (!process.env.OPENAI_RECORDS_PATH)
  throw Error("Missing temporary record directory");
const output = JSON.parse(
  execFileSync(
    process.execPath,
    ["scripts/prepare-openai-records.mjs", destination],
    { encoding: "utf8" },
  ),
);
if (
  output.sourceRevision !== sha ||
  output.approvalId !==
    ([
      "invite-openai-once",
      "grade-fix-once",
      "learning-email-20261102-once",
      "tutorial-guide-20261102-once",
      "fixes-1-20-20261102-once",
      "recall-followup-20261102-once",
      "guided-valid-feedback-20261102-once",
      "learning-batch-20261102-once",
      "temporary-unlimited-20261102-once",
      "audit-fixes-20261102-once",
      "archived-ocr-20261102-once",
      "regeneration-denied-20261103-once",
      "provider-diagnostic-20261103-once",
      "one-time-openai-diagnostic-20261103-once",
      "scheduled-openai-diagnostic-20261103-once",
      "cleanup-openai-diagnostic-20261103-once",
      "rejected-question-retry-20261103-once",
      "queue-read-deadline-20261103-once",
      "long-question-evidence-20261103-once",
      "compact-question-evidence-20261103-once",
      "background-question-queue-20261103-once",
      "today-loading-20261103-once",
      "intake-guard-read-20261103-once",
      "serial-upload-wakeup-20261103-once",
      "grade-readbacks-20261103-once",
      "idle-prefetch-20261103-once",
      "intake-stage-timing-20261103-once",
      "verified-assets-save-20261103-once",
      "grade-identity-20261103-once",
      "queue-archive-refresh-20261103-once",
      "archived-scan-pipeline-20261103-once",
      "background-question-compat-20261103-once",
      "combined-source-records-20261104-once",
    ].includes(process.env.RELEASE_VALIDATION_SCOPE)
      ? `openai-luna-usd-20261101-${sha}`
      : "openai-luna-usd-20261101") ||
  !Array.isArray(output.files) ||
  output.files.length !== 3
)
  throw Error("Generated record identity mismatch");
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) throw Error("Missing workflow credential");
for (const name of output.files) {
  if (
    !/^release-reviews\/(?:model\/openai-luna-usd-20261101(?:-[a-f0-9]{40})?\.json|evidence\/(?:input_bound|settlement)\/[a-f0-9]{64}\.json)$/.test(
      name,
    )
  )
    throw Error("Unexpected record key");
  const bytes = await readFile(join(destination, name));
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucket)}/objects/${name.split("/").map(encodeURIComponent).join("/")}`;
  const request = (method, body, extra = {}) =>
    fetch(url, {
      method,
      body,
      headers: { Authorization: `Bearer ${token}`, ...extra },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
  let response = await request("GET");
  if (response.status === 404) {
    response = await request("PUT", bytes, {
      "Content-Type": "application/json",
      "If-None-Match": "*",
    });
    if (!response.ok)
      throw Error(`Record upload failed: HTTP ${response.status}`);
    response = await request("GET");
  }
  if (!response.ok || !Buffer.from(await response.arrayBuffer()).equals(bytes))
    throw Error(
      "Existing or uploaded record differs; stopped without overwrite",
    );
  console.log(
    JSON.stringify({
      event: "approved-record-confirmed",
      key: name,
      sourceRevision: sha,
    }),
  );
}
