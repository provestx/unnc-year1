// Fixed diagnostic vocabulary only. Never log driver messages, paths, payloads,
// response bodies, Error stacks or JSON parser excerpts outside this allowlist.
import { ReleaseOperationError } from "./release-backup.mjs";
const phases = new Set([
  "authorize-dispatch",
  "verify-source",
  "verify-tested-build",
  "verify-backup",
  "prepare-selection-config",
  "publish-release",
  "write-summary",
  "read-current-release",
  "capture-emergency-point",
  "enable-maintenance",
  "prepare-owner",
  "prepare-smoke",
  "upload-retained-version",
  "verify-promoted-main",
  "select-version",
  "public-version-readback",
  "ordinary-account-smoke",
  "read-only-release-smoke",
  "verify-before-reopening",
  "reopen-maintenance",
  "verify-reopened-access",
  "confirm-maintenance",
  "smoke-account-cleanup",
  "read-recovery-point",
  "verify-recovery-version",
  "verify-recovery-lease",
  "prepare-recovery-config",
  "select-recovery-version",
  "recovery-traffic-readback",
  "recovery-public-readback",
  "restore-maintenance",
  "emergency-rollback",
]);
const groups = [
  [
    "USER_DISPATCH_REQUIRED",
    ["Production operations require a user-dispatched workflow on main"],
  ],
  [
    "SOURCE_IDENTITY_REQUIRED",
    [
      "Reviewed tested source identity is required",
      "Invalid release source",
      "Missing release SHA",
    ],
  ],
  [
    "BUILD_IDENTITY_MISMATCH",
    ["Tested build does not belong to the release commit"],
  ],
  [
    "BUILD_MANIFEST_MISMATCH",
    [
      "Downloaded build differs from the CI manifest",
      "Unexpected entry in tested build",
    ],
  ],
  [
    "BACKUP_INCOMPLETE",
    [
      "Complete current-release database backup is required",
      "Recovery backup is incomplete",
      "Time Travel recovery bookmark unavailable",
      "Database export is empty",
    ],
  ],
  [
    "PROMOTION_PROVENANCE_FAILED",
    [
      "Main must be the merge of the final integration pull request",
      "Final merged pull request provenance did not read back",
      "Final integration head changed after review",
      "Tested source tree is unavailable",
      "Merged main tree differs from the tested integration source",
      "Release branch changed during provenance verification",
      "Release commit is no longer current main",
      "Release commit is no longer current codex/1.1-integration",
      "Reviewed tested source changed before traffic selection",
      "Expected release SHA differs from workflow checkout",
      "Invalid merged main source",
      "Merged source is no longer current main",
      "Merged pull request association is incomplete",
      "Main must identify exactly one merged pull request",
      "Merged pull request identity did not read back",
      "Merged main tree differs from the merged PR head",
      "Main changed during merged source verification",
    ],
  ],
  [
    "SOURCE_CI_NOT_GREEN",
    [
      "Final integration has no completed green full CI run",
      "Both Node and browser regression must pass for this source SHA",
      "Final integration has no successful exact-scope validation run",
      "Required exact-scope validation jobs must pass for this source SHA",
      "Tested source build artifact is missing or expired",
      "Release validation run list is incomplete",
      "Release artifact list is incomplete",
    ],
  ],
  [
    "ACTIVE_VERSION_INVALID",
    [
      "A split deployment needs an explicit rollback decision",
      "Active version has no retained production assets",
    ],
  ],
  [
    "UPLOAD_CONFIGURATION_INVALID",
    [
      "Wrangler did not serialize a multipart upload",
      "Serialized upload lost private asset retention or Worker authentication routing",
      "Duplicate production binding name",
      "Required existing production bindings are missing",
      "Version upload returned no candidate ID",
      "Uploaded candidate configuration did not read back",
      "Production resource coordinate shape is unconfirmed",
      "Invalid Worker version ID",
    ],
  ],
  [
    "TRAFFIC_SELECTION_UNCONFIRMED",
    [
      "Candidate traffic selection was not confirmed",
      "Candidate traffic did not read back",
      "Emergency traffic selection did not read back",
    ],
  ],
  [
    "PUBLIC_VERSION_UNCONFIRMED",
    [
      "Public release version did not read back",
      "Live build commit does not match the tested release",
    ],
  ],
  [
    "RECOVERY_POINT_INVALID",
    [
      "No verified 1.0 recovery point exists",
      "The first recovery point must be the live 1.0 release",
      "Live 1.0 version and public commit disagree",
      "Emergency recovery point did not read back",
      "Saved 1.0 version provenance did not read back",
    ],
  ],
  [
    "MAINTENANCE_UNCONFIRMED",
    [
      "Maintenance setting did not read back",
      "Maintenance homepage did not read back",
      "Reopened homepage did not read back",
      "Reopening requires a qualified read-only release",
    ],
  ],
  [
    "SMOKE_IDENTITY_INVALID",
    [
      "Only the dedicated non-admin smoke account is allowed",
      "Invalid read-only smoke identity",
      "Anonymous account boundary did not reject access",
      "Smoke session is not the dedicated ordinary account",
      "Smoke account acquired management authority",
      "Smoke creation receipt does not match the stored account",
      "Smoke account has management or legacy authority",
      "Invalid trusted smoke creation receipt",
      "An existing release_smoke account was not created by this workflow; no account was changed",
    ],
  ],
  [
    "SMOKE_PREPARATION_UNCONFIRMED",
    [
      "Smoke creation receipt was not stored",
      "Smoke maintenance exception did not read back",
    ],
  ],
  [
    "SMOKE_CLEANUP_UNCONFIRMED",
    [
      "Smoke retirement did not read back",
      "Smoke maintenance exception still exists",
      "Smoke preparation failed; cleanup=unconfirmed",
    ],
  ],
  [
    "SMOKE_FLOW_UNCONFIRMED",
    [
      "Smoke login form unavailable",
      "Smoke saved practice did not read back",
      "Real AI smoke did not complete and persist",
      "Real AI smoke budget did not read back",
      "Real AI smoke did not consume exactly one question",
      "Smoke course creation did not read back",
      "Smoke source parsing did not produce this account's verified upload",
      "Existing smoke source has no verified questions",
      "Smoke source parsing did not complete",
      "Smoke source real recognition did not complete",
      "Smoke source confirmation did not save",
      "Confirmed smoke source has no verified initial questions",
    ],
  ],
  [
    "LEASE_INVALID",
    ["租约owner无效", "租约操作无效", "租约已失效，停止写入并重新拉取核对"],
  ],
  ["D1_QUERY_FAILED", ["Cloudflare D1查询失败"]],
];
const messages = new Map(
  groups.flatMap(([code, values]) =>
    values.map((message) => [message, { code, message }]),
  ),
);
const codes = new Map([
  ...[
    "D1_RESPONSE_INVALID",
    "OWNER_COUNTS_INVALID",
    "NATIVE_PROVEST_NOT_ACTIVE_UNIQUE",
    "OWNER_BINDING_CONFLICT",
    "NATIVE_PROVEST_IDENTITY_CONFLICT",
    "OWNER_BINDING_NOT_CONFIRMED",
    "RESET_TICKET_REVOCATION_NOT_CONFIRMED",
  ].map((code) => [
    code,
    {
      code,
      message:
        "Native owner binding was not confirmed; inspect this fixed owner diagnostic code",
    },
  ]),
  ...["ENOENT", "ENOTDIR"].map((code) => [
    code,
    {
      code: "EVIDENCE_FILE_MISSING",
      message: "A required release evidence file is missing or is not a file",
    },
  ]),
  ...["EACCES", "EPERM"].map((code) => [
    code,
    {
      code: "FILE_ACCESS_DENIED",
      message: "A required release file cannot be accessed",
    },
  ]),
]);
const tracked = new WeakMap();
export function safeReleaseDiagnostic(error, phase) {
  const known = tracked.get(error)?.primary;
  if (known) return known;
  const result = (code, message) =>
    Object.freeze({
      phase: phases.has(phase) ? phase : "unknown",
      code,
      message,
    });
  try {
    const exact = messages.get(error?.message) ?? codes.get(error?.code);
    if (exact) return result(exact.code, exact.message);
    if (error instanceof SyntaxError)
      return result("INVALID_JSON", "Release metadata is not valid JSON");
    if (error?.name === "TimeoutError")
      return result(
        "REQUEST_TIMEOUT",
        "A release request timed out; its outcome must be read back",
      );
    if (error?.name === "AbortError")
      return result(
        "REQUEST_ABORTED",
        "A release request was aborted; its outcome must be read back",
      );
    if (error?.message === "fetch failed")
      return result(
        "NETWORK_REQUEST_FAILED",
        "A release network request failed",
      );
    const http =
      error instanceof ReleaseOperationError &&
      /^Cloudflare (GET|POST) failed: HTTP ([1-5]\d\d); codes ((?:\d{1,12}|unknown)(?:,(?:\d{1,12}|unknown))*)$/.exec(
        error.message,
      );
    if (http)
      return result(
        "CLOUDFLARE_API_FAILED",
        `Cloudflare ${http[1]} failed: HTTP ${http[2]}; codes ${http[3]}`,
      );
    const wrangler =
      error instanceof ReleaseOperationError &&
      /^Wrangler (versions upload --dry-run|versions deploy [a-f0-9-]{36}@100%|d1 export DB) failed \((exit -?\d{1,5}|command error)\); private command output suppressed$/.exec(
        error.message,
      );
    if (wrangler)
      return result(
        "WRANGLER_COMMAND_FAILED",
        `Wrangler ${wrangler[1].startsWith("versions deploy") ? "versions deploy" : wrangler[1]} failed (${wrangler[2]}); private command output suppressed`,
      );
    const remote =
      /^(GitHub CI read failed: HTTP |Cloudflare D1失败（HTTP )([1-5]\d\d)(?:|），检查权限与共享范围)$/.exec(
        error?.message ?? "",
      );
    if (remote)
      return result(
        "REMOTE_QUERY_FAILED",
        `${remote[1].startsWith("GitHub") ? "GitHub CI" : "D1"} request failed: HTTP ${remote[2]}`,
      );
    const smoke =
      error instanceof ReleaseOperationError &&
      /^Smoke (\/(?:api\/public\/app-version|auth\/(?:me|logout)|api\/local\/v2\/(?:me|courses|materials\/(?:mine|initial-questions)|intake\/(?:status|draft|confirm)|learning\/(?:open|answer|session|grade)))) failed: HTTP ([1-5]\d\d)$/.exec(
        error.message,
      );
    if (smoke)
      return result(
        "SMOKE_HTTP_FAILED",
        `Smoke ${smoke[1]} failed: HTTP ${smoke[2]}`,
      );
    const smokePage =
      /^Smoke (login|homepage|source upload) failed: HTTP ([1-5]\d\d)$/.exec(
        error?.message ?? "",
      );
    if (smokePage)
      return result(
        "SMOKE_HTTP_FAILED",
        `Smoke ${smokePage[1]} failed: HTTP ${smokePage[2]}`,
      );
  } catch {
    /* A foreign error getter must not break the safe fallback. */
  }
  return result(
    "UNKNOWN_FAILURE",
    "Unrecognized release failure; private details are suppressed",
  );
}
const line = ({ phase, code, message }) =>
  `phase=${phase}; code=${code}; message=${message}`;
