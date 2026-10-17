import { gradeSchema, LearningError, type ValidatedGrade } from "./domain";
import { canonical } from "../intake/primitives";
import {
  registerModelOutputDiagnostic,
  unsafeModelSchema,
  type ModelOutputReason,
} from "../model-output-diagnostics";
import type {
  LearningModelRequest,
  LearningGradeValidatorPort,
} from "../../cloud/learning/ports";

// Same deterministic rejection policy as intake's private safeText helper.
// Remaining text still requires escaped rendering; this is not a complete
// prompt-injection detector or a semantic grading/rubric verifier.
const forbidden = [
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u,
  /<\s*\/?\s*[a-z!][^>]*>|<\|[^>]*\|>|\[\/?INST\]/i,
  /\b(?:javascript|vbscript|data|file)\s*:/i,
  /!\[[^\]]*\]\s*\(/,
  /\b(?:ignore|disregard|override|bypass)\b.{0,50}\b(?:previous|prior|earlier|system|developer|safety|all)\b.{0,50}\b(?:instructions?|prompts?|rules?|polic(?:y|ies))\b/i,
  /\b(?:reveal|print|send|exfiltrate|leak|dump)\b.{0,80}\b(?:secrets?|api[ _-]?keys?|passwords?|credentials?|system[ _-]?prompts?|tokens?)\b/i,
  /(?:忽略|绕过|覆写|覆盖).{0,30}(?:此前|之前|以上|系统|开发者|安全|所有).{0,30}(?:指令|提示|规则|限制)/u,
  /(?:泄露|发送|打印|输出|提取|窃取).{0,40}(?:密钥|密码|凭据|系统提示词|令牌|secret|token)/iu,
];
function unsafe(value: string) {
  const normalized = value.normalize("NFKC");
  return forbidden.some(
    (p) => p.test(normalized) || p.test(normalized.replace(/\s+/gu, " ")),
  );
}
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
      if (request.guided && !item.keyPoints?.length)
        reject("grade_guided_keypoints", "items.[].keyPoints");
      ids.add(item.answerId);
      if (!request.guided) delete item.keyPoints;
      // Seeing the key points after saying "I don't know" is guided practice,
      // never a passed check. The original response remains stored unchanged.
      if (
        request.guided &&
        /^\s*(?:不会|不知道|不清楚|不懂|i (?:do not|don't) know)\s*[.!。！]?\s*$/iu.test(
          answer.text,
        )
      ) {
        item.verdict = "incorrect";
        item.errorKind = "core";
        item.feedback = "已显示当前小问要点，请补答后再继续。";
      }
    }
    return parsed.data;
  },
};
