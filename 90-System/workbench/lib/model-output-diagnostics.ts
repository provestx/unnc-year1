import { IntakeError } from "./intake/errors";

const reasons = [
  "json_structure",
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
  "other",
] as const;
type SchemaPath = (typeof schemaPaths)[number];
const schemaIssues = [
  "type",
  "enum",
  "format",
  "bounds",
  "extra_fields",
  "other",
] as const;
type SchemaIssue = (typeof schemaIssues)[number];
type Diagnostic = Readonly<{
  reason: ModelOutputReason;
  schemaPath?: SchemaPath;
  schemaIssue?: SchemaIssue;
}>;
// Provenance is in memory only. An error's arbitrary keys/getters/messages can
// never become diagnostics or escape through the public error response.
const diagnostics = new WeakMap<object, Diagnostic>();
export function unsafeModelOutput(
  reason: ModelOutputReason,
  schema?: { schemaPath: SchemaPath; schemaIssue: SchemaIssue },
): never {
  const error = new IntakeError("UNSAFE_OUTPUT");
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
          }
        : {}),
    }),
  );
  throw error;
}
export function modelOutputDiagnostic(error: unknown): Diagnostic | undefined {
  return error !== null && typeof error === "object"
    ? diagnostics.get(error)
    : undefined;
}
export function unsafeModelSchema(
  reason: "business_schema" | "visual_schema",
  issues: readonly { code: string; path: (string | number)[] }[],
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
  return unsafeModelOutput(reason, {
    schemaPath,
    schemaIssue: Object.hasOwn(kinds, issue?.code ?? "")
      ? kinds[issue.code]
      : "other",
  });
}
