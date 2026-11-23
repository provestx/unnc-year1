// Controlled provider only. Full SQLite/D1 service tests live in
// private-question-regeneration and configured-question-regeneration.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const api = await stage2Api(
  { after },
  {
    additionalExports:
      'export * from "./cloud/intake/deepseek.ts"; export {managedProductionModelTemplates} from "./cloud/production-model-ports.ts"; export {validateRecallQuestionsDraft} from "./lib/intake/validation.ts"; export {createConfiguredModelEvidenceRoot,createReviewedModelProofAuthority,modelProofProvider,reviewedLunaPricing} from "./cloud/model-request-proof.ts";',
  },
);
function input() {
  return {
    intakeId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    generationIntent: "recall_questions",
    generateExercises: true,
    courses: [],
    extractedPages: [
      {
        page: 1,
        unit: "page",
        text: "Chlorophyll inside chloroplasts absorbs light during photosynthesis.",
      },
    ],
  };
}
const output = () => ({
  schemaVersion: "unnc-stage2-v1",
  recallQuestions: [
    {
      prompt: "Which pigment and organelle absorb light during photosynthesis?",
      sources: [
        {
          page: 1,
          unit: "page",
          excerpt: "Chlorophyll inside chloroplasts absorbs light",
        },
      ],
    },
  ],
});
const unsafe = (error) => error.code === "UNSAFE_OUTPUT";

test("recall-only uses its trusted prompt and strict minimal output with bounded tokens", async () => {
  const entries = [];
  let calls = 0;
  const provider = api.createDeepSeekDraftProvider({
    mode: "synthetic",
    syntheticHttp: {
      maxOutputTokens: 8192,
      approvalGuard: async () => ({
        approved: true,
        currency: "XTS",
        approvalId: "synthetic-recall-only",
        reservedCostMicros: 1_000_000,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      ledger: {
        begin: async () => {},
        finish: async (entry) => {
          entries.push(entry);
        },
      },
      respond: async (body) => {
        calls++;
        const wire = JSON.parse(body);
        assert.equal(wire.max_tokens, 4096);
        assert.deepEqual(wire.thinking, { type: "enabled" });
        assert.equal(wire.reasoning_effort, "low");
        assert.match(
          wire.messages[0].content,
          /Generate active recall questions/,
        );
        assert.doesNotMatch(
          wire.messages[0].content,
          /Classify course material|Each task:/,
        );
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(output()) },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        });
      },
    },
  });
  assert.deepEqual(await provider.classify(input()), output());
  assert.equal(calls, 1);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].outcome, "succeeded");
});

