import { z } from "zod";
import { uuid } from "../../lib/stage2-contracts";

const pairs = z
  .array(
    z
      .object({
        answerId: uuid,
        questionId: z.string().min(1).max(120),
      })
      .strict(),
  )
  .min(1)
  .max(20)
  .refine(
    (values) =>
      new Set(values.map((value) => value.answerId)).size === values.length &&
      new Set(values.map((value) => value.questionId)).size === values.length,
  );

export function recallPairsFromDomain(domain: unknown) {
  const parsed = z
    .object({
      domain: z.literal("unnc-learning-model-v1"),
      source: z
        .object({
          questions: z.array(
            z.object({ questionId: z.string() }).passthrough(),
          ),
        })
        .passthrough(),
      answers: z.array(
        z
          .object({ answerId: uuid, questionId: z.string().min(1).max(120) })
          .passthrough(),
      ),
      guided: z.never().optional(),
      understanding: z.never().optional(),
    })
    .passthrough()
    .safeParse(domain);
  if (!parsed.success) throw new Error("INVALID_GRADE_IDENTITIES");
  const values = pairs.parse(
    parsed.data.answers.map(({ answerId, questionId }) => ({
      answerId,
      questionId,
    })),
  );
  if (
    values.some(
      ({ questionId }) =>
        parsed.data.source.questions.filter((q) => q.questionId === questionId)
          .length !== 1,
    )
  )
    throw new Error("INVALID_GRADE_IDENTITIES");
  return values;
}

// This v1 wire format is part of the durable request hash. Do not alter it:
// future versions must retain v1 construction for in-flight recovery.
// Generate a fixed schema from trusted persisted answer/question pairs. The
// model may omit feedback, duplicate items, or refuse; the server still checks
// every identity, field, source, and grading rule before committing anything.
export function structuredRecallFormat(input: unknown) {
  const parsed = pairs.safeParse(input);
  if (!parsed.success) throw new Error("INVALID_GRADE_IDENTITIES");
  const object = (properties: Record<string, unknown>) => ({
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
  const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
  const strings = { type: "array", items: { type: "string" } };
  const option = object({
    afterDays: { type: "integer" },
    localTime: { type: "string" },
    durationMinutes: { type: "integer" },
    reason: { type: "string" },
  });
  const review = nullable(
    object({ options: { type: "array", items: option } }),
  );
  const report = nullable(
    object({
      missingPoints: nullable(strings),
      allPoints: nullable(strings),
      review,
    }),
  );
  const items = parsed.data.map(({ answerId, questionId }) =>
    object({
      answerId: { type: "string", enum: [answerId] },
      questionId: { type: "string", enum: [questionId] },
      verdict: { type: "string", enum: ["correct", "partial", "incorrect"] },
      errorKind: { type: "string", enum: ["none", "minor", "core"] },
      feedback: { type: "string" },
      nextPrompt: { type: "string" },
      keyPoints: nullable(strings),
      report,
    }),
  );
  return {
    type: "json_schema" as const,
    json_schema: {
      name: "recall_grade_v1",
      strict: true,
      schema: object({
        schemaVersion: { type: "string", enum: ["unnc-private-grade-v1"] },
        items: { type: "array", items: { anyOf: items } },
      }),
    },
  };
}