export function releaseFailure(cause, phase) {
  const prior = tracked.get(cause),
    primary = safeReleaseDiagnostic(cause, phase);
  const error = new Error(line(primary));
  tracked.set(error, { primary, secondary: [...(prior?.secondary ?? [])] });
  return error;
}
export function addFailureDiagnostic(error, cause, phase) {
  tracked.get(error)?.secondary.push(safeReleaseDiagnostic(cause, phase));
}
export function releaseFailureText(error, phase) {
  const record = tracked.get(error);
  const lines = [line(safeReleaseDiagnostic(error, phase))];
  if (record) {
    const values = {
      maintenance: ["enabled", "unconfirmed"],
      live: [
        "candidate-1.1-verified",
        "previous-1.1",
        "previous-1.0",
        "unexpected-version-no-override",
        "unconfirmed",
      ],
      rollback: ["disabled-for-this-release"],
      cleanup: ["retired-audit-links-preserved", "not-created", "unconfirmed"],
    };
    for (const [key, allowed] of Object.entries(values))
      if (allowed.includes(error.release?.[key]))
        lines.push(`${key}=${error.release[key]}`);
    lines.push(...record.secondary.map(line));
  }
  return lines.join("; ");
}

// Log only fixed phase names and whitelisted classifications; never error text,
// request bodies, registry output, environment values or credentials.
const provisionPhases = new Set([
  "dispatch",
  "source",
  "lease",
  "backup",
  "maintenance",
  "checkpoint-read",
  "checkpoint-validate",
  "legacy-contract",
  "image-verification",
  "container-inventory",
  "baseline-read",
  "baseline-recheck",
  "checkpoint-write",
  "image-stage",
  "migration-prepare",
  "migration-validate",
  "migration-deploy",
  "migration-readback",
  "container-create",
  "container-verify",
  "health",
  "lease-release",
]);
const provisionKnown = new Map([
  [
    "Temporary registry authentication unavailable",
    "REGISTRY_AUTH_UNAVAILABLE",
  ],
  ["Remote image digest unavailable", "REGISTRY_READ_UNAVAILABLE"],
  ["Remote image digest mismatch", "REGISTRY_DIGEST_MISMATCH"],
  ["Image digest invalid", "IMAGE_DIGEST_INVALID"],
  ["Image inventory invalid", "IMAGE_INVENTORY_INVALID"],
  ["Historical upload contract unverified", "LEGACY_CONTRACT_UNVERIFIED"],
  ["Historical upload source changed", "LEGACY_SOURCE_MISMATCH"],
  ["Historical upload source unavailable", "LEGACY_SOURCE_UNAVAILABLE"],
  ["Image build inputs differ", "IMAGE_SOURCE_CHANGED"],
  ["Image input history unavailable", "IMAGE_SOURCE_UNAVAILABLE"],
  ["Temporary registry authentication rejected", "REGISTRY_AUTH_REJECTED"],
  ["Temporary registry rate limited", "REGISTRY_RATE_LIMITED"],
  ["Image verification unconfirmed", "IMAGE_UNCONFIRMED"],
  ["Container inventory unconfirmed", "CONTAINER_INVENTORY_UNCONFIRMED"],
  ["Another production operation holds the study lease", "LEASE_UNAVAILABLE"],
  ["Backup authority unavailable", "BACKUP_AUTH_UNAVAILABLE"],
  ["Backup receipt unavailable", "BACKUP_RECEIPT_INVALID"],
  ["Uploaded backup artifact not confirmed", "BACKUP_ARTIFACT_UNCONFIRMED"],
  ["Unknown upload checkpoint unavailable", "CHECKPOINT_UNAVAILABLE"],
  ["Unknown upload checkpoint invalid", "CHECKPOINT_INVALID"],
  ["Unknown upload checkpoint does not match", "CHECKPOINT_MISMATCH"],
  ["Unknown upload compatibility not established", "COMPATIBILITY_UNCONFIRMED"],
  ["Migration baseline changed", "BASELINE_MISMATCH"],
  ["Recovered upload baseline changed", "BASELINE_MISMATCH"],
  ["Official migration readback unconfirmed", "MIGRATION_READBACK_UNCONFIRMED"],
  ["Unknown or incomplete prior upload blocks migration", "CHECKPOINT_BLOCKED"],
  ["Unsafe direct migration metadata", "MIGRATION_METADATA_INVALID"],
  [
    "Unfinished large release requires reconciliation before ordinary deployment",
    "CHECKPOINT_BLOCKED",
  ],
  ["Unknown upload baseline changed", "BASELINE_MISMATCH"],
  ["Recovery history requires reconciliation", "HISTORY_CONFLICT"],
  ["Site maintenance unconfirmed", "MAINTENANCE_UNCONFIRMED"],
  [
    "Container inventory response unavailable",
    "CONTAINER_INVENTORY_UNAVAILABLE",
  ],
  [
    "Container application inventory ambiguous or occupied",
    "CONTAINER_INVENTORY_CONFLICT",
  ],
  ["Container inventory pagination ambiguous", "CONTAINER_INVENTORY_INVALID"],
  ["Remote main changed or cannot be verified", "SOURCE_UNCONFIRMED"],
  ["Exact first-run source required", "SOURCE_INVALID"],
  [
    "Official migration backup authority unavailable",
    "BACKUP_AUTH_UNAVAILABLE",
  ],
  [
    "Large provisioning checkpoint unavailable or changed",
    "CHECKPOINT_CHANGED",
  ],
]);
const providerKinds = new Set([
  "LOCATION_NOT_ALLOWED",
  "LOCATION_SURPASSED_BASE_LIMITS",
  "SURPASSED_BASE_LIMITS",
  "VALIDATE_INPUT",
  "SURPASSED_TOTAL_LIMITS",
  "IMAGE_REGISTRY_NOT_CONFIGURED",
]);
export class SafeReleaseDiagnostic extends Error {
  constructor(phase, code, providerCodes = [], providerKind) {
    super("Release step failed");
    this.phase = phase;
    this.code = code;
    this.providerCodes = Array.isArray(providerCodes)
      ? providerCodes
          .filter(
            (value) =>
              Number.isSafeInteger(value) && value >= 1000 && value <= 999999,
          )
          .slice(0, 8)
      : [];
    this.providerKind = providerKinds.has(providerKind)
      ? providerKind
      : undefined;
  }
}
export async function releasePhase(phase, work, { log = console.log } = {}) {
  if (!provisionPhases.has(phase) || typeof work !== "function")
    throw new Error("Invalid release diagnostic phase");
  log(JSON.stringify({ event: "release-step", phase, outcome: "started" }));
  try {
    const result = await work();
    log(JSON.stringify({ event: "release-step", phase, outcome: "complete" }));
    return result;
  } catch (error) {
    const nested = error instanceof SafeReleaseDiagnostic ? error : null;
    let code = "UNCONFIRMED";
    try {
      code =
        nested?.code ??
        provisionKnown.get(error instanceof Error ? error.message : "") ??
        (error?.code === "ENOENT" && phase === "backup"
          ? "BACKUP_FILES_MISSING"
          : undefined) ??
        (Number.isInteger(error?.httpStatus) &&
        [400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504].includes(
          error.httpStatus,
        )
          ? `PROVIDER_HTTP_${error.httpStatus}`
          : "UNCONFIRMED");
    } catch {
      /* Foreign error accessors never escape the safe fallback. */
    }
    let providerCodes = [],
      providerKind;
    try {
      if (
        error instanceof ReleaseOperationError &&
        Array.isArray(error.serviceCodes)
      )
        providerCodes = error.serviceCodes
          .filter(
            (value) =>
              Number.isSafeInteger(value) && value >= 1000 && value <= 999999,
          )
          .slice(0, 8);
      if (
        error instanceof ReleaseOperationError &&
        providerKinds.has(error.serviceKind)
      )
        providerKind = error.serviceKind;
    } catch {
      /* Foreign values cannot escape the diagnostic allowlist. */
    }
    const diagnostic =
      nested ??
      new SafeReleaseDiagnostic(phase, code, providerCodes, providerKind);
    log(
      JSON.stringify({
        event: "release-step",
        phase: diagnostic.phase,
        outcome: "failed",
        code: diagnostic.code,
        ...(diagnostic.providerCodes.length
          ? { providerCodes: diagnostic.providerCodes }
          : {}),
        ...(diagnostic.providerKind
          ? { providerKind: diagnostic.providerKind }
          : {}),
      }),
    );
    throw diagnostic;
  }
}