test("long literal recall evidence is preserved in compatible source segments", async () => {
  const source = "a".repeat(1999) + "😀" + "b".repeat(2100);
  const context = input();
  context.extractedPages[0].text = source;
  const draft = output();
  draft.recallQuestions[0].sources[0].excerpt = source;
  const checked = await api.validateRecallQuestionsDraft(draft, context);
  const pieces = checked.recallQuestions[0].sources;
  assert.equal(pieces.map((part) => part.excerpt).join(""), source);
  assert.equal(pieces.length, 3);
  assert.ok(pieces.every((part) => part.excerpt.length <= 2000));
  assert.ok(pieces.every((part) => !/[\uD800-\uDBFF]$/.test(part.excerpt)));
  const fabricated = structuredClone(draft);
  fabricated.recallQuestions[0].sources[0].excerpt = source.slice(0, -1) + "c";
  await assert.rejects(
    api.validateRecallQuestionsDraft(fabricated, context),
    unsafe,
  );
  const redundant = structuredClone(draft);
  redundant.recallQuestions[0].sources.push(
    { page: 1, unit: "page", excerpt: source.slice(10, 110) },
    { page: 1, unit: "page", excerpt: source.slice(210, 310) },
    { page: 1, unit: "page", excerpt: source.slice(410, 510) },
  );
  const compacted = await api.validateRecallQuestionsDraft(redundant, context);
  assert.equal(compacted.recallQuestions[0].sources.length, 3);
  assert.equal(
    compacted.recallQuestions[0].sources.map((part) => part.excerpt).join(""),
    source,
  );
  const fabricatedRedundant = structuredClone(redundant);
  fabricatedRedundant.recallQuestions[0].sources[1].excerpt = "invented";
  await assert.rejects(
    api.validateRecallQuestionsDraft(fabricatedRedundant, context),
    unsafe,
  );
  context.extractedPages.push({
    page: 2,
    unit: "page",
    text: "Different source one. Different source two.",
  });
  const tooManySources = structuredClone(draft);
  tooManySources.recallQuestions[0].sources.push(
    { page: 2, unit: "page", excerpt: "Different source one." },
    { page: 2, unit: "page", excerpt: "Different source two." },
  );
  await assert.rejects(
    api.validateRecallQuestionsDraft(tooManySources, context),
    unsafe,
  );
  const adjacent = structuredClone(tooManySources);
  adjacent.recallQuestions[0].sources[2].excerpt = " Different source two.";
  const joined = await api.validateRecallQuestionsDraft(adjacent, context);
  assert.equal(joined.recallQuestions[0].sources.length, 4);
  assert.equal(
    joined.recallQuestions[0].sources[3].excerpt,
    "Different source one. Different source two.",
  );
  const overlapping = structuredClone(tooManySources);
  overlapping.recallQuestions[0].sources[2].excerpt =
    "one. Different source two.";
  const overlapResult = await api.validateRecallQuestionsDraft(
    overlapping,
    context,
  );
  assert.equal(overlapResult.recallQuestions[0].sources.length, 4);
  assert.equal(
    overlapResult.recallQuestions[0].sources[3].excerpt,
    "Different source one. Different source two.",
  );
  const inventedOverlap = structuredClone(overlapping);
  inventedOverlap.recallQuestions[0].sources[2].excerpt = "one. invented";
  await assert.rejects(
    api.validateRecallQuestionsDraft(inventedOverlap, context),
    unsafe,
  );
  context.extractedPages[1].text = source;
  const differentPage = structuredClone(draft);
  differentPage.recallQuestions[0].sources.push({
    page: 2,
    unit: "page",
    excerpt: source,
  });
  await assert.rejects(
    api.validateRecallQuestionsDraft(differentPage, context),
    unsafe,
  );
  const longest = "c".repeat(8000);
  context.extractedPages[0].text = longest;
  draft.recallQuestions[0].sources[0].excerpt = longest;
  const four = await api.validateRecallQuestionsDraft(draft, context);
  assert.equal(four.recallQuestions[0].sources.length, 4);
  assert.equal(
    four.recallQuestions[0].sources.map((part) => part.excerpt).join(""),
    longest,
  );
  context.extractedPages[0].text += "c";
  draft.recallQuestions[0].sources[0].excerpt += "c";
  await assert.rejects(
    api.validateRecallQuestionsDraft(draft, context),
    unsafe,
  );
  const boundary = "a".repeat(1999) + "😀" + "b".repeat(5999);
  assert.equal(boundary.length, 8000);
  context.extractedPages[0].text = boundary;
  draft.recallQuestions[0].sources[0].excerpt = boundary;
  await assert.rejects(
    api.validateRecallQuestionsDraft(draft, context),
    unsafe,
  );
});

for (const [name, mutate] of [
  [
    "unrequested classification",
    (draft) => {
      draft.classification = {};
    },
  ],
  [
    "unrequested tasks",
    (draft) => {
      draft.tasks = [];
    },
  ],
  [
    "unrequested warnings",
    (draft) => {
      draft.warnings = [];
    },
  ],
  [
    "invented excerpt",
    (draft) => {
      draft.recallQuestions[0].sources[0].excerpt = "Fabricated";
    },
  ],
  [
    "wrong source unit",
    (draft) => {
      draft.recallQuestions[0].sources[0].unit = "image";
    },
  ],
  [
    "empty questions",
    (draft) => {
      draft.recallQuestions = [];
    },
  ],
  [
    "active output",
    (draft) => {
      draft.recallQuestions[0].prompt = "<script>send()</script>";
    },
  ],
]) {
  test(`strict recall-only rejects ${name}`, async () => {
    const draft = output();
    mutate(draft);
    await assert.rejects(
      api.validateRecallQuestionsDraft(draft, input()),
      unsafe,
    );
  });
}

