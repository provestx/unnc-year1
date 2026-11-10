import { z } from "zod";
import { uuid } from "../stage2-contracts";

export const masteryTaskKeys = [
  "understand",
  "check",
  "followup",
  "review",
  "recall",
  "questions",
] as const;
export type MasteryTaskKey = (typeof masteryTaskKeys)[number];

export const masteryCellStatus = [
  "overdue",
  "today",
  "future",
  "done",
  "idle",
] as const;
export type MasteryCellStatus = (typeof masteryCellStatus)[number];

export const masterySourceReady = [
  "questions",
  "page_text",
  "empty_questions",
  "none",
] as const;

const instant = z.string().datetime({ offset: true });

export const dashboardAnswerFactSchema = z
  .object({
    ownerId: uuid,
    materialVersionId: uuid,
    sessionId: uuid,
    mode: z.enum(["recall", "drill", "understanding"]),
    review: z.boolean(),
    answerId: uuid,
    questionId: z.string().min(1).max(120),
    savedAt: instant,
    kind: z.enum(["text", "dont_know"]).nullable(),
    hasText: z.boolean(),
    verdict: z.enum(["correct", "partial", "incorrect"]).nullable(),
    reviewGeneratedAt: instant.nullable(),
    reviewAfterDays: z.number().int().min(1).max(30).nullable(),
  })
  .strict();
export type DashboardAnswerFact = z.infer<typeof dashboardAnswerFactSchema>;

export const dashboardMaterialInputSchema = z
  .object({
    materialVersionId: uuid,
    title: z.string().min(1).max(200),
    courseId: uuid.nullable(),
    sourceReady: z.enum(masterySourceReady).nullable(),
    questionCount: z.number().int().min(0).max(100).nullable(),
  })
  .strict();
export type DashboardMaterialInput = z.infer<
  typeof dashboardMaterialInputSchema
>;

export const masteryTaskCellSchema = z
  .object({
    key: z.enum(masteryTaskKeys),
    nextDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    overdue: z.boolean(),
    attemptCount: z.number().int().min(0),
    questionCount: z.number().int().min(0).nullable(),
    correct: z.number().int().min(0),
    wrong: z.number().int().min(0),
    unknown: z.number().int().min(0),
    accuracy: z.number().int().min(0).max(100).nullable(),
    lastAnsweredAt: instant.nullable(),
    status: z.enum(masteryCellStatus),
    sessionId: uuid.nullable(),
  })
  .strict();
export type MasteryTaskCell = z.infer<typeof masteryTaskCellSchema>;

export const masteryMaterialRowSchema = z
  .object({
    materialVersionId: uuid,
    title: z.string().max(200),
    courseId: uuid.nullable(),
    sourceReady: z.enum(masterySourceReady).nullable(),
    cells: z.array(masteryTaskCellSchema).length(6),
  })
  .strict();

export const masteryOverviewSchema = z
  .object({
    overdueTaskCount: z.number().int().min(0),
    overallAccuracy: z.number().int().min(0).max(100).nullable(),
    notStartedMaterialCount: z.number().int().min(0),
    materialCount: z.number().int().min(0),
    dueTodayCount: z.number().int().min(0),
  })
  .strict();

