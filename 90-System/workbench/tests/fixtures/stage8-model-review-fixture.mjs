// Explicit synthetic reviewer records; no actual account pricing or transport.
export async function modelReviewFixture(api, sourceRevision = "b".repeat(40)) {
  let time = 100;
  const templates = [
    ...["intake_draft", "private_learning_grade"].map((purpose) => ({
      id: "synthetic-reviewed-" + purpose,
      purpose,
      text: "SYNTHETIC complete domain and strict JSON: " + purpose,
    })),
    {
      id: "intake-visual-v1",
      purpose: "intake_draft",
      text: "SYNTHETIC visual root: visualPages must be a JSON array and the earlier object is draft.",
    },
    {
      id: "intake-no-exercises-visual-v1",
      purpose: "intake_draft",
      text: "SYNTHETIC no-exercises visual root: visualPages must be a JSON array and the earlier object is draft.",
    },
  ];
  const evidence = {
    evidenceRef: "synthetic-reviewed-model-facts",
    modelVersion: "SYNTHETIC_ONLY",
    priceVersion: "SYNTHETIC_ONLY",
    checkedAt: new Date(0).toISOString(),
    expiresAt: new Date(999).toISOString(),
    purposes: ["intake_draft", "private_learning_grade"],
    bound: {
      kind: "hosted_complete_input",
      inputTokens: 10000,
      completeAcceptedBillableInput: true,
      evidenceSha256: "a".repeat(64),
    },
    settlement: {
      currency: "CNY",
      peakUncachedInputMicrosPerMillion: 2000000,
      peakOutputMicrosPerMillion: 8000000,
      outputIncludesReasoning: true,
      roundingQuantumMicros: 100,
      minimumChargeMicros: 25000,
      fixedRequestChargeMicros: 37,
      noOtherChargesInSupportedScope: true,
      evidenceSha256: "c".repeat(64),
    },
    maxOutputTokens: 128,
  };
  let approval = {
    schemaVersion: "unnc-reviewed-model-evidence-v1",
    approvalId: "synthetic-model-review",
    sourceRevision,
    evidenceDigest: await api.requestHash(evidence),
    evidence,
    templates: await Promise.all(
      templates.map(async ({ id, purpose, text }) => ({
        id,
        purpose,
        sha256: await api.bytesHash(new TextEncoder().encode(text)),
      })),
    ),
  };
  let missing = null;
  const root = {
    async read(id) {
      return id === approval?.approvalId ? structuredClone(approval) : null;
    },
    async readEvidence(kind, digest) {
      return kind === missing
        ? null
        : {
            kind,
            digest,
            approvalId: approval.approvalId,
            sourceRevision: approval.sourceRevision,
            evidenceDigest: approval.evidenceDigest,
          };
    },
  };
  return {
    templates,
    root,
    evidence,
    approval: () => structuredClone(approval),
    replace: (value) => {
      approval = structuredClone(value);
    },
    missing: (kind) => {
      missing = kind;
    },
    now: () => time,
    setTime: (value) => {
      time = value;
    },
    options: () => ({
      approvalId: "synthetic-model-review",
      sourceRevision,
      root,
      templates,
      now: () => time,
    }),
  };
}
