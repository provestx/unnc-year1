// Generate non-secret candidate records for the existing R2 model loader.
// No credentials, network access, production writes, or API calls.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const destination = process.argv[2] && resolve(process.argv[2]);
if (!destination || process.argv.length !== 3)
  throw Error("Specify one new output directory");
const git = (...args) =>
  execFileSync("git", args, { cwd: app, encoding: "utf8" }).trim();
const sourceRevision = git("rev-parse", "HEAD");
if (
  !/^[a-f0-9]{40}$/.test(sourceRevision) ||
  git("status", "--porcelain", "--untracked-files=all")
)
  throw Error("A clean committed checkout is required");
const checkedAt = "2026-11-01T08:41:12.000Z";
// Operational freshness limit, not a promise from OpenAI about price changes.
// Refresh this versioned snapshot when prices change or before its 90-day end.
const expiresAt = "2027-01-30T08:41:12.000Z";
if (Date.now() < Date.parse(checkedAt) || Date.now() >= Date.parse(expiresAt))
  throw Error(
    "Price snapshot expired; update the facts before generating records",
  );
const canonical = (value) =>
  JSON.stringify(
    (function sorted(v) {
      return Array.isArray(v)
        ? v.map(sorted)
        : v && typeof v === "object"
          ? Object.fromEntries(
              Object.entries(v)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, x]) => [k, sorted(x)]),
            )
          : v;
    })(value),
  );
const hash = (value) => createHash("sha256").update(value).digest("hex");
const digest = (value) => hash(canonical(value));
const temp = await mkdtemp(join(tmpdir(), "luna-records-"));
let templates;
try {
  const bundle = join(temp, "templates.mjs");
  await build({
    entryPoints: [join(app, "cloud/production-model-ports.ts")],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const modelTemplatesModule = await import(pathToFileURL(bundle));
  templates = modelTemplatesModule
    .managedProductionModelTemplates()
    .map(({ id, purpose, text }) => ({ id, purpose, sha256: hash(text) }));
} finally {
  await rm(temp, { recursive: true, force: true });
}

const invitationRelease = [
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
].includes(process.env.RELEASE_VALIDATION_SCOPE);
const approvalId = invitationRelease
  ? `openai-luna-usd-20261101-${sourceRevision}`
  : "openai-luna-usd-20261101";
const boundDocument = {
  model: "gpt-6-luna",
  inputUpperTokens: 1050000,
  includesTextAndImages: true,
  rationale:
    "The entire documented context window is counted as input, with output counted separately." +
    (invitationRelease ? ` Source revision: ${sourceRevision}.` : ""),
  sources: [
    "https://developers.openai.com/api/docs/models/gpt-6-luna",
    "https://developers.openai.com/api/docs/guides/images-vision",
    "https://developers.openai.com/api/docs/guides/conversation-state",
  ],
};
const priceDocument = {
  model: "gpt-6-luna",
  currency: "USD",
  asOf: checkedAt,
  inputUsdMicrosPerMillion: 1100000,
  outputUsdMicrosPerMillion: 1650000,
  rationale:
    "Conservative long-context rates include Fast, regional premium and 12h cache write; no tools or other billed features are requested. Taxes are outside this model budget." +
    (invitationRelease ? ` Source revision: ${sourceRevision}.` : ""),
  sources: [
    "https://developers.openai.com/api/docs/models/gpt-6-luna",
    "https://developers.openai.com/api/docs/pricing",
    "https://developers.openai.com/api/docs/guides/prompt-caching",
  ],
};
const boundSha = digest(boundDocument),
  priceSha = digest(priceDocument);
const evidence = {
  provider: "openai",
  evidenceRef: "openai-luna-usd-context-20261101",
  modelVersion: "gpt-6-luna",
  priceVersion: "openai-luna-usd-20261101-v1",
  checkedAt,
  expiresAt,
  purposes: ["intake_draft", "private_learning_grade"],
  bound: {
    kind: "hosted_complete_input",
    inputTokens: 1050000,
    completeAcceptedBillableInput: true,
    evidenceSha256: boundSha,
    imageCoverage: {
      model: "gpt-6-luna",
      detail: "auto",
      maxImages: 8,
      maxTotalImageBytes: 8388608,
      includesImageTokens: true,
    },
  },
  settlement: {
    currency: "USD",
    peakUncachedInputMicrosPerMillion: 1100000,
    peakOutputMicrosPerMillion: 1650000,
    outputIncludesReasoning: true,
    roundingQuantumMicros: 1,
    minimumChargeMicros: 0,
    fixedRequestChargeMicros: 0,
    noOtherChargesInSupportedScope: true,
    evidenceSha256: priceSha,
  },
  maxOutputTokens: 8192,
};
const evidenceDigest = digest(evidence);
const binding = { approvalId, sourceRevision, evidenceDigest };
const files = [
  [
    `release-reviews/model/${approvalId}.json`,
    {
      schemaVersion: "unnc-reviewed-model-evidence-v1",
      approvalId,
      sourceRevision,
      evidenceDigest,
      evidence,
      templates,
    },
  ],
  [
    `release-reviews/evidence/input_bound/${boundSha}.json`,
    { binding, evidence: boundDocument },
  ],
  [
    `release-reviews/evidence/settlement/${priceSha}.json`,
    { binding, evidence: priceDocument },
  ],
];
await mkdir(destination, { mode: 0o700 });
for (const [name, value] of files) {
  const target = join(destination, name);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(target, JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}
process.stdout.write(
  JSON.stringify(
    {
      sourceRevision,
      approvalId,
      checkedAt,
      expiresAt,
      files: files.map(([name]) => name),
    },
    null,
    2,
  ) + "\n",
);
