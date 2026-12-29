import { legacySender, primarySender } from "../lib/study-sites.mjs";
// Configuration checks disclose names, types and booleans only, never values.
const publicEmailRelease =
  process.env.RELEASE_VALIDATION_SCOPE === "grade-fix-once";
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
].includes(process.env.RELEASE_VALIDATION_SCOPE);
const openAIRelease =
  process.env.RELEASE_VALIDATION_SCOPE === "openai-email-once" ||
  invitationRelease;
const sourceRevision = process.env.RELEASE_SOURCE_SHA;
if (openAIRelease && !/^[a-f0-9]{40}$/.test(sourceRevision ?? ""))
  throw new Error("OpenAI release requires a confirmed source revision");
export const releaseVariables = Object.freeze({
  ACCOUNTS_ENABLED: "true",
  STAGE2_ACCESS_ENABLED: "true",
  STAGE2_MAINTENANCE_ENABLED: "false",
  ...(openAIRelease
    ? {
        MODEL_PROVIDER: "openai",
        OPENAI_MODEL_REVIEW_ID: invitationRelease
          ? `openai-luna-usd-20261101-${sourceRevision}`
          : "openai-luna-usd-20261101",
        OPENAI_REVIEW_SOURCE_REVISION: sourceRevision,
        ...([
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
        ].includes(process.env.RELEASE_VALIDATION_SCOPE)
          ? {}
          : {
              EMAIL_VERIFICATION_ENABLED: publicEmailRelease ? "true" : "false",
            }),
      }
    : {}),
});
const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
export const bindingStructure = (version) =>
  version.resources.bindings
    .map(({ name, type }) => ({ name, type }))
    .sort((a, b) => a.name.localeCompare(b.name));
const selectedVariables = (forceDeepSeek) =>
  forceDeepSeek
    ? { ...releaseVariables, MODEL_PROVIDER: "deepseek" }
    : releaseVariables;
