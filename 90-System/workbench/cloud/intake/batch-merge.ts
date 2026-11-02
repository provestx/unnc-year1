import { aiDraftSchema, type AiDraft } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import { withOptionalRecallWarning } from "../../lib/intake/optional-recall";

// Only call after every child output has been revalidated against its own
// immutable source slice and its recorded output hash. This merger cannot
// turn untrusted model JSON into a validated receipt.
export function mergeValidatedBatchDrafts(drafts: readonly AiDraft[]): AiDraft {
  if (!drafts.length || drafts.length > 5000)
    throw new IntakeError("INVALID_INPUT", 422);
  const checked = drafts.map((draft) => aiDraftSchema.parse(draft));
  const first = checked[0];
  const classification = structuredClone(first.classification);
  const classes = checked.map(({ classification: item }) => [
    item.courseId,
    item.academicYear,
    item.term,
    item.officialWeek,
    item.materialType,
  ]);
  const divergent = classes.some(
    (item) => JSON.stringify(item) !== JSON.stringify(classes[0]),
  );
  if (divergent) classification.confidence = "low";
  let warnings: string[] = [];
  const tasks: AiDraft["tasks"] = [];
  const questions: NonNullable<AiDraft["recallQuestions"]> = [];
  const taskIds = new Set<string>();
  const prompts = new Set<string>();
  let omittedTasks = 0,
    omittedQuestions = 0;
  const fits = (
    nextTasks: AiDraft["tasks"],
    nextQuestions: typeof questions,
  ) => {
    const value = {
      schemaVersion: first.schemaVersion,
      classification,
      tasks: nextTasks,
      warnings,
      recallQuestions: nextQuestions,
    };
    let characters = 0;
    const visit = (item: unknown): void => {
      if (typeof item === "string") characters += item.length;
      else if (Array.isArray(item)) item.forEach(visit);
      else if (item && typeof item === "object")
        Object.values(item).forEach(visit);
    };
    visit(value);
    // Keep space for the explicit disagreement and omitted-items notices.
    return (
      characters <= 47_000 &&
      new TextEncoder().encode(JSON.stringify(value)).length <= 125_000
    );
  };
  for (const draft of checked)
    for (const warning of draft.warnings)
      warnings = withOptionalRecallWarning(warnings, warning);
  for (const draft of checked) {
    for (const task of draft.tasks) {
      const id = task.draftTaskId.toLowerCase();
      if (
        tasks.length === 30 ||
        taskIds.has(id) ||
        !fits([...tasks, task], questions)
      ) {
        omittedTasks++;
        continue;
      }
      taskIds.add(id);
      tasks.push(task);
    }
  }
  // Give later source batches a chance to contribute before consuming the
  // existing eight-question response limit on the first source segment.
  for (let position = 0; position < 8; position++) {
    for (const draft of checked) {
      const question = draft.recallQuestions?.[position];
      if (!question) continue;
      if (
        questions.length === 8 ||
        prompts.has(question.prompt) ||
        !fits(tasks, [...questions, question])
      ) {
        omittedQuestions++;
        continue;
      }
      prompts.add(question.prompt);
      questions.push(question);
    }
  }
  if (divergent)
    warnings = withOptionalRecallWarning(
      warnings,
      "各批资料的分类结果不一致，请人工核对课程和资料类型。",
    );
  if (omittedTasks || omittedQuestions)
    warnings = withOptionalRecallWarning(
      warnings,
      `分批结果中有 ${omittedTasks} 个待办和 ${omittedQuestions} 道练习因重复、数量或输出大小限制未展示，请查看原件。`,
    );
  return aiDraftSchema.parse({
    schemaVersion: first.schemaVersion,
    classification,
    tasks,
    warnings,
    ...(questions.length ? { recallQuestions: questions } : {}),
  });
}

export function mergeValidatedBatchQuestions(
  batches: readonly {
    questions: NonNullable<AiDraft["recallQuestions"]>;
    rejected: number;
  }[],
) {
  if (!batches.length || batches.length > 5000)
    throw new IntakeError("INVALID_INPUT", 422);
  const questions: NonNullable<AiDraft["recallQuestions"]> = [];
  const prompts = new Set<string>();
  let omitted = 0;
  let rejected = 0;
  for (const batch of batches) {
    if (
      !Number.isSafeInteger(batch.rejected) ||
      batch.rejected < 0 ||
      batch.rejected > 63
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const parsed = aiDraftSchema.shape.recallQuestions
      .unwrap()
      .safeParse(batch.questions);
    if (!parsed.success || !parsed.data.length)
      throw new IntakeError("INVALID_INPUT", 422);
    rejected += batch.rejected;
  }
  for (let position = 0; position < 8; position++) {
    for (const batch of batches) {
      const question = batch.questions[position];
      if (!question) continue;
      if (questions.length === 8 || prompts.has(question.prompt)) {
        omitted++;
        continue;
      }
      prompts.add(question.prompt);
      questions.push(question);
    }
  }
  if (!questions.length) throw new IntakeError("UNSAFE_OUTPUT", 422);
  const notice =
    omitted || rejected
      ? `分批结果中有 ${rejected} 道练习因核对或数量限制未保留，另有 ${omitted} 道因重复或数量限制未展示。`
      : undefined;
  return { questions, ...(notice ? { notice } : {}) };
}
