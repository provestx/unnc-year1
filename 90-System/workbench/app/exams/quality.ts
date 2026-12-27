import {
  schedule,
  type Batch,
  type BatchSummary,
  type Reading,
} from "../../lib/exams/contract";

// Diagnostic fields were added after the original exam records. Read
// them only when provided by the server. "complete" alone is not a check.
export type { QuestionIssue } from "../../lib/exams/contract";
export function currentStep(batch: Batch) {
  const { plan, progress, count, input } = batch;
  if (!plan) return;
  const unit = schedule(input.mode, plan, count)[progress];
  if (!unit) return;
  const first =
    unit.start +
    1 +
    plan.sections
      .slice(0, unit.section)
      .reduce((n, section) => n + section.count, 0);
  const remaining =
    !batch.translating && input.mode === "mock"
      ? checkpoint(batch)?.remaining
      : undefined;
  return {
    ...unit,
    first,
    type: plan.sections[unit.section]?.type,
    pending: remaining?.map((i) => i + first),
    saved: first - 1 + (remaining ? unit.size - remaining.length : 0),
  };
}
export function checkpoint(batch: Batch) {
  return batch.checkpoint;
}
export function problems(batch: Batch | BatchSummary) {
  return batch.questionIssues ?? [];
}
export function version(batch: Batch, book: number) {
  return batch.questionVersions?.[book - 1];
}
export function practiceReady(batch: Batch) {
  return (
    batch.input.mode === "mock" &&
    batch.state === "complete" &&
    batch.done > 0 &&
    batch.count === batch.done &&
    !problems(batch).length &&
    Array.from({ length: batch.done }, (_, i) => version(batch, i + 1)).every(
      Boolean,
    )
  );
}
export function availableFiles(batch: Batch) {
  const done = problems(batch).reduce(
    (prior, issue) => Math.min(prior, issue.book - 1),
    batch.done,
  );
  return done === batch.done ? batch : { ...batch, done: Math.max(0, done) };
}
export function correctionLabel(batch: Batch) {
  const issues = problems(batch);
  if (!issues.length) return "";
  if (issues.length > 1) return "修正 " + issues.length + " 道题";
  // A new incomplete group may contain additional unfilled slots. Only
  // stored historical revisions promise to skip every unaffected group.
  const single = batch.revising;
  return (
    (single ? "只重做" : "修正") +
    "第 " +
    issues[0].number +
    " 题" +
    (batch.progress + 1 < batch.total && !single ? "并继续" : "")
  );
}
export class EditionChanged extends Error {
  constructor() {
    super("试卷已更新或仍有题目需修正，请重新打开考试记录。");
  }
}
export function checkReading(batch: Batch, book: number, reading: Reading) {
  if (batch.input.mode !== "mock") return;
  const expected = version(batch, book);
  const actual = reading.questionVersion;
  if (
    problems(batch).some((q) => q.book === book) ||
    (expected && expected !== actual)
  )
    throw new EditionChanged();
}
export function checkDelivery(batch: Batch, latest: Batch, book: number) {
  if (
    latest.id !== batch.id ||
    latest.input.courseId !== batch.input.courseId ||
    latest.input.mode !== batch.input.mode ||
    availableFiles(latest).done < book ||
    version(batch, book) !== version(latest, book) ||
    (batch.state === "complete" && batch.revision !== latest.revision)
  )
    throw new EditionChanged();
}
