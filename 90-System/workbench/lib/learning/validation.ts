import { z } from "zod";
import { reviewPlanSchema } from "./review";
import {
  gradeSchema,
  gradeFailureSchema,
  LearningError,
  type ValidatedGrade,
} from "./domain";
import { canonical } from "../intake/primitives";
import { rawModelFormat } from "./raw-model-format";
import { decodeWrappedGradeJson } from "./decode-grade-json";
import {
  understandingHasExcerpt,
  unpackUnderstandingFollowup,
} from "./understanding";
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
// Inspect a copy at clause boundaries, including the question stem. A label
// can be wrapped in Markdown or brackets. Keep ordinary phrases like "format
// your answer:", equations, and unmarked answer choices intact.
function revealsUnderstandingAnswer(prompt: string) {
  const text = prompt.normalize("NFKC").replace(/[\p{Cf}*_`~]/gu, "");
  if (/[(\[【]\s*(?:正确答案|correct answer)\s*[)\]】]/iu.test(text))
    return true;
  return text.split(/[?!。.;,、\r\n([【“‘"'—]/u).some((part) => {
    const clause = part.trimStart();
    if (
      /^(?:本题)?(?:(?:参考|正确|标准)?答案|正确选项|答|解答|解析|要点|提示|hint|answer key|key points)\s*[:=\]】]/iu.test(
        clause,
      )
    )
      return true;
    if (
      /^(?:the\s+)?(?:(?:(?:correct|final|model|reference)\s+)?answer|solution|correct (?:option|choice))\s*(?:[:=\]】]|is\b(?!\s+either\b))/iu.test(
        clause,
      )
    )
      return true;
    const claim =
      /^(?:本题)?(?:(?:参考|正确|标准)?答案|正确选项)\s*(?:就是|是|为|应为)\s*/u.exec(
        clause,
      );
    if (!claim) return false;
    const value = clause.slice(claim[0].length);
    return !!value && !/^(?:什么|哪|几|多少|否|不是)|还是/u.test(value);
  });
}

// Only the explanation phase creates an assisted check. A response instruction
// may follow its single question ("Why? Use the example."). Keep it verbatim
// for display and grading. Never split multiple prompts or accept a solution
// label or a second numbered task as an instruction.
function validUnderstandingCheck(prompt: string) {
  if (prompt.length > 600) return false;
  const [question, instruction, extra] = prompt.split(/[?？]/u);
  // Numbered questions can run together in Chinese. Keep decimals such as
  // 1.5 and references to equations within the explanation intact.
  const numbered =
    /(?:^|[。？！?!;；\n\r])\s*(?:\(\d{1,2}\)|\d{1,2}[.)、](?!\d))\s*(?=\p{L})/gu;
  return (
    instruction !== undefined &&
    extra === undefined &&
    /[\p{L}\p{N}]/u.test(question) &&
    !revealsUnderstandingAnswer(prompt) &&
    (question.normalize("NFKC").match(numbered)?.length ?? 0) < 2 &&
    !numbered.test(instruction.normalize("NFKC")) &&
    !/(?:^|[\r\n。；])\s*[①②③④⑤]/u.test(instruction)
  );
}
// The provider can recognise an evidence gap while still proposing a
// different fact to recall. For these two narrowly identified tasks we
// can ask for the reasoning directly, without copying untrusted text or
// assuming the answer. Do not turn arbitrary "or" or numeric text into a quiz.
function alignUnderstandingCheck(
  item: ValidatedGrade["items"][number],
  raw: string,
) {
  const explanation = item.understanding;
  if (!explanation) return;
  if (explanation.support === "missing") {
    item.nextPrompt = "NEEDS_SOURCE";
    return;
  }
  const question = unpackUnderstandingFollowup(raw)?.question ?? raw;
  const chinese =
    /用中文|in Chinese/iu.test(question) ||
    (/[\p{Script=Han}]/u.test(question) &&
      !/用英语|用英文|in English/iu.test(question));
  const quantity =
    /数量|多少|几个|几份|比[例值]|用量|数目|how (?:many|much)|quantit(?:y|ies)|amounts?|ratios?/iu;
  const disclaimed =
    /(?:没[有给]|未[给提列说]|无法|不能|不足以|缺[少乏]|not (?:given|stated|specified|provided)|does(?: not|n't) (?:give|state|specify|provide)|cannot|can't|insufficient)/iu;
  const body = explanation.explanation + " " + explanation.limitation;
  if (
    quantity.test(question) &&
    quantity.test(body) &&
    (explanation.support === "boundary" ||
      /(?:无法|不能|不足以).{0,8}(?:推[算断]|估[计算]|确定|算出)|(?:cannot|can't|not enough to) (?:infer|tell|calculate|determine)/iu.test(
        explanation.explanation,
      ) ||
      (!explanation.support &&
        disclaimed.test(body) &&
        !quantity.test(item.nextPrompt)))
  ) {
    explanation.support = "boundary";
    item.nextPrompt = chinese
      ? "仅凭这段原文能否推算具体数量，请说明判断依据或缺少的定量关系？"
      : "Can you infer the amounts from this passage, and what evidence supports your judgment or is missing?";
    return;
  }
  if (
    explanation.support === "direct" &&
    /(?:是|究竟|到底|表示|指).{1,60}还是.{1,60}|(?:\b(?:is|are|does|do|did|means?|either)\b.{2,80}\bor\b.{1,80})/iu.test(
      question,
    ) &&
    !/(?:还是说|或者说|and\/or|\b(?:more|less|greater|equal)\s+or\b)/iu.test(
      question,
    ) &&
    !/还是|两种|区分|哪一|哪种|\bor\b|\bwhich (?:of|interpretation|reading|meaning)/iu.test(
      item.nextPrompt,
    )
  ) {
    item.nextPrompt = chinese
      ? "你问的两种理解中，原文支持哪一种，哪个词或短语能说明这一点？"
      : "Which of the two interpretations you asked about does the passage support, and what wording shows this?";
  }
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
const exactGradeValidator: LearningGradeValidatorPort = {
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
    // Incompleteness markers are produced only by ordinary-recall projection.
    // Preserve the stricter guided and understanding output contract.
    if (
      (request.guided || request.understanding) &&
      value &&
      typeof value === "object" &&
      Array.isArray((value as { items?: unknown }).items)
    ) {
      if (Object.hasOwn(value, "formatUnmatched"))
        reject("grade_guided_context", "items");
      for (const candidate of (value as { items: unknown[] }).items) {
        if (!candidate || typeof candidate !== "object") continue;
        const item = candidate as Record<string, unknown>;
        const report = item.report;
        if (
          Object.hasOwn(item, "keyPointsIncomplete") ||
          Object.hasOwn(item, "formatIssues") ||
          (report &&
            typeof report === "object" &&
            (Object.hasOwn(report, "missingPointsIncomplete") ||
              Object.hasOwn(report, "allPointsIncomplete")))
        )
          reject("grade_guided_context", "items");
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
    if (
      parsed.data.failures?.length ||
      parsed.data.items.length !== request.answers.length
    )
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
        request.guided
          ? item.sources.some(
              (source) =>
                !question.sources.some(
                  (expected) => canonical(source) === canonical(expected),
                ),
            )
          : canonical(item.sources) !== canonical(question.sources)
      )
        reject("grade_source_binding", "items.[].sources");
      if (unsafe(item.feedback)) reject("forbidden_text", "items.[].feedback");
      if (unsafe(item.nextPrompt))
        reject("forbidden_text", "items.[].nextPrompt");
      if (
        (item.keyPoints?.length ?? 0) > 3 &&
        !(request.guided && answer.guidedSubmission)
      )
        reject("grade_guided_keypoints", "items.[].keyPoints");
      if (item.keyPoints?.some(unsafe))
        reject("forbidden_text", "items.[].keyPoints.[]");
      if (request.understanding) {
        if (canonical(item.sources) !== canonical(question.sources))
          reject("grade_source_binding", "items.[].sources");
        const explaining = !request.understanding.checkPrompt;
        if (explaining !== !!item.understanding)
          reject("grade_guided_context", "items");
        if (
          item.understanding &&
          Object.values(item.understanding).some(
            (value) => value !== undefined && unsafe(value),
          )
        )
          reject("forbidden_text", "items.[].feedback");
        if (explaining) {
          // Match the persisted checkPrompt trim without changing its content.
          item.nextPrompt = item.nextPrompt.trim();
          alignUnderstandingCheck(item, request.understanding.question);
          if (
            item.understanding?.support !== "missing" &&
            !validUnderstandingCheck(item.nextPrompt)
          )
            reject("grade_guided_context", "items");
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
      if (item.guidedPoints) {
        if (!request.guided) reject("grade_guided_context", "items");
        const { passed, missing } = item.guidedPoints;
        if ([...passed, ...missing].some(unsafe))
          reject("forbidden_text", "items.[].guidedPoints");
        // Auxiliary labels cannot override a verdict or invent completion.
        if (
          (item.verdict === "correct" && missing.length) ||
          (item.verdict === "partial" && (!passed.length || !missing.length)) ||
          passed.some((point) => missing.includes(point))
        )
          delete item.guidedPoints;
      }
      if (request.guided && !item.keyPoints?.length)
        reject("grade_guided_keypoints", "items.[].keyPoints");
      ids.add(item.answerId);
      if (request.guided) delete item.report;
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
        delete item.guidedPoints;
        item.feedback = request.understanding
          ? "尚未完成这道理解检查，请尝试用自己的话补答。"
          : "已显示当前小问要点，请补答后再继续。";
      }
    }
    return parsed.data;
  },
};

const partialEnvelope = z
  .object({
    schemaVersion: z.literal("unnc-private-grade-v1"),
    items: z.array(z.unknown()).max(40),
    failures: z.array(gradeFailureSchema).max(20).optional(),
    formatUnmatched: z
      .object({ raw: z.string().max(4000), truncated: z.boolean() })
      .strict()
      .optional(),
  })
  // Discard unused top-level explanations; retain strict item validation.
  .strip();

// Ordinary recall can keep independently verified feedback. A bad item never
// becomes a verdict and can never be reassigned to another original answer.
// Guided/explanation checks retain their existing single-result contract.
export const strictGradeValidator: LearningGradeValidatorPort = {
  async validate(value, request): Promise<ValidatedGrade> {
    if (request.guided || request.understanding)
      return exactGradeValidator.validate(value, request);
    if (typeof value === "string") {
      const decoded = decodeWrappedGradeJson(value);
      if (decoded) value = decoded;
    }
    bounded(value);
    if (
      !request.answers.length ||
      request.answers.length > 20 ||
      request.answers.some(
        (answer) => answer.kind === "dont_know" || !answer.text.trim(),
      ) ||
      new Set(request.answers.map((answer) => answer.answerId)).size !==
        request.answers.length ||
      new Set(request.answers.map((answer) => answer.questionId)).size !==
        request.answers.length
    )
      reject("grade_answer_binding", "items");
    const parsed = partialEnvelope.safeParse(value);
    if (!parsed.success) {
      // A malformed outer business shape has no trustworthy item mapping.
      // Retain only model business fields as a session-level diagnostic.
      const raw =
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).filter(([key]) =>
                ["schemaVersion", "items"].includes(key),
              ),
            )
          : value;
      return {
        schemaVersion: "unnc-private-grade-v1",
        items: [],
        failures: request.answers.map(({ answerId, questionId }) => ({
          answerId,
          questionId,
          reason: "missing" as const,
        })),
        formatUnmatched: rawModelFormat(raw),
      };
    }
    const items: ValidatedGrade["items"] = [];
    const failures: NonNullable<ValidatedGrade["failures"]> = [];
    for (const answer of request.answers) {
      const matches = parsed.data.items.filter(
        (item) =>
          item &&
          typeof item === "object" &&
          (item as { answerId?: unknown }).answerId === answer.answerId,
      );
      let reason:
        NonNullable<ValidatedGrade["failures"]>[number]["reason"] | undefined;
      let rawFailure: { raw: string; truncated: boolean } | undefined;
      if (matches.length > 1) reason = "duplicate";
      else if (!matches.length) {
        const previous = parsed.data.failures?.filter(
          (failure) =>
            failure.answerId === answer.answerId &&
            failure.questionId === answer.questionId,
        );
        if (previous?.length === 1 && previous[0].formatRaw !== undefined)
          rawFailure = {
            raw: previous[0].formatRaw,
            truncated: !!previous[0].formatTruncated,
          };
        const mismatched = parsed.data.items.some(
          (item) =>
            item &&
            typeof item === "object" &&
            (item as { questionId?: unknown }).questionId === answer.questionId,
        );
        // Re-validation of the persisted normalized result keeps its failure
        // reason stable; these labels can never manufacture accepted feedback.
        reason =
          previous?.length === 1
            ? previous[0].reason
            : mismatched
              ? "mismatch"
              : "missing";
      } else {
        const candidate = matches[0] as { questionId?: unknown };
        if (candidate.questionId !== answer.questionId) reason = "mismatch";
        else {
          try {
            const checked = await exactGradeValidator.validate(
              { schemaVersion: "unnc-private-grade-v1", items: [candidate] },
              { ...request, answers: [answer] },
            );
            items.push(checked.items[0]);
          } catch (error) {
            if (
              !(error instanceof LearningError) ||
              error.code !== "UNSAFE_OUTPUT"
            )
              throw error;
            reason = "invalid";
            const fields: Record<string, unknown> = {};
            for (const key of [
              "verdict",
              "errorKind",
              "feedback",
              "nextPrompt",
              "report",
              "keyPoints",
              "formatIssues",
            ])
              if (Object.hasOwn(candidate, key))
                fields[key] = (candidate as Record<string, unknown>)[key];
            rawFailure = rawModelFormat(fields);
          }
        }
      }
      if (reason)
        failures.push({
          answerId: answer.answerId,
          questionId: answer.questionId,
          reason,
          ...(rawFailure
            ? {
                formatRaw: rawFailure.raw,
                formatTruncated: rawFailure.truncated,
              }
            : {}),
        });
    }
    // Unmatched or duplicated model items are session-level diagnostics only;
    // never assign them to a different answer. Keep only business fields.
    const unmatched = parsed.data.items
      .filter((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
          return true;
        const item = entry as Record<string, unknown>;
        return (
          request.answers.filter(
            (a) =>
              a.answerId === item.answerId && a.questionId === item.questionId,
          ).length !== 1 ||
          parsed.data.items.filter(
            (other) =>
              other &&
              typeof other === "object" &&
              (other as Record<string, unknown>).answerId === item.answerId,
          ).length !== 1
        );
      })
      .map((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
          return entry;
        const item = entry as Record<string, unknown>,
          selected: Record<string, unknown> = {};
        for (const key of [
          "answerId",
          "questionId",
          "verdict",
          "errorKind",
          "feedback",
          "nextPrompt",
          "report",
          "keyPoints",
        ])
          if (Object.hasOwn(item, key)) selected[key] = item[key];
        return selected;
      });
    const formatUnmatched =
      unmatched.length && parsed.data.formatUnmatched
        ? rawModelFormat({ extra: parsed.data.formatUnmatched.raw, unmatched })
        : unmatched.length
          ? rawModelFormat(unmatched)
          : parsed.data.formatUnmatched;
    // Bound raw diagnostics per result; the visible marker prevents silent loss.
    let rawRemaining = 4000;
    const cap = (raw: string, truncated: boolean) => {
      if (raw.length <= rawRemaining) {
        rawRemaining -= raw.length;
        return { raw, truncated };
      }
      const kept = rawRemaining
        ? raw.slice(0, rawRemaining)
        : "[本轮原始内容达到上限]";
      rawRemaining = 0;
      return { raw: kept, truncated: true };
    };
    for (const item of items)
      for (const issue of item.formatIssues ?? [])
        Object.assign(issue, cap(issue.raw, issue.truncated));
    for (const failure of failures) {
      if (failure.formatRaw === undefined) continue;
      const bounded = cap(failure.formatRaw, !!failure.formatTruncated);
      failure.formatRaw = bounded.raw;
      failure.formatTruncated = bounded.truncated;
    }
    if (formatUnmatched)
      Object.assign(
        formatUnmatched,
        cap(formatUnmatched.raw, formatUnmatched.truncated),
      );
    return {
      schemaVersion: "unnc-private-grade-v1",
      items,
      ...(failures.length ? { failures } : {}),
      ...(formatUnmatched ? { formatUnmatched } : {}),
    };
  },
};
