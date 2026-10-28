// Controlled provider only. Full SQLite/D1 service tests live in
// private-question-regeneration and configured-question-regeneration.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const api = await stage2Api(
  { after },
  {
    additionalExports:
      'export * from "./cloud/intake/deepseek.ts"; export {validateRecallQuestionsDraft} from "./lib/intake/validation.ts"; export {createConfiguredModelEvidenceRoot} from "./cloud/model-request-proof.ts";',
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
    "duplicate questions",
    (draft) => {
      draft.recallQuestions.push(structuredClone(draft.recallQuestions[0]));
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