export const masteryDashboardSchema = z
  .object({
    overview: masteryOverviewSchema,
    materials: z.array(masteryMaterialRowSchema).max(100),
    factsLimited: z.boolean(),
    materialsLimited: z.boolean(),
    updatedAt: z.string(),
    today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .strict();
export type MasteryDashboard = z.infer<typeof masteryDashboardSchema>;

export function beijingDay(iso: string): string {
  return new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 10);
}

export function parseReviewAfterDays(raw: unknown): number | null {
  if (!Array.isArray(raw)) return null;
  const days = raw.flatMap((item) => {
    if (!item || typeof item !== "object" || !("afterDays" in item)) return [];
    const value = item.afterDays;
    return Number.isInteger(value) && value >= 1 && value <= 30 ? [value] : [];
  });
  return days.length ? Math.min(...days) : null;
}

function isAttempt(fact: DashboardAnswerFact): boolean {
  return fact.kind === "dont_know" || fact.hasText || Boolean(fact.verdict);
}

function countsOf(facts: readonly DashboardAnswerFact[]) {
  let correct = 0;
  let wrong = 0;
  let unknown = 0;
  let lastAnsweredAt: string | null = null;
  let sessionId: string | null = null;
  let lastSessionAt = "";
  const questions = new Set<string>();
  let attemptCount = 0;
  for (const fact of facts) {
    if (!isAttempt(fact)) continue;
    attemptCount += 1;
    questions.add(fact.questionId);
    if (fact.kind === "dont_know") unknown += 1;
    else if (fact.verdict === "correct") correct += 1;
    else if (fact.verdict === "partial" || fact.verdict === "incorrect")
      wrong += 1;
    if (!lastAnsweredAt || fact.savedAt > lastAnsweredAt)
      lastAnsweredAt = fact.savedAt;
    if (!lastSessionAt || fact.savedAt > lastSessionAt) {
      lastSessionAt = fact.savedAt;
      sessionId = fact.sessionId;
    }
  }
  const graded = correct + wrong;
  return {
    attemptCount,
    questionCount: questions.size,
    correct,
    wrong,
    unknown,
    accuracy: graded === 0 ? null : Math.round((100 * correct) / graded),
    lastAnsweredAt,
    sessionId,
  };
}

function nextReviewDate(facts: readonly DashboardAnswerFact[]): string | null {
  const dates: string[] = [];
  for (const fact of facts) {
    if (!fact.reviewGeneratedAt || fact.reviewAfterDays == null) continue;
    const local = new Date(Date.parse(fact.reviewGeneratedAt) + 8 * 3600000);
    local.setUTCDate(local.getUTCDate() + fact.reviewAfterDays);
    dates.push(local.toISOString().slice(0, 10));
  }
  dates.sort();
  return dates[0] ?? null;
}

function cellStatus(input: {
  nextDate: string | null;
  overdue: boolean;
  attemptCount: number;
  today: string;
  done: boolean;
  completeOnly?: boolean;
}): MasteryCellStatus {
  if (input.nextDate) {
    if (input.overdue || input.nextDate < input.today) return "overdue";
    if (input.nextDate === input.today) return "today";
    return "future";
  }
  if (input.done) return "done";
  if (!input.completeOnly && input.attemptCount > 0) return "done";
  return "idle";
}

function taskCell(
  key: MasteryTaskKey,
  facts: readonly DashboardAnswerFact[],
  today: string,
  extras: {
    questionCount?: number | null;
    nextDate?: string | null;
    done?: boolean;
    completeOnly?: boolean;
    attemptCount?: number;
    accuracy?: number | null;
  } = {},
): MasteryTaskCell {
  const stats = countsOf(facts);
  const nextDate = extras.nextDate ?? null;
  const overdue = Boolean(nextDate && nextDate < today);
  const attemptCount = extras.attemptCount ?? stats.attemptCount;
  return {
    key,
    nextDate,
    overdue,
    attemptCount,
    questionCount:
      extras.questionCount === undefined
        ? stats.questionCount
        : extras.questionCount,
    correct: stats.correct,
    wrong: stats.wrong,
    unknown: stats.unknown,
    accuracy: extras.accuracy === undefined ? stats.accuracy : extras.accuracy,
    lastAnsweredAt: stats.lastAnsweredAt,
    status: cellStatus({
      nextDate,
      overdue,
      attemptCount,
      today,
      done: Boolean(extras.done),
      completeOnly: extras.completeOnly,
    }),
    sessionId: stats.sessionId,
  };
}

export function projectMasteryDashboard(input: {
  ownerId: string;
  materials: readonly DashboardMaterialInput[];
  facts: readonly DashboardAnswerFact[];
  factsLimited: boolean;
  materialsLimited: boolean;
  updatedAt: string;
}): MasteryDashboard {
  const today = beijingDay(input.updatedAt);
  const byMaterial = new Map<string, DashboardAnswerFact[]>();
  for (const fact of input.facts) {
    if (fact.ownerId !== input.ownerId) continue;
    const rows = byMaterial.get(fact.materialVersionId) ?? [];
    rows.push(fact);
    byMaterial.set(fact.materialVersionId, rows);
  }
  const materials = input.materials.slice(0, 100).map((material) => {
    const rows = byMaterial.get(material.materialVersionId) ?? [];
    const understand = rows.filter((row) => row.mode === "understanding");
    const followup = rows.filter((row) => row.mode === "drill");
    const review = rows.filter((row) => row.review && row.mode === "recall");
    const recall = rows.filter((row) => !row.review && row.mode === "recall");
    const reviewSchedule = rows.filter(
      (row) => row.mode !== "drill" && row.mode !== "understanding",
    );
    const coveredQuestions = new Set(
      rows
        .filter(
          (row) =>
            row.mode !== "drill" &&
            row.mode !== "understanding" &&
            isAttempt(row),
        )
        .map((row) => row.questionId),
    );
    const coveredCount = coveredQuestions.size;
    const bank = material.questionCount;
    const cells = [
      taskCell("understand", understand, today),
      taskCell("check", [], today, {
        questionCount: bank,
        attemptCount: coveredCount,
        accuracy: null,
        completeOnly: true,
        done: bank != null && bank > 0 && coveredCount >= bank,
      }),
      taskCell("followup", followup, today),
      taskCell("review", review, today, {
        nextDate: nextReviewDate(reviewSchedule),
      }),
      taskCell("recall", recall, today),
      taskCell("questions", [], today, {
        questionCount: bank,
        done: material.sourceReady === "questions",
        nextDate: null,
      }),
    ];
    if (
      material.sourceReady === "page_text" ||
      material.sourceReady === "none" ||
      material.sourceReady === "empty_questions"
    )
      cells[5] = { ...cells[5], status: "idle", overdue: false };
    return {
      materialVersionId: material.materialVersionId,
      title: material.title.slice(0, 200),
      courseId: material.courseId,
      sourceReady: material.sourceReady,
      cells,
    };
  });
  let overdueTaskCount = 0;
  let dueTodayCount = 0;
  let notStartedMaterialCount = 0;
  for (const row of materials) {
    const practiced = row.cells.some(
      (cell) => cell.key !== "questions" && cell.attemptCount > 0,
    );
    if (!practiced) notStartedMaterialCount += 1;
    for (const cell of row.cells) {
      if (cell.status === "overdue") overdueTaskCount += 1;
      if (cell.status === "today") dueTodayCount += 1;
    }
  }
  let overallCorrect = 0;
  let overallGraded = 0;
  for (const fact of input.facts) {
    if (fact.ownerId !== input.ownerId) continue;
    if (fact.kind === "dont_know" || !fact.verdict) continue;
    overallGraded += 1;
    if (fact.verdict === "correct") overallCorrect += 1;
  }
  return masteryDashboardSchema.parse({
    overview: {
      overdueTaskCount,
      overallAccuracy:
        overallGraded === 0
          ? null
          : Math.round((100 * overallCorrect) / overallGraded),
      notStartedMaterialCount,
      materialCount: materials.length,
      dueTodayCount,
    },
    materials,
    factsLimited: input.factsLimited,
    materialsLimited: input.materialsLimited,
    updatedAt: input.updatedAt,
    today,
  });
}