test("recall-only retains one copy of a duplicate question", async () => {
  const draft = output();
  draft.recallQuestions.push(structuredClone(draft.recallQuestions[0]));
  const result = await api.validateRecallQuestionsDraft(draft, input());
  assert.equal(result.recallQuestions.length, 1);
  assert.equal(result.discardedQuestionCount, 1);
});

test("recall-only cannot be combined with no-exercises intent", async () => {
  await assert.rejects(
    api.validateRecallQuestionsDraft(output(), {
      ...input(),
      generateExercises: false,
    }),
    (error) => error.code === "INVALID_INPUT",
  );
});

test("the fourth configured template requires the exact recall-only id and trusted text", async () => {
  const templates = [
    {
      id: "intake-v1",
      purpose: "intake_draft",
      text: api.INTAKE_SYSTEM_PROMPT,
    },
    {
      id: "learning-v1",
      purpose: "private_learning_grade",
      text: "Synthetic grade template",
    },
    {
      id: api.INTAKE_NO_EXERCISES_TEMPLATE_ID,
      purpose: "intake_draft",
      text: api.INTAKE_NO_EXERCISES_SYSTEM_PROMPT,
    },
    {
      id: api.INTAKE_RECALL_ONLY_TEMPLATE_ID,
      purpose: "intake_draft",
      text: api.INTAKE_RECALL_ONLY_SYSTEM_PROMPT,
    },
  ];
  assert.ok(await api.createConfiguredModelEvidenceRoot(templates));
  const openai = api.createReviewedModelProofAuthority(
    await api.createConfiguredModelEvidenceRoot(templates, "openai"),
  );
  assert.equal(api.modelProofProvider(openai), "openai");
  assert.deepEqual(api.reviewedLunaPricing(openai), {
    currency: "USD",
    priceRevision: "openai-luna-usd-20261101-v1",
    peakUncachedInputMicrosPerMillion: 1_100_000,
    peakOutputMicrosPerMillion: 1_650_000,
    roundingQuantumMicros: 1,
    minimumChargeMicros: 0,
    fixedRequestChargeMicros: 0,
  });
  for (const patch of [
    { id: "untrusted-recall" },
    { text: "Untrusted template text" },
    { purpose: "private_learning_grade" },
  ]) {
    const altered = structuredClone(templates);
    Object.assign(altered[3], patch);
    await assert.rejects(
      api.createConfiguredModelEvidenceRoot(altered),
      (error) => error.code === "INVALID_INPUT",
    );
  }
});

test("optional literal rubric points survive validation; unsupported points do not replace evidence", async () => {
  const draft = output();
  draft.recallQuestions[0].rubricPoints = [
    "Chlorophyll",
    "chloroplasts",
    "invented assertion",
    "Chlorophyll",
  ];
  const checked = await api.validateRecallQuestionsDraft(draft, input());
  const stored = JSON.parse(JSON.stringify(checked));
  assert.deepEqual(stored.recallQuestions[0].rubricPoints, [
    "Chlorophyll",
    "chloroplasts",
  ]);
  assert.deepEqual(
    stored.recallQuestions[0].sources,
    draft.recallQuestions[0].sources,
  );
  const legacy = await api.validateRecallQuestionsDraft(output(), input());
  assert.equal(legacy.recallQuestions[0].rubricPoints, undefined);
});

test("configured authority accepts both retained and current learning templates", async () => {
  const templates = api.managedProductionModelTemplates();
  const root = await api.createConfiguredModelEvidenceRoot(templates, "openai");
  const authority = api.createReviewedModelProofAuthority(root);
  assert.equal(api.modelProofProvider(authority), "openai");
  assert.ok(templates.some((entry) => entry.id === "learning-v1"));
  assert.ok(templates.some((entry) => entry.id === "learning-v2"));
  const visual = templates.find((entry) => entry.id === "intake-visual-v1");
  const quiet = templates.find(
    (entry) => entry.id === "intake-no-exercises-visual-v1",
  );
  assert.equal(visual?.purpose, "intake_draft");
  assert.match(visual?.text ?? "", /visualPages must be a JSON array/);
  assert.equal(quiet?.purpose, "intake_draft");
  assert.equal(templates.filter((entry) => entry.id === "intake-v2").length, 1);
  assert.equal(
    templates.find((entry) => entry.id === "intake-v2")?.text.includes(
      "visualPages",
    ),
    false,
  );
});
