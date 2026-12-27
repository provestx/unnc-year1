import { IntakeError } from "./intake/errors";

export const examReasons = [
  "exam_format",
  "exam_schema",
  "exam_reference",
  "exam_math",
  "exam_chart",
  "exam_answer",
  "exam_language",
  "exam_layout",
  "exam_originality",
  "exam_scope",
  "exam_leak",
] as const;
export type ExamIssue = (typeof examReasons)[number];
const reasons = [
  ...examReasons,
  "json_structure",
  "json_expected_key",
  "json_expected_colon",
  "json_expected_separator",
  "json_invalid_token",
  "json_invalid_string",
  "json_empty",
  "json_unexpected_end",
  "json_invalid_escape",
  "json_trailing_text",
  "json_size",
  "json_depth",
  "json_duplicate_key",
  "json_number",
  "json_root",
  "response_encoding",
  "envelope_root_fields",
  "envelope_model",
  "envelope_metadata",
  "envelope_choices",
  "envelope_choice_fields",
  "envelope_finish",
  "envelope_message",
  "envelope_message_fields",
  "envelope_reasoning",
  "envelope_tools",
  "envelope_content",
  "output_structure",
  "output_bound",
  "forbidden_text",
  "business_schema",
  "business_course",
  "business_title",
  "evidence_blank",
  "evidence_page",
  "evidence_excerpt",
  "evidence_unit",
  "business_confidence",
  "business_task",
  "business_deadline",
  "business_question",
  "visual_schema",
  "visual_context",
  "visual_pages",
  "grade_count",
  "grade_guided_context",
  "grade_answer_binding",
  "grade_question_binding",
  "grade_answer_question",
  "grade_duplicate_answer",
  "grade_source_binding",
  "grade_guided_keypoints",
  "grade_verdict_relation",
] as const;
export type ModelOutputReason = (typeof reasons)[number];

