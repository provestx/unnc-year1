import {
  CONTRACT_VERSION,
  type DraftProviderPort,
  type IdentityPort,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";

// Synthetic contract adapters only. Never import from application/cloud entrypoints.
export const syntheticAccountId = "11111111-1111-4111-8111-111111111111";
export const syntheticCourseId = "22222222-2222-4222-8222-222222222222";
export const syntheticPrincipal: TrustedPrincipal = {
  kind: "account",
  accountId: syntheticAccountId,
  dataOwner: syntheticAccountId,
  username: "Alice_1",
  role: "user",
  capabilities: ["own:tasks:write", "own:uploads:write", "own:intake:confirm"],
  grantRevision: "synthetic-grant-1",
};
export const syntheticIdentityPort: IdentityPort = {
  async resolve() {
    return syntheticPrincipal;
  },
  async authorize(principal, route) {
    if (
      principal.kind !== "account" ||
      (route.capability !== "authenticated" &&
        !principal.capabilities.includes(route.capability))
    ) {
      throw new Error("FORBIDDEN");
    }
  },
  async taskScope(principal) {
    if (principal.kind !== "account") throw new Error("FORBIDDEN");
    return { ownerId: principal.accountId, source: "provided" };
  },
};
export const syntheticDraft = {
  schemaVersion: CONTRACT_VERSION,
  classification: {
    courseId: syntheticCourseId,
    academicYear: "2026-2027",
    term: "semester_1",
    officialWeek: 3,
    materialType: "lecture",
    title: "Synthetic source only",
    confidence: "medium",
    evidence: [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }],
  },
  tasks: [
    {
      draftTaskId: "33333333-3333-4333-8333-333333333333",
      title: "Review synthetic source",
      kind: "preparation",
      deadline: { value: null, basis: "needs_confirmation" },
      body: "SYNTHETIC_TASK_ONLY",
      evidence: [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }],
    },
  ],
  warnings: [],
};
export const syntheticDraftProvider: DraftProviderPort = {
  provider: "deepseek",
  mode: "synthetic",
  async classify() {
    return structuredClone(syntheticDraft);
  },
};
export const disabledDraftProvider: DraftProviderPort = {
  provider: "deepseek",
  mode: "disabled",
  async classify() {
    throw new Error("MODEL_DISABLED");
  },
};
