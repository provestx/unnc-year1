import { z } from "zod";
import {
  rawModelFormat,
  unparsedGradeDiagnostic,
} from "../../lib/learning/raw-model-format";
import type { LearningModelRequest } from "./ports";

const point = z.string().trim().min(1).max(300);
// Keep each valid point; an invalid or truncated entry remains visibly unknown.
function normalizePoints(value: unknown, limit: number, allowEmpty: boolean) {
  if (value == null) return { value: null, incomplete: false };
  const entries = Array.isArray(value) ? value : [value];
  let incomplete =
    entries.length > limit || (!allowEmpty && entries.length === 0);
  const retained: string[] = [];
  for (const entry of entries.slice(0, limit)) {
    let candidate = entry;
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const object = entry as Record<string, unknown>;
      const variants = [object.text, object.point].filter(
        (v) => typeof v === "string",
      );
      candidate =
        variants.length && variants.every((v) => v === variants[0])
          ? variants[0]
          : undefined;
      if (Object.keys(object).some((key) => key !== "text" && key !== "point"))
        incomplete = true;
    }
    const parsed = point.safeParse(candidate);
    if (parsed.success) retained.push(parsed.data);
    else incomplete = true;
  }
  return {
    value: retained.length || (allowEmpty && !incomplete) ? retained : null,
    incomplete,
  };
}

// Called only with the current, authorized and source-fingerprint-verified
// request. Stored references identify the original question's source and do
// not assert that the model cited or consulted any particular passage.
export function bindGradeSources(
  value: unknown,
  request: LearningModelRequest,
): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const root = value as Record<string, unknown>;
  if (!Array.isArray(root.items)) return value;
  const extraRoot = Object.fromEntries(
    Object.entries(root).filter(
      ([key]) =>
        !["schemaVersion", "items", "failures", "formatUnmatched"].includes(
          key,
        ),
    ),
  );
  const formatUnmatched =
    unparsedGradeDiagnostic(value) ??
    (Object.keys(extraRoot).length ? rawModelFormat(extraRoot) : undefined);
  return {
    ...root,
    ...(formatUnmatched === undefined ? {} : { formatUnmatched }),
    items: root.items.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        return entry;
      const item = entry as Record<string, unknown>;
      const answers = request.answers.filter(
        (answer) =>
          answer.answerId === item.answerId &&
          answer.questionId === item.questionId,
      );
      const questions = request.source.questions.filter(
        (question) => question.questionId === item.questionId,
      );
      if (
        answers.length !== 1 ||
        questions.length !== 1 ||
        !questions[0].sources.length
      )
        return item;
      // Guided and understanding flows retain their original strict contract.
      if (request.guided || request.understanding) {
        if (
          Object.hasOwn(item, "sourceOrigin") ||
          Object.hasOwn(item, "sources")
        )
          return item;
        const sources = structuredClone(questions[0].sources);
        // An EXPLAIN response may put the optional example next to the
        // explanation object. Preserve its text for the same strict length
        // and safety checks. Never overwrite nested data or drop extra keys.
        const explanation = item.understanding;
        const bound: Record<string, unknown> = { ...item, sources };
        if (
          request.understanding &&
          !request.understanding.checkPrompt &&
          !request.guided &&
          explanation &&
          typeof explanation === "object" &&
          !Array.isArray(explanation)
        ) {
          if (
            !Object.hasOwn(explanation, "example") &&
            typeof item.example === "string"
          ) {
            bound.understanding = { ...explanation, example: item.example };
            delete bound.example;
          }
          // A repeated check is redundant only on exact string equality.
          // A differing second question remains an unsupported field.
          if (
            typeof item.nextPrompt === "string" &&
            item.nextPrompt2 === item.nextPrompt
          )
            delete bound.nextPrompt2;
        }
        return bound;
      }
      // Only ordinary, uniquely matched feedback is projected. Claimed model
      // sources are ignored; the original authorized references always win.
      const projected: Record<string, unknown> = {};
      for (const key of [
        "answerId",
        "questionId",
        "verdict",
        "errorKind",
        "feedback",
        "nextPrompt",
      ])
        if (Object.hasOwn(item, key)) projected[key] = item[key];
      // Some ordinary feedback supplies supplementary points. Preserve only
      // the valid list and never treat it as complete or as inferred omissions.
      const formatIssues: Array<{
        field: string;
        raw: string;
        truncated: boolean;
      }> = [];
      const extraItem = Object.fromEntries(
        Object.entries(item).filter(
          ([key]) =>
            ![
              "answerId",
              "questionId",
              "verdict",
              "errorKind",
              "feedback",
              "nextPrompt",
              "report",
              "keyPoints",
            ].includes(key),
        ),
      );
      if (Object.keys(extraItem).length)
        formatIssues.push({ field: "other", ...rawModelFormat(extraItem) });
      const keyPoints = normalizePoints(item.keyPoints, 3, false);
      if (keyPoints.incomplete)
        formatIssues.push({
          field: "keyPoints",
          ...rawModelFormat(item.keyPoints),
        });
      if (keyPoints.value?.length) projected.keyPoints = keyPoints.value;
      if (keyPoints.incomplete) projected.keyPointsIncomplete = true;
      if (
        item.report &&
        typeof item.report === "object" &&
        !Array.isArray(item.report)
      ) {
        const report = item.report as Record<string, unknown>;
        const missing = normalizePoints(report.missingPoints, 12, true);
        const all = normalizePoints(report.allPoints, 12, false);
        if (missing.incomplete)
          formatIssues.push({
            field: "missingPoints",
            ...rawModelFormat(report.missingPoints),
          });
        if (all.incomplete)
          formatIssues.push({
            field: "allPoints",
            ...rawModelFormat(report.allPoints),
          });
        projected.report = {
          missingPoints: missing.value,
          allPoints: all.value,
          ...(missing.incomplete ? { missingPointsIncomplete: true } : {}),
          ...(all.incomplete ? { allPointsIncomplete: true } : {}),
          ...(Object.hasOwn(report, "review") ? { review: report.review } : {}),
        };
      } else if (item.report != null) {
        formatIssues.push({ field: "report", ...rawModelFormat(item.report) });
        projected.report = {
          missingPoints: null,
          allPoints: null,
          missingPointsIncomplete: true,
          allPointsIncomplete: true,
        };
      }
      if (formatIssues.length) projected.formatIssues = formatIssues;
      projected.sources = structuredClone(questions[0].sources);
      return projected;
    }),
  };
}