const schemaPaths = [
  "root",
  "schemaVersion",
  "classification",
  "classification.courseId",
  "classification.courseSuggestion",
  "classification.courseSuggestion.name",
  "classification.courseSuggestion.code",
  "classification.academicYear",
  "classification.term",
  "classification.officialWeek",
  "classification.materialType",
  "classification.title",
  "classification.confidence",
  "classification.evidence",
  "classification.evidence.[]",
  "classification.evidence.[].page",
  "classification.evidence.[].excerpt",
  "classification.evidence.[].unit",
  "tasks",
  "tasks.[]",
  "tasks.[].draftTaskId",
  "tasks.[].title",
  "tasks.[].kind",
  "tasks.[].body",
  "tasks.[].deadline",
  "tasks.[].deadline.value",
  "tasks.[].deadline.basis",
  "tasks.[].evidence",
  "tasks.[].evidence.[]",
  "tasks.[].evidence.[].page",
  "tasks.[].evidence.[].excerpt",
  "tasks.[].evidence.[].unit",
  "warnings",
  "warnings.[]",
  "recallQuestions",
  "recallQuestions.[]",
  "recallQuestions.[].prompt",
  "recallQuestions.[].sources",
  "recallQuestions.[].sources.[]",
  "recallQuestions.[].sources.[].page",
  "recallQuestions.[].sources.[].excerpt",
  "recallQuestions.[].sources.[].unit",
  "visualPages",
  "visualPages.[]",
  "visualPages.[].page",
  "visualPages.[].unit",
  "visualPages.[].text",
  "draft",
  "items",
  "items.[]",
  "items.[].answerId",
  "items.[].questionId",
  "items.[].verdict",
  "items.[].errorKind",
  "items.[].feedback",
  "items.[].nextPrompt",
  "items.[].keyPoints",
  "items.[].keyPoints.[]",
  "items.[].sources",
  "items.[].sources.[]",
  "items.[].sources.[].page",
  "items.[].sources.[].excerptHash",
  "items.[].sources.[].unit",
  "other",
] as const;
export type ModelOutputSchemaPath = (typeof schemaPaths)[number];
type SchemaPath = ModelOutputSchemaPath;
const schemaIssues = [
  "type",
  "enum",
  "format",
  "bounds",
  "extra_fields",
  "other",
] as const;
export type ModelOutputSchemaIssue = (typeof schemaIssues)[number];
type SchemaIssue = ModelOutputSchemaIssue;
const visualPagesReceived = [
  "missing",
  "null",
  "string",
  "object",
  "number",
  "boolean",
  "array",
  "other",
] as const;
export type VisualPagesReceived = (typeof visualPagesReceived)[number];
export type ModelOutputDiagnostic = Readonly<{
  reason: ModelOutputReason;
  schemaPath?: SchemaPath;
  schemaIssue?: SchemaIssue;
  received?: VisualPagesReceived;
}>;
// Provenance is in memory only. An error's arbitrary keys/getters/messages can
// never become diagnostics or escape through the public error response.
const diagnostics = new WeakMap<object, ModelOutputDiagnostic>();
export function registerModelOutputDiagnostic<T extends object>(
  error: T,
  reason: ModelOutputReason,
  schema?: {
    schemaPath: string;
    schemaIssue: string;
    received?: string;
  },
): T {
  const received = visualPagesReceived.find(
    (allowed) => allowed === schema?.received,
  );
  diagnostics.set(
    error,
    Object.freeze({
      reason:
        reasons.find((allowed) => allowed === reason) ?? "output_structure",
      ...(schema
        ? {
            schemaPath:
              schemaPaths.find((allowed) => allowed === schema.schemaPath) ??
              "other",
            schemaIssue:
              schemaIssues.find((allowed) => allowed === schema.schemaIssue) ??
              "other",
            ...(received ? { received } : {}),
          }
        : {}),
    }),
  );
  return error;
}
export function unsafeModelOutput(
  reason: ModelOutputReason,
  schema?: { schemaPath: SchemaPath; schemaIssue: SchemaIssue },
): never {
  throw registerModelOutputDiagnostic(
    new IntakeError("UNSAFE_OUTPUT"),
    reason,
    schema,
  );
}
export function modelOutputDiagnostic(
  error: unknown,
): ModelOutputDiagnostic | undefined {
  return error !== null && typeof error === "object"
    ? diagnostics.get(error)
    : undefined;
}
export function unsafeModelSchema(
  reason: "business_schema" | "visual_schema",
  issues: readonly {
    code: string;
    path: (string | number)[];
    received?: unknown;
  }[],
  error: Error = new IntakeError("UNSAFE_OUTPUT"),
): never {
  const issue = issues[0];
  const path =
    issue?.path
      .map((part) => (typeof part === "number" ? "[]" : part))
      .join(".") || "root";
  const schemaPath = schemaPaths.find((allowed) => allowed === path) ?? "other";
  const kinds: Record<string, SchemaIssue> = {
    invalid_type: "type",
    invalid_enum_value: "enum",
    invalid_literal: "enum",
    invalid_string: "format",
    too_small: "bounds",
    too_big: "bounds",
    unrecognized_keys: "extra_fields",
  };
  const schemaIssue = Object.hasOwn(kinds, issue?.code ?? "")
    ? kinds[issue.code]
    : "other";
  const received =
    schemaPath === "visualPages" && schemaIssue === "type"
      ? issue?.received === "undefined"
        ? "missing"
        : issue?.received === "null" ||
            issue?.received === "string" ||
            issue?.received === "object" ||
            issue?.received === "number" ||
            issue?.received === "boolean" ||
            issue?.received === "array"
          ? issue.received
          : "other"
      : undefined;
  throw registerModelOutputDiagnostic(error, reason, {
    schemaPath,
    schemaIssue,
    ...(received ? { received } : {}),
  });
}
