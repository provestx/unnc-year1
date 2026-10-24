import { reviewPlanSchema } from "./review";
import { gradeSchema, LearningError, type ValidatedGrade } from "./domain";
import { canonical } from "../intake/primitives";
import { understandingHasExcerpt } from "./understanding";
import {
  registerModelOutputDiagnostic,
  unsafeModelSchema,
  type ModelOutputReason,
} from "../model-output-diagnostics";
import type {
  LearningModelRequest,
  LearningGradeValidatorPort,
} from "../../cloud/learning/ports";

// Feedback is untrusted display text, never HTML, a URL or an instruction.
// Learning views render these strings as escaped React children. Do not reuse
// intake's prose blacklist: inequalities, code and security quotations are valid
// teaching content. Retain non-display control/bidi-override rejection without
// rejecting language joiners, RTL marks, emoji sequences or a copied BOM.
const unsafe = (value: string) =>
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e]/u.test(
    value,
  );
function reject(
  reason: ModelOutputReason,
  schemaPath: string,
  schemaIssue = "other",
): never {
  throw registerModelOutputDiagnostic(
    new LearningError("UNSAFE_OUTPUT", 422),
    reason,
    { schemaPath, schemaIssue },
  );
}
function bounded(value: unknown) {
  let nodes = 0,
    characters = 0;
  const visit = (v: unknown, depth: number) => {
    if (++nodes > 10000 || depth > 16) reject("output_bound", "root", "bounds");
    if (typeof v === "string") characters += v.length;
    if (characters > 200000) reject("output_bound", "root", "bounds");
    if (v && typeof v === "object") {
      for (const key in v) {
        if (Object.hasOwn(v, key)) {
          characters += key.length;
          visit((v as Record<string, unknown>)[key], depth + 1);
        }
      }
    }
  };
  visit(value, 0);
}

// Shape/provenance validation is mandatory even when the platform also performs
// semantic/rubric validation. A syntactically valid output is not evidence that
// a real student's answer is correct; production must supply that platform port.
export const strictGradeValidator: LearningGradeValidatorPort = {
  async validate(
    value: unknown,
    request: LearningModelRequest,
  ): Promise<ValidatedGrade> {
    bounded(value);
    // A malformed optional schedule cannot invalidate otherwise useful feedback.
    if (
      value &&
      typeof value === "object" &&
      Array.isArray((value as { items?: unknown }).items)
    ) {
      value = structuredClone(value);
      for (const item of (value as { items: unknown[] }).items) {
        if (!item || typeof item !== "object") continue;
        const report = (item as { report?: Record<string, unknown> }).report;
        if (
          report &&
          typeof report === "object" &&
          Object.hasOwn(report, "review") &&
          !reviewPlanSchema.safeParse(report.review).success
        )
          report.review = null;
      }
    }
    const parsed = gradeSchema.safeParse(value);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (
        issue?.code === "custom" &&
        issue.path.length === 2 &&
        issue.path[0] === "items" &&
        typeof issue.path[1] === "number"
      )
        reject("grade_verdict_relation", "items.[]");
      unsafeModelSchema(
        "business_schema",
        parsed.error.issues,
        new LearningError("UNSAFE_OUTPUT", 422),
      );
    }
    if (parsed.data.items.length !== request.answers.length)
      reject("grade_count", "items");
    if (
      request.understanding &&
      (request.guided ||
        request.answers.length !== 1 ||
        request.source.questions.length !== 1 ||
        !request.source.questions[0].sourceText?.length ||
        !understandingHasExcerpt(
          request.understanding,
          request.source.questions,
        ))
    )
      reject("grade_guided_context", "items");
    if (
      request.guided &&
      (request.answers.length !== 1 ||
        request.answers[0].questionId !== request.guided.questionId)
    )
      reject("grade_guided_context", "items");
    const ids = new Set<string>();
    for (const item of parsed.data.items) {
      const answer = request.answers.find((a) => a.answerId === item.answerId);
      const question = request.source.questions.find(
        (q) => q.questionId === item.questionId,
      );
      if (!answer) reject("grade_answer_binding", "items.[].answerId");
      if (!question) reject("grade_question_binding", "items.[].questionId");
      if (answer.questionId !== item.questionId)
        reject("grade_answer_question", "items.[].questionId");
      if (ids.has(item.answerId))
        reject("grade_duplicate_answer", "items.[].answerId");
      if (
        item.sources.some(
          (s) => !question.sources.some((qs) => canonical(qs) === canonical(s)),
        )
      )
        reject("grade_source_binding", "items.[].sources");
      if (unsafe(item.feedback)) reject("forbidden_text", "items.[].feedback");
      if (unsafe(item.nextPrompt))
        reject("forbidden_text", "items.[].nextPrompt");
      if (item.keyPoints?.some(unsafe))
        reject("forbidden_text", "items.[].keyPoints.[]");
      if (request.understanding) {
        if (canonical(item.sources) !== canonical(question.sources))
          reject("grade_source_binding", "items.[].sources");
        const explaining = !request.understanding.checkPrompt;
        if (
          explaining !== !!item.understanding ||
          (explaining &&
            (item.nextPrompt.length > 600 ||
              (item.nextPrompt.match(/[?？]/gu)?.length ?? 0) !== 1 ||
              !/[?？]\s*$/u.test(item.nextPrompt)))
        )
          reject("grade_guided_context", "items");
        if (
          item.understanding &&
          Object.values(item.understanding).some(unsafe)
        )
          reject("forbidden_text", "items.[].feedback");
        if (explaining) {
          // The help request was never an independent student response.
          item.verdict = "incorrect";
          item.errorKind = "core";
        }
        delete item.report;
        delete item.keyPoints;
      } else if (item.understanding) {
        reject("grade_guided_context", "items");
      }
      if (
        item.report?.missingPoints?.some(unsafe) ||
        item.report?.allPoints?.some(unsafe)
      )
        reject("forbidden_text", "items.[].report");
      if (request.guided && !item.keyPoints?.length)
        reject("grade_guided_keypoints", "items.[].keyPoints");
      ids.add(item.answerId);
      if (!request.guided) delete item.keyPoints;
      else delete item.report;
      // Seeing the key points after saying "I don't know" is guided practice,
      // never a passed check. The original response remains stored unchanged.
      if (
        (request.guided || request.understanding?.checkPrompt) &&
        /^\s*(?:不会|不知道|不清楚|不懂|i (?:do not|don't) know)\s*[.!。！]?\s*$/iu.test(
          answer.text,
        )
      ) {
        item.verdict = "incorrect";
        item.errorKind = "core";
        item.feedback = request.understanding
          ? "尚未完成这道理解检查，请尝试用自己的话补答。"
          : "已显示当前小问要点，请补答后再继续。";
      }
    }
    return parsed.data;
  },
};
