import {
  schedule,
  type Batch,
  type BatchSummary,
  type Question,
  type QuestionIssue,
  type Reading,
} from "../../lib/exams/contract";
import { matchesLayout } from "../../lib/exams/parts";
import { requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import {
  correctionFor,
  inspectChoice,
  questionIssue,
  type ChoiceCorrection,
  type PendingChoices,
} from "./generate";

type Stored = Reading & { pending?: PendingChoices };
type Step = { ordinal: number; output: Stored };
const invalid = (): never => {
  throw new IntakeError("UNSAFE_OUTPUT", 422);
};

// Successful rows are append-only. The original at n remains available if
// a pre-validation paper needs correction. A replacement uses -(n+1) in the
// same owner/batch and the usual pending-only compare-and-swap on writes.
export const replacement = (ordinal: number) => -ordinal - 1;
export function repairSlots(batch: Batch, ordinal: number, step: Stored) {
  const unit = schedule("mock", batch.plan!, batch.count)[ordinal];
  if (!unit || step.pending || step.questions.length !== unit.size)
    return invalid();
  const corrections: ChoiceCorrection[] = [];
  const slots = step.questions.map((q, index) => {
    if (
      !matchesLayout(
        batch.plan!.sections[unit.section],
        q.parts.map((p) => p.marks),
        q.options.length,
      ) ||
      q.parts.some(
        (p) =>
          !p.answer ||
          !p.review ||
          !p.steps?.length ||
          p.steps.reduce((n, s) => n + s.marks, 0) !== p.marks,
      )
    )
      return invalid();
    const { question, reason } = inspectChoice(q);
    if (question) return question;
    corrections.push(correctionFor(batch.plan!, unit, index, q, reason!));
    return null;
  });
  return {
    slots,
    corrections,
    issue: "exam_answer" as const,
    formulae: step.formulae,
  };
}

export function affectedStep(b: Batch, issue: QuestionIssue) {
  const sections = b.plan!.sections;
  const ordinal = schedule("mock", b.plan!, b.count).findIndex((u) => {
    if (u.book !== issue.book) return false;
    const i =
      issue.number -
      1 -
      u.start -
      sections.slice(0, u.section).reduce((n, s) => n + s.count, 0);
    return i >= 0 && i < u.size;
  });
  if (ordinal < 0) return invalid();
  return ordinal;
}

export function papers(db: D1Database, owner: string) {
  async function readBook(batch: Batch, book: number): Promise<Step[]> {
    const result = await db
      .prepare(
        "SELECT s.ordinal,COALESCE(r.output,s.output) AS output FROM exam_steps s " +
          "LEFT JOIN exam_steps r ON r.owner_id=s.owner_id AND r.batch_id=s.batch_id AND r.book=s.book AND r.ordinal=-s.ordinal-1 " +
          "WHERE s.owner_id=? AND s.batch_id=? AND s.book=? AND s.ordinal>=0 ORDER BY s.ordinal",
      )
      .bind(owner, batch.id, book)
      .all<{ ordinal: number; output: string }>();
    return result.results.map(({ ordinal, output }) => ({
      ordinal,
      output: JSON.parse(output),
    }));
  }

  // Hash the complete private edition once, before any per-file redaction.
  // A new key, scoring step, review, source, option or plan changes the same
  // version for every PDF. A partial/misordered book is never an edition.
  async function review(batch: Batch, book: number, current?: Stored) {
    const rows = await readBook(batch, book);
    if (current) {
      const existing = rows.find((s) => s.ordinal === batch.progress);
      if (existing) existing.output = current;
      else rows.push({ ordinal: batch.progress, output: current });
    }
    const expected = schedule("mock", batch.plan!, batch.count).flatMap(
      (u, i) => (u.book === book ? [i] : []),
    );
    if (
      !expected.length ||
      expected.length !== rows.length ||
      rows.some((row, i) => row.ordinal !== expected[i] || row.output.pending)
    )
      return invalid();
    const steps = rows.map((r) => r.output);
    const version = await requestHash({
      batch: batch.id,
      book,
      plan: batch.plan,
      input: batch.input,
      sources: batch.sources,
      steps,
    });
    const saved = batch.questionVersions?.[book - 1];
    if (saved && saved !== version) return invalid();
    const issues: QuestionIssue[] = [];
    if (!saved)
      for (const { ordinal, output } of rows) {
        const { corrections } = repairSlots(batch, ordinal, output);
        issues.push(...corrections.map((c) => c.issue));
      }
    return { steps, version, issues };
  }

  async function legacy(batch: Batch): Promise<Batch> {
    if (
      batch.input.mode !== "mock" ||
      batch.state !== "complete" ||
      (batch.questionVersions?.length === batch.count &&
        batch.questionVersions.every(Boolean))
    )
      return batch;
    const issues: QuestionIssue[] = [];
    const versions: string[] = [];
    for (let book = 1; book <= batch.count; book++) {
      const checked = await review(batch, book);
      versions.push(checked.issues.length ? "" : checked.version);
      issues.push(...checked.issues);
    }
    if (!issues.length) return { ...batch, questionVersions: versions };
    return {
      ...batch,
      questionVersions: versions,
      state: "failed",
      failure: "exam_answer",
      done: issues[0].book - 1,
      progress: affectedStep(batch, issues[0]),
      revising: true,
      missing: "questions",
      questionIssues: issues,
    };
  }

  async function pending(batch: Batch): Promise<PendingChoices | undefined> {
    const row = await db
      .prepare(
        "SELECT output FROM exam_steps WHERE owner_id=? AND batch_id=? AND ordinal=?",
      )
      .bind(
        owner,
        batch.id,
        batch.revising ? replacement(batch.progress) : batch.progress,
      )
      .first<{ output: string }>();
    if (row) {
      const saved = JSON.parse(row.output);
      if (!saved?.pending || saved.blueprintVersion !== batch.blueprintVersion)
        throw new IntakeError("REVISION_CONFLICT", 409);
      return saved.pending as PendingChoices;
    }
    if (!batch.revising) return;
    const book = schedule("mock", batch.plan!, batch.count)[batch.progress]
      ?.book;
    const original = (await readBook(batch, book)).find(
      (r) => r.ordinal === batch.progress,
    );
    if (!original) return invalid();
    return repairSlots(batch, batch.progress, original.output);
  }
  // Older completed mocks predate the edition seal. A history read must
  // not advertise one as ready when opening it would reveal a conflict.
  // Inspect choice rows only, in bounded pages across all selected IDs.
  // Neither answer text nor drafts leave the owner-scoped read.
  async function history(list: BatchSummary[], ids: string[]) {
    if (!ids.length) return list;
    const selected = new Map(list.map((b) => [b.id, b]));
    const cursor = { id: "", ordinal: -1, book: 0, number: 0 };
    for (;;) {
      const page = await db
        .prepare(
          `SELECT batch_id AS id,ordinal,book,json_array_length(output,'$.questions') AS size,
           CASE WHEN json_array_length(output,'$.questions[0].options') > 0
             THEN json_extract(output,'$.questions') END AS choices
         FROM exam_steps WHERE owner_id=? AND batch_id IN (SELECT value FROM json_each(?))
           AND ordinal>=0 AND (batch_id,ordinal)>(?,?)
         ORDER BY batch_id,ordinal LIMIT 64`,
        )
        .bind(owner, JSON.stringify(ids), cursor.id, cursor.ordinal)
        .all<{
          id: string;
          ordinal: number;
          book: number;
          size: number;
          choices: string | null;
        }>();
      for (const { id, ordinal, book, size, choices } of page.results) {
        if (cursor.id !== id || cursor.book !== book) cursor.number = 0;
        Object.assign(cursor, { id, ordinal, book });
        const summary = selected.get(id)!;
        const questions: Question[] = choices ? JSON.parse(choices) : [];
        for (const [index, q] of questions.entries()) {
          const { reason } = inspectChoice(q);
          if (!reason) continue;
          summary.state = "failed";
          summary.done = Math.min(summary.done, book - 1);
          (summary.questionIssues ??= []).push(
            questionIssue(book, cursor.number + index + 1, q, reason),
          );
        }
        cursor.number += size;
      }
      if (page.results.length < 64) return list;
    }
  }
  return { review, legacy, pending, history };
}