export const requiredFlags = (
  version,
  { preserveMaintenance = false, forceDeepSeek = false } = {},
) =>
  Object.fromEntries(
    Object.entries(selectedVariables(forceDeepSeek))
      .filter(
        ([name]) =>
          !preserveMaintenance || name !== "STAGE2_MAINTENANCE_ENABLED",
      )
      .map(([name, expected]) => {
        const row = version.resources.bindings.find(
          (item) => item.name === name,
        );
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
// Email is migrated separately, after outbound verification. Never infer a
// sender switch from the site domain, and never widen the sender allowlist.
// A partially configured pair must never mix the two domains.
function configuredSender(bindings) {
  const from = bindings.find((row) => row.name === "EMAIL_FROM");
  const mail = bindings.find((row) => row.name === "EMAIL");
  const sender = from?.text ?? mail?.allowed_sender_addresses?.[0];
  return sender === primarySender ? primarySender : legacySender;
}
export function bindingDeclarations(
  structure,
  {
    addEmailBinding = false,
    emailRecipient,
    preserveMaintenance = false,
    forceDeepSeek = false,
  } = {},
) {
  const variables = selectedVariables(forceDeepSeek);
  const overrides = preserveMaintenance
    ? Object.fromEntries(
        Object.entries(variables).filter(
          ([name]) => name !== "STAGE2_MAINTENANCE_ENABLED",
        ),
      )
    : variables;
  if (preserveMaintenance) {
    const row = structure.find(
      ({ name }) => name === "STAGE2_MAINTENANCE_ENABLED",
    );
    if (
      row &&
      (row.type !== "plain_text" || !["true", "false"].includes(row.text))
    )
      throw new Error("Maintenance binding unavailable");
  }
  const declarations = [
    ...structure
      .filter(
        ({ name }) =>
          !Object.hasOwn(overrides, name) &&
          !(publicEmailRelease && name === "EMAIL"),
      )
      .map(({ name }) => ({ name, type: "inherit" })),
    ...Object.entries(overrides).map(([name, text]) => ({
      name,
      type: "plain_text",
      text,
    })),
  ];
  if (addEmailBinding) {
    if (
      !publicEmailRelease &&
      (typeof emailRecipient !== "string" ||
        emailRecipient.length > 254 ||
        !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(
          emailRecipient,
        ))
    )
      throw new Error("A specific email test recipient is required");
    const emailSender = configuredSender(structure);
    const email = structure.find((row) => row.name === "EMAIL");
    const from = structure.find((row) => row.name === "EMAIL_FROM");
    const enabled = structure.find(
      (row) => row.name === "EMAIL_VERIFICATION_ENABLED",
    );
    if (
      !publicEmailRelease &&
      !email &&
      enabled &&
      (enabled.type !== "plain_text" || enabled.text !== "false")
    )
      throw new Error("Disable email verification before adding its binding");
    if (
      email &&
      (email.type !== "send_email" ||
        canonical(email.allowed_sender_addresses) !==
          canonical([emailSender]) ||
        (!publicEmailRelease &&
          canonical(email.allowed_destination_addresses) !==
            canonical([emailRecipient])) ||
        (!publicEmailRelease && email.destination_address))
    )
      throw new Error("Existing EMAIL binding conflicts");
    if (from && (from.type !== "plain_text" || from.text !== emailSender))
      throw new Error("Existing EMAIL_FROM conflicts");
    if (!email || publicEmailRelease)
      declarations.push({
        name: "EMAIL",
        type: "send_email",
        allowed_sender_addresses: [emailSender],
        ...(!publicEmailRelease && {
          allowed_destination_addresses: [emailRecipient],
        }),
      });
    if (!from)
      declarations.push({
        name: "EMAIL_FROM",
        type: "plain_text",
        text: emailSender,
      });
  }
  return declarations;
}
function resourceValues(version) {
  const fields = {
    d1: ["database_id", "id"],
    r2_bucket: ["bucket_name"],
    durable_object_namespace: ["namespace_id", "class_name"],
  };
  return version.resources.bindings
    .filter(({ type }) => fields[type])
    .map((binding) => {
      const keys = fields[binding.type];
      if (keys.some((key) => typeof binding[key] !== "string" || !binding[key]))
        throw new Error("Production resource coordinate shape is unconfirmed");
      return {
        name: binding.name,
        type: binding.type,
        values: keys.map((key) => binding[key]),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
export function candidateConfiguration(
  before,
  candidate,
  {
    addEmailBinding = false,
    emailRecipient,
    preserveMaintenance = false,
    forceDeepSeek = false,
  } = {},
) {
  const variables = selectedVariables(forceDeepSeek);
  const inherited = (version) =>
    bindingStructure(version).filter(
      ({ name }) => !Object.hasOwn(variables, name),
    );
  const assets = (version) => version.resources.script_runtime.assets;
  const retained = (version) =>
    Object.fromEntries(
      Object.entries(assets(version)).filter(
        ([key]) => !["raw_run_worker_first", "run_worker_first"].includes(key),
      ),
    );
  const unique = (version) =>
    new Set(version.resources.bindings.map(({ name }) => name)).size ===
    version.resources.bindings.length;
  const flags = requiredFlags(candidate, {
    preserveMaintenance,
    forceDeepSeek,
  });
  const maintenance = (version) =>
    version.resources.bindings.find(
      (row) => row.name === "STAGE2_MAINTENANCE_ENABLED",
    );
  const oldMaintenance = maintenance(before),
    newMaintenance = maintenance(candidate);
  const maintenanceBindingPreserved =
    !preserveMaintenance ||
    (!oldMaintenance && !newMaintenance) ||
    (oldMaintenance?.type === "plain_text" &&
      ["true", "false"].includes(oldMaintenance.text) &&
      newMaintenance?.type === "plain_text" &&
      newMaintenance.text === oldMaintenance.text);
  if (addEmailBinding)
    bindingDeclarations(before.resources.bindings, {
      addEmailBinding,
      emailRecipient,
    });
  const addedEmailNames = new Set(
    addEmailBinding
      ? ["EMAIL", "EMAIL_FROM"].filter(
          (name) => !before.resources.bindings.some((row) => row.name === name),
        )
      : [],
  );
  const email = candidate.resources.bindings.find(
    (row) => row.name === "EMAIL",
  );
  const from = candidate.resources.bindings.find(
    (row) => row.name === "EMAIL_FROM",
  );
  const emailSender = configuredSender(before.resources.bindings);
  const emailCorrect =
    !addEmailBinding ||
    (email?.type === "send_email" &&
      canonical(email.allowed_sender_addresses) === canonical([emailSender]) &&
      (publicEmailRelease
        ? !email.allowed_destination_addresses ||
          email.allowed_destination_addresses.length === 0
        : canonical(email.allowed_destination_addresses) ===
          canonical([emailRecipient])) &&
      !email.destination_address &&
      from?.type === "plain_text" &&
      from.text === emailSender);
  const emailFields = (version) => {
    const entries = version.resources.bindings;
    const row = (name) => entries.find((item) => item.name === name);
    const mail = row("EMAIL"),
      fromValue = row("EMAIL_FROM"),
      enabled = row("EMAIL_VERIFICATION_ENABLED");
    return {
      ...(!publicEmailRelease &&
        !addedEmailNames.has("EMAIL") && {
          email: mail && {
            type: mail.type,
            allowed_sender_addresses: mail.allowed_sender_addresses,
            allowed_destination_addresses: mail.allowed_destination_addresses,
            destination_address: mail.destination_address,
          },
        }),
      ...(!addedEmailNames.has("EMAIL_FROM") && {
        from: fromValue && { type: fromValue.type, text: fromValue.text },
      }),
      ...(!Object.hasOwn(variables, "EMAIL_VERIFICATION_ENABLED") && {
        enabled: enabled && { type: enabled.type, text: enabled.text },
      }),
    };
  };
  const observableEmailFlags = (version) =>
    version.resources.bindings
      .filter((row) =>
        ["EMAIL_FROM", "EMAIL_VERIFICATION_ENABLED"].includes(row.name),
      )
      .every(
        (row) => row.type === "plain_text" && typeof row.text === "string",
      );
  const inheritedEmailUnchanged =
    observableEmailFlags(before) &&
    observableEmailFlags(candidate) &&
    canonical(emailFields(before)) === canonical(emailFields(candidate));
  const inheritedPlainText = (version) =>
    version.resources.bindings
      .filter(
        ({ name, type }) =>
          type === "plain_text" &&
          !Object.hasOwn(variables, name) &&
          !addedEmailNames.has(name),
      )
      .map(({ name, text }) => ({ name, text }))
      .sort((a, b) => a.name.localeCompare(b.name));
  const oldPlainText = inheritedPlainText(before),
    newPlainText = inheritedPlainText(candidate);
  const inheritedPlainTextPreserved =
    [...oldPlainText, ...newPlainText].every(
      (row) => typeof row.text === "string",
    ) && canonical(oldPlainText) === canonical(newPlainText);
  const result = {
    maintenanceBindingPreserved,
    inheritedPlainTextPreserved,
    bindingNamesAndTypesPreserved:
      unique(before) &&
      unique(candidate) &&
      canonical(inherited(before)) ===
        canonical(
          inherited(candidate).filter((row) => !addedEmailNames.has(row.name)),
        ) &&
      emailCorrect &&
      inheritedEmailUnchanged,
    intentionalAdded: bindingStructure(candidate).filter(
      ({ name }) =>
        Object.hasOwn(variables, name) &&
        !before.resources.bindings.some((row) => row.name === name),
    ),
    intentionalOverridden: bindingStructure(candidate).filter(
      ({ name }) =>
        Object.hasOwn(variables, name) &&
        before.resources.bindings.some((row) => row.name === name),
    ),
    retainedAssetSettingsPreserved:
      canonical(retained(before)) === canonical(retained(candidate)),
    workerFirst:
      assets(candidate).raw_run_worker_first === true ||
      assets(candidate).run_worker_first === true,
    requiredFlagsSatisfied: Object.values(flags).every(
      (item) => item.present && item.plainText && item.satisfiesDesired,
    ),
    bindingResourceValuesPreserved:
      canonical(resourceValues(before)) ===
      canonical(resourceValues(candidate)),
  };
  return {
    ...result,
    valid: [
      result.bindingNamesAndTypesPreserved,
      result.inheritedPlainTextPreserved,
      result.maintenanceBindingPreserved,
      result.retainedAssetSettingsPreserved,
      result.workerFirst,
      result.requiredFlagsSatisfied,
      result.bindingResourceValuesPreserved,
    ].every(Boolean),
  };
}
