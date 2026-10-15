// Limited server-loader functional checks. All reviewer facts are synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { modelReviewFixture } from "./fixtures/stage8-model-review-fixture.mjs";
const apiFor = (t) =>
  stage2Api(t, {
    additionalExports: 'export * from "./cloud/model-request-proof.ts";',
  });
const disabled = (error) => error.code === "MODEL_DISABLED";
const actor = {
  kind: "account",
  accountId: "11111111-1111-4111-8111-111111111111",
  dataOwner: "11111111-1111-4111-8111-111111111111",
  username: "Synthetic_User",
  role: "user",
  capabilities: ["own:uploads:write"],
  grantRevision: "synthetic-native-grant",
};
const input = (f) => ({
  actor,
  purpose: "intake_draft",
  operationId: crypto.randomUUID(),
  attemptId: crypto.randomUUID(),
  resource: { kind: "intake", id: crypto.randomUUID() },
  templateId: f.templates[0].id,
  maxOutputTokens: 128,
  source: {
    kind: "text",
    text: 'SYNTHETIC Unicode 合 \\ newline\n and "quotes" only',
    originalSha256: "d".repeat(64),
  },
});
test("no default root, a self-reported root or a JSON clone can grant model authority", async (t) => {
  const api = await apiFor(t);
  const f = await modelReviewFixture(api);
  assert.throws(() => api.createReviewedModelProofAuthority(), disabled);
  assert.throws(
    () => api.createReviewedModelProofAuthority({ reviewedEvidenceRoot: true }),
    disabled,
  );
  await assert.rejects(
    api.loadReviewedModelEvidenceRoot({ ...f.options(), root: {} }),
    disabled,
  );
  const root = await api.loadReviewedModelEvidenceRoot(f.options());
  assert.throws(
    () => api.createReviewedModelProofAuthority(structuredClone(root)),
    disabled,
  );
});
test("independent complete-input and settlement records bind actual templates, source and the full serialized request without sending", async (t) => {
  const api = await apiFor(t);
  const f = await modelReviewFixture(api);
  const root = await api.loadReviewedModelEvidenceRoot(f.options());
  const authority = api.createReviewedModelProofAuthority(root);
  const binding = await api.modelProofAuthorityBinding(authority);
  assert.equal(binding.realm, "reviewed");
  assert.equal(binding.reviewBinding.sourceRevision, "b".repeat(40));
  const raw = input(f);
  const prepared = await api.prepareModelRequest(authority, raw, f.now());
  const state = api.requirePreparedModelRequest(prepared);
  assert.equal(
    prepared.inputBytes,
    new TextEncoder().encode(state.body).length,
  );
  assert.equal(JSON.parse(state.body).messages[0].content, f.templates[0].text);
  assert.equal(
    JSON.parse(JSON.parse(state.body).messages[1].content).source,
    raw.source.text,
  );
  const quote = api.quoteModelRequest(prepared, f.now());
  assert.equal(quote.realm, "reviewed");
  assert.equal(quote.inputUpperTokens, 10000);
  assert.equal(quote.costMicros, 25000); // Synthetic minimum and rounding only.
  await api.revalidatePreparedModelAuthority(prepared);
  f.missing("settlement");
  await assert.rejects(
    api.revalidatePreparedModelAuthority(prepared),
    disabled,
  );
});
test("wrong source, altered facts or template, missing records and expired approval reject", async (t) => {
  const api = await apiFor(t);
  const f = await modelReviewFixture(api);
  for (const delta of [
    { sourceRevision: "e".repeat(40) },
    { templates: [{ ...f.templates[0], text: "altered" }, f.templates[1]] },
  ])
    await assert.rejects(
      api.loadReviewedModelEvidenceRoot({ ...f.options(), ...delta }),
      disabled,
    );
  const original = f.approval();
  f.replace({
    ...original,
    evidence: {
      ...original.evidence,
      settlement: { ...original.evidence.settlement, minimumChargeMicros: 0 },
    },
  });
  await assert.rejects(
    api.loadReviewedModelEvidenceRoot(f.options()),
    disabled,
  );
  f.replace(original);
  f.missing("input_bound");
  await assert.rejects(
    api.loadReviewedModelEvidenceRoot(f.options()),
    disabled,
  );
  f.missing(null);
  f.setTime(999);
  await assert.rejects(
    api.loadReviewedModelEvidenceRoot(f.options()),
    disabled,
  );
});
test("complete encoder port is separately bound, receives the entire actual wire body and is mandatory for its reviewed kind", async (t) => {
  const api = await apiFor(t);
  const f = await modelReviewFixture(api);
  const approval = f.approval();
  approval.evidence.bound = {
    kind: "complete_encoder",
    completeAcceptedBillableInput: true,
    evidenceSha256: "f".repeat(64),
  };
  approval.evidenceDigest = await api.requestHash(approval.evidence);
  f.replace(approval);
  await assert.rejects(
    api.loadReviewedModelEvidenceRoot(f.options()),
    disabled,
  );
  let received;
  const encoder = {
    evidenceSha256: "f".repeat(64),
    countUpperTokens(bytes, purpose) {
      received = { bytes: new Uint8Array(bytes), purpose };
      return bytes.byteLength * 2;
    },
  };
  await assert.rejects(
    api.loadReviewedModelEvidenceRoot({
      ...f.options(),
      encoder: { ...encoder, evidenceSha256: "e".repeat(64) },
    }),
    disabled,
  );
  const root = await api.loadReviewedModelEvidenceRoot({
    ...f.options(),
    encoder,
  });
  const authority = api.createReviewedModelProofAuthority(root);
  const prepared = await api.prepareModelRequest(authority, input(f), f.now());
  const quote = api.quoteModelRequest(prepared, f.now());
  assert.equal(received.purpose, "intake_draft");
  assert.equal(
    new TextDecoder().decode(received.bytes),
    api.requirePreparedModelRequest(prepared).body,
  );
  assert.equal(quote.inputUpperTokens, prepared.inputBytes * 2);
  const changed = f.approval();
  changed.evidenceDigest = "0".repeat(64);
  f.replace(changed);
  await assert.rejects(
    api.revalidatePreparedModelAuthority(prepared),
    disabled,
  );
});
