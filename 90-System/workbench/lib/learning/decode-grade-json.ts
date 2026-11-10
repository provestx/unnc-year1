import {
  gradeSchema,
  type LearningSession,
  type ValidatedGrade,
} from "./domain";
import { reviewPlanSchema } from "./review";

const itemKeys = [
  "answerId",
  "questionId",
  "verdict",
  "errorKind",
  "feedback",
  "nextPrompt",
  "report",
  "keyPoints",
  "understanding",
] as const;

export function unwrapJsonStringLayers(raw: string, maxLayers = 2): string {
  let text = raw.replace(/^\uFEFF/u, "").trim();
  for (let i = 0; i < maxLayers; i++) {
    if (text[0] !== '"') return text;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "string") return text;
      text = parsed.replace(/^\uFEFF/u, "").trim();
    } catch {
      return text;
    }
  }
  return text;
}

export function decodeWrappedGradeJson(
  raw: string,
): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  let text = unwrapJsonStringLayers(raw);
  const fence =
    /^\s*```(?:json)?[\t ]*\r?\n([\s\S]*?)\r?\n```[\t ]*\s*$/iu.exec(text);
  if (fence) text = unwrapJsonStringLayers(fence[1]);
  try {
    let parsed: unknown = JSON.parse(text);
    if (typeof parsed === "string")
      parsed = JSON.parse(unwrapJsonStringLayers(parsed));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      (parsed as { schemaVersion?: unknown }).schemaVersion !==
        "unnc-private-grade-v1" ||
      !Array.isArray((parsed as { items?: unknown }).items)
    )
      return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function bindRecoveredItem(entry: unknown, session: LearningSession): unknown {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
  const item = entry as Record<string, unknown>;
  const question = session.source.questions.find(
    (candidate) => candidate.questionId === item.questionId,
  );
  if (!question?.sources.length) return item;
  const projected: Record<string, unknown> = {};
  for (const key of itemKeys)
    if (Object.hasOwn(item, key)) projected[key] = item[key];
  const report = projected.report;
  if (report && typeof report === "object" && !Array.isArray(report)) {
    const record = report as Record<string, unknown>;
    if (
      Object.hasOwn(record, "review") &&
      !reviewPlanSchema.safeParse(record.review).success
    )
      record.review = null;
  }
  projected.sources = structuredClone(question.sources);
  return projected;
}

export function recoverEncodedGradeDisplay(
  session: LearningSession,
): LearningSession {
  const unmatched = session.job?.validatedGrade?.formatUnmatched;
  if (!unmatched || unmatched.truncated) return session;
  const decoded = decodeWrappedGradeJson(unmatched.raw);
  if (!decoded) return session;
  const bound = {
    schemaVersion: "unnc-private-grade-v1" as const,
    items: (decoded.items as unknown[]).map((item) =>
      bindRecoveredItem(item, session),
    ),
  };
  const parsed = gradeSchema.safeParse(bound);
  if (!parsed.success || !parsed.data.items.length) return session;
  const recovered = new Map(
    parsed.data.items.map((item) => [item.answerId, item] as const),
  );
  const answers = session.answers.map((answer) => {
    const item = recovered.get(answer.answerId);
    if (!item || answer.grade || answer.questionId !== item.questionId)
      return answer;
    return { ...answer, grade: item };
  });
  if (answers.every((answer, index) => answer === session.answers[index]))
    return session;
  const remaining = session.job!.validatedGrade!.failures?.filter(
    (failure) => !recovered.has(failure.answerId),
  );
  const leftover =
    parsed.data.items.length < (decoded.items as unknown[]).length;
  const nextGrade: ValidatedGrade = {
    schemaVersion: "unnc-private-grade-v1",
    items: parsed.data.items,
    ...(remaining?.length ? { failures: remaining } : {}),
    ...(leftover ? { formatUnmatched: unmatched } : {}),
  };
  return {
    ...session,
    answers,
    job: {
      ...session.job!,
      validatedGrade: nextGrade,
    },
  };
}
