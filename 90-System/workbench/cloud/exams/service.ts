import type { z } from "zod";
import { withLiveIdentityRead } from "../access/inflight-read";
import { assertMaintenanceOpen } from "../access/release-maintenance";
import { account, requestHash } from "../../lib/intake/primitives";
import { IntakeError } from "../../lib/intake/errors";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  schedule,
  type readExam,
  type ScanExam,
  type writeExam,
  type Batch,
  type BatchSummary,
  type Reading,
  type ExamProblem,
} from "../../lib/exams/contract";
import type { AccessIdentityPort } from "../access/identity";
import {
  executeExam,
  legacyTextFailure,
  mayRetry,
  settledExamFailure,
  type ExamEnvironment,
} from "./model";
import { blockingCategory, examIssue } from "./output";
import { affectedStep, papers, replacement } from "./paper";
import { draftCalculation } from "./choice-proof";
import {
  examReasons,
  type ExamIssue,
} from "../../lib/model-output-diagnostics";
import { collect, preview } from "./sources";
import { coverage, scanPages, type ExamOcr } from "./ocr";
import {
  generation,
  project,
  validatePlan,
  type PendingChoices,
} from "./generate";

const missing = (): never => {
  throw new IntakeError("NOT_FOUND", 404);
};
const invalid = (): never => {
  throw new IntakeError("INVALID_INPUT", 422);
};
const conflict = (): never => {
  throw new IntakeError("REVISION_CONFLICT", 409);
};
const revision = () => crypto.randomUUID();

export function examService(
  env: ExamEnvironment,
  identity: AccessIdentityPort,
  ocr?: ExamOcr,
) {
  const db = env.DB;
  function session(actor: TrustedPrincipal) {
    const owner = account(actor);
    const paper = papers(db, owner);
    async function checks() {
      await identity.revalidate(actor, "own:learning:grade");
      const guards = await identity.transactionChecks(actor);
      return {
        sql: guards.map((g) => "(" + g.sql + ")=1").join(" AND "),
        args: guards.flatMap((g) => g.bindings),
      };
    }
    async function find(id: string): Promise<Batch | null> {
      const row = await db
        .prepare(
          "SELECT payload FROM exam_batches WHERE owner_id=? AND batch_id=?",
        )
        .bind(owner, id)
        .first<{ payload: string }>();
      return row ? JSON.parse(row.payload) : null;
    }
    async function load(id: string): Promise<Batch> {
      const b = (await find(id)) ?? missing();
      // Recheck the same proof on read and on retry. Reading a historic
      // rejection never writes a batch or queues a generation.
      return (await legacyTextFailure(db, actor, b))
        ? { ...b, failure: "invalid" }
        : paper.legacy(b);
    }
    async function change(
      b: Batch,
      patch: Partial<Batch>,
      step?: { book: number; output: Reading & { pending?: PendingChoices } },
    ) {
      const next = { ...b, ...patch, revision: revision() };
      const guard = await checks();
      // The CAS must not move progress past someone else's completed row,
      // nor consume slots saved against a different confirmed blueprint.
      const ordinal = b.revising ? replacement(b.progress) : b.progress;
      const available = step
        ? ` AND NOT EXISTS (
        SELECT 1 FROM exam_steps WHERE owner_id=? AND batch_id=? AND ordinal=?
        AND (book<>? OR json_type(output,'$.pending') IS NOT 'object'
          OR json_extract(output,'$.blueprintVersion') IS NOT ?))`
        : "";
      const update = db
        .prepare(
          `UPDATE exam_batches SET payload=?,revision=? WHERE owner_id=? AND batch_id=? AND revision=? AND ${guard.sql}${available}`,
        )
        .bind(
          JSON.stringify(next),
          next.revision,
          owner,
          b.id,
          b.revision,
          ...guard.args,
          ...(step
            ? [owner, b.id, ordinal, step.book, b.blueprintVersion ?? null]
            : []),
        );
      // A fresh nonce binds step insertion to this exact successful CAS.
      const result = await db.batch([
        update,
        ...(step
          ? [
              db
                .prepare(
                  `INSERT INTO exam_steps(owner_id,batch_id,ordinal,book,output)
       SELECT owner_id,batch_id,?,?,? FROM exam_batches WHERE owner_id=? AND batch_id=? AND revision=?
       ON CONFLICT(owner_id,batch_id,ordinal) DO UPDATE SET output=excluded.output
       WHERE exam_steps.book=excluded.book AND json_type(exam_steps.output,'$.pending')='object' `,
                )
                .bind(
                  ordinal,
                  step.book,
                  // Keep a released projection byte-for-byte identical to the
                  // reviewed output. Its attempt ledger already pins the plan,
                  // ordinal and positions. Only pending rows need a write guard.
                  JSON.stringify(
                    step.output.pending
                      ? { ...step.output, blueprintVersion: b.blueprintVersion }
                      : step.output,
                  ),
                  owner,
                  b.id,
                  next.revision,
                ),
            ]
          : []),
      ]);
      if (result[0].meta.changes !== 1) return load(b.id);
      return next;
    }
    async function advance(b: Batch, recover: boolean): Promise<Batch> {
      if (!recover) {
        const attempt = {
          id: revision(),
          operation: revision(),
          since: Date.now(),
          // A captured v1 reply must be read under its original template.
          ...(b.input.mode === "notes" && b.plan ? { guide: 2 as const } : {}),
        };
        b = await change(b, {
          state: "running",
          attempt,
          failure: undefined,
          checkpoint: {
            remaining: b.checkpoint?.remaining,
            attempts: (b.checkpoint?.attempts ?? 0) + 1,
          },
        });
        if (b.attempt?.id !== attempt.id) return b;
      }
      const problems: ExamProblem[] = [];
      // One follow-up at this ordinal. Only an acknowledged, settled result
      // authorizes it. A recovery read or a translation must never re-send.
      function repair(issue: ExamIssue): Partial<Batch> {
        const checkpoint = b.checkpoint && { ...b.checkpoint, problems };
        return !recover && b.plan && !b.repair && !b.translating
          ? {
              checkpoint,
              state: "queued",
              repair: issue,
              attempt: undefined,
              failure: undefined,
            }
          : { state: "failed", failure: issue, attempt: undefined, checkpoint };
      }
      const authorize = async () => {
        await collect(db, owner, b.input, b.sources);
        await withLiveIdentityRead(async () => {
          await assertMaintenanceOpen(db);
          const fresh = await identity.revalidate(actor, "own:learning:grade");
          if (
            actor.kind !== "account" ||
            fresh.grantRevision !== actor.grantRevision
          )
            throw new IntakeError("FORBIDDEN", 403);
        });
      };
      const active = async () => {
        await authorize();
        if ((await load(b.id)).revision !== b.revision) conflict();
      };
      try {
        const { pages } = await collect(db, owner, b.input, b.sources);
        const rows = await db
          .prepare(
            `SELECT json_extract(q.value,'$.stem') AS stem,json_extract(p.value,'$.ask') AS ask
         FROM exam_steps s,json_each(s.output,'$.questions') q,json_each(q.value,'$.parts') p
         WHERE owner_id=? AND batch_id=? AND ordinal>=0 AND ordinal<? ORDER BY ordinal,q.key,p.key`,
          )
          .bind(owner, b.id, b.progress)
          .all<{ stem: string; ask: string }>();
        const partial = b.plan ? await paper.pending(b) : undefined;
        const work = generation(
          b,
          pages,
          rows.results.map((q) => q.stem + " " + q.ask),
          partial,
          (problem) => {
            if (
              !problems.some(
                (p) => p.slot === problem.slot && p.field === problem.field,
              )
            )
              problems.push(problem);
          },
        );
        const output = await executeExam(
          env,
          actor,
          b,
          work,
          authorize,
          active,
          recover,
          (lastTokens) => {
            if (b.checkpoint) b.checkpoint = { ...b.checkpoint, lastTokens };
          },
        );
        // A stopped request may still need to finish accounting. Its capture
        // can never create a new document or re-open the stopped batch.
        if (b.state === "cancelled")
          return await change(b, { attempt: undefined });
        await active();
        if (!work.unit && output.plan)
          return await change(b, {
            state: "confirm",
            plan: output.plan,
            checkpoint: undefined,
            evidence: output.evidence,
            attempt: undefined,
          });
        if (!work.unit || !output.questions) return invalid();
        const remaining = b.revising
          ? (b.questionIssues?.filter(
              (issue) => affectedStep(b, issue) > b.progress,
            ) ?? [])
          : [];
        if (output.pending) {
          if ("language" in output.pending) {
            return await change(
              b,
              {
                state: "queued",
                translating: true,
                checkpoint: undefined,
                missing: undefined,
                repair: undefined,
                attempt: undefined,
              },
              { book: work.unit.book, output },
            );
          }
          if (b.checkpoint && b.input.mode === "mock") {
            const remaining = output.pending.slots.flatMap((q, i) =>
              q ? [] : [i],
            );
            b.checkpoint = { ...b.checkpoint, remaining };
            // A spare candidate may have filled an earlier gap.
            for (let i = problems.length - 1; i >= 0; i--) {
              const slot = problems[i].slot;
              if (slot !== undefined && !remaining.includes(slot))
                problems.splice(i, 1);
            }
          }
          // Atomically checkpoint only validated content. The public batch
          // gets a scope and reason, never a question, answer or draft.
          const issues = [
            ...(output.pending.corrections?.map((c) => c.issue) ?? []),
            ...remaining,
          ];
          return await change(
            b,
            {
              ...repair(output.pending.issue ?? "exam_schema"),
              questionIssues: issues.length ? issues : undefined,
              missing:
                b.input.mode === "notes" && !output.pending.chapter
                  ? "chapter"
                  : "questions",
            },
            { book: work.unit.book, output },
          );
        }
        // Historical correction skips every unaffected ordinal, including
        // later books. The first good release never reopens a completed row.
        const progress = b.revising
          ? remaining.length
            ? affectedStep(b, remaining[0])
            : b.total
          : b.progress + 1;
        const next = schedule(b.input.mode, b.plan!, b.count)[progress];
        let versions = b.questionVersions;
        if (b.input.mode === "mock" && next?.book !== work.unit.book) {
          const release = await paper.review(b, work.unit.book, output);
          if (release.issues.length)
            throw new IntakeError("UNSAFE_OUTPUT", 422);
          versions = [...(versions ?? [])];
          versions[work.unit.book - 1] = release.version;
        }
        return await change(
          b,
          {
            state: next ? "queued" : "complete",
            checkpoint: undefined,
            progress,
            questionVersions: versions,
            questionIssues: remaining.length ? remaining : undefined,
            revising: remaining.length ? true : undefined,
            repair: remaining.length ? "exam_answer" : undefined,
            missing: undefined,
            translating: undefined,
            done: next ? next.book - 1 : b.count,
            ...(b.formulaBooks &&
            "formulae" in output &&
            output.formulae?.length &&
            !b.formulaBooks.includes(work.unit.book)
              ? { formulaBooks: [...b.formulaBooks, work.unit.book] }
              : {}),
            attempt: undefined,
          },
          { book: work.unit.book, output },
        );
      } catch (err) {
        const latest = await load(b.id);
        if (latest.revision !== b.revision) {
          if (
            b.state !== "cancelled" &&
            latest.state === "cancelled" &&
            latest.attempt?.id === b.attempt?.id
          )
            return advance(latest, true);
          return latest;
        }
        const code = err instanceof Error && "code" in err ? err.code : null;
        const issue = code === "UNSAFE_OUTPUT" ? examIssue(err) : undefined;
        const failure =
          code === "UNSAFE_OUTPUT"
            ? (issue ?? "response")
            : code === "SOURCE_UNAVAILABLE" || code === "NO_PAGE_TEXT"
              ? "source"
              : code === "USAGE_LIMIT"
                ? "quota"
                : "service";
        const safe = await mayRetry(db, owner, b, err, recover);
        if (b.state === "cancelled")
          return safe ? change(b, { attempt: undefined }) : b;
        if (issue && issue !== "blocked" && settledExamFailure(err))
          return change(b, repair(issue));
        return change(b, {
          state: safe ? "failed" : "uncertain",
          failure,
          // Current rejections are terminal. Retain the original attempt
          // for capture-only recovery when acknowledgement is uncertain.
          ...(safe && failure === "blocked"
            ? {
                attempt: undefined,
                checkpoint: b.checkpoint && {
                  ...b.checkpoint,
                  block: blockingCategory(err),
                },
              }
            : {}),
        });
      }
    }
    async function write(cmd: z.infer<typeof writeExam>) {
      if (cmd.action === "create") {
        const { input, id } = cmd;
        if (!(await find(id))) {
          const { sources } = await collect(db, owner, input);
          const batch: Batch = {
            id,
            input,
            sources,
            revision: revision(),
            created: Date.now(),
            state: "queued",
            done: 0,
            count: 0,
            progress: 0,
            total: 0,
          };
          const guard = await checks();
          await db
            .prepare(
              `INSERT INTO exam_batches(owner_id,batch_id,course_id,created_at,revision,payload)
           SELECT ?,?,?,?,?,? WHERE ${guard.sql} ON CONFLICT(owner_id,batch_id) DO NOTHING`,
            )
            .bind(
              owner,
              id,
              input.courseId,
              batch.created,
              batch.revision,
              JSON.stringify(batch),
              ...guard.args,
            )
            .run();
        }
        const found = await load(id);
        if ((await requestHash(found.input)) !== (await requestHash(input)))
          throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
        return found;
      }
      const b = await load(cmd.id);
      // Stop follows this owner-bound batch across a racing step completion.
      // No terminal state can be reopened. Generation always requires an exact CAS.
      if (cmd.action === "cancel") {
        let current = b;
        for (let i = 0; i < 4; i++) {
          if (["complete", "cancelled"].includes(current.state)) return current;
          current = await change(current, {
            state: "cancelled",
            failure: undefined,
            attempt: current.state === "failed" ? undefined : current.attempt,
          });
        }
        if (["complete", "cancelled"].includes(current.state)) return current;
        return conflict();
      }
      if (b.revision !== cmd.revision) return b;
      if (cmd.action === "confirm" && b.state === "confirm") {
        validatePlan(cmd.plan, b.input.mode, true);
        await collect(db, owner, b.input, b.sources);
        const count =
          b.input.mode === "notes" ? cmd.plan.topics.length : cmd.count;
        const total = schedule(b.input.mode, cmd.plan, count).length;
        return change(b, {
          state: "queued",
          plan: cmd.plan,
          blueprintVersion: revision(),
          count,
          total,
          ...(b.input.mode === "mock" ? { formulaBooks: [] } : {}),
        });
      }
      if (cmd.action === "retry" && b.state === "failed") {
        if (b.failure === "source" || b.failure === "blocked")
          return conflict();
        await collect(db, owner, b.input, b.sources);
        // Pre-upgrade failures only recorded "invalid". Continue from the
        // same pinned sources and ordinal. Do not regenerate the plan.
        const reason =
          b.failure === "invalid"
            ? "exam_schema"
            : examReasons.find((r) => r === b.failure);
        return change(b, {
          state: "queued",
          attempt: undefined,
          repair: b.plan && !b.translating ? (reason ?? b.repair) : undefined,
          failure: undefined,
        });
      }
      if (cmd.action === "advance" && b.state === "queued")
        return advance(b, false);
      if (
        cmd.action === "recover" &&
        (b.state === "uncertain" ||
          (b.state === "cancelled" && b.attempt) ||
          (b.state === "running" &&
            b.attempt &&
            Date.now() - b.attempt.since > 150000))
      )
        return advance(b, true);
      return conflict();
    }
    async function read(q: z.infer<typeof readExam>) {
      if (q.courseId) {
        if (q.coverage)
          return {
            coverage: await coverage(
              db,
              owner,
              q.courseId,
              q.coverage,
              q.from,
              q.to,
            ),
          };
        if (q.preview)
          return {
            preview: await preview(db, owner, q.courseId, q.preview, q.page),
          };
        const result = await db
          .prepare(
            `SELECT batch_id AS id,created_at AS created,json_extract(payload,'$.input.mode') AS mode,
         (SELECT json_group_array(json_extract(value,'$.title')) FROM json_each(payload,'$.sources')) AS titles,
         json_extract(payload,'$.questionIssues') AS issues,
         json_array_length(payload,'$.questionVersions') AS sealed,
         json_extract(payload,'$.state') AS state,json_extract(payload,'$.count') AS count,json_extract(payload,'$.done') AS done
         FROM exam_batches WHERE owner_id=? AND course_id=? ORDER BY created_at DESC LIMIT 100`,
          )
          .bind(owner, q.courseId)
          .all<
            Omit<BatchSummary, "titles"> & {
              titles: string;
              issues?: string;
              sealed?: number;
            }
          >();
        const legacy: string[] = [];
        const list = result.results.map(({ issues, sealed, ...b }) => {
          if (b.mode === "mock" && b.state === "complete" && sealed !== b.count)
            legacy.push(b.id);
          return {
            ...b,
            ...(issues ? { questionIssues: JSON.parse(issues) } : {}),
            titles: JSON.parse(b.titles),
          };
        });
        return { list: await paper.history(list, legacy) };
      }
      const batch = await load(q.id!);
      if (q.revision && q.revision !== batch.revision) return conflict();
      await collect(db, owner, batch.input, batch.sources);
      if (q.draft) {
        if (!batch.questionIssues?.some((i) => i.number === q.draft))
          return missing();
        const saved = await paper.pending(batch);
        const item = saved?.corrections?.find(
          (r) => r.issue.number === q.draft,
        );
        if (!item) return missing();
        return {
          draft: {
            issue: item.issue,
            question: item.draft,
            calculation: draftCalculation(item.draft),
          },
        };
      }
      if (!q.book || !q.part) return { batch };
      if (
        q.book > batch.done ||
        (["notes", "index"].includes(q.part) && batch.input.mode !== "notes") ||
        (["review", "formula", "sheet"].includes(q.part) &&
          batch.input.mode !== "mock")
      )
        return missing();
      if (batch.input.mode === "mock") {
        const checked = await paper.review(batch, q.book);
        if (checked.issues.length) return missing();
        return {
          reading: {
            ...project(checked.steps, q.part),
            questionVersion: checked.version,
          },
        };
      }
      const rows = await db
        .prepare(
          q.part === "index"
            ? "SELECT output FROM exam_steps WHERE owner_id=? AND batch_id=? AND book<=? ORDER BY ordinal"
            : "SELECT output FROM exam_steps WHERE owner_id=? AND batch_id=? AND book=? ORDER BY ordinal",
        )
        .bind(owner, batch.id, q.part === "index" ? batch.done : q.book)
        .all<{ output: string }>();
      if (!rows.results.length) return missing();
      return {
        reading: project(
          rows.results.map((row) => JSON.parse(row.output)),
          q.part,
          batch.plan?.language,
        ),
      };
    }
    return {
      read,
      async scan(cmd: ScanExam, signal: AbortSignal) {
        const guard = () =>
          withLiveIdentityRead(async () => {
            await assertMaintenanceOpen(db);
            await identity.revalidate(actor, "own:uploads:write", signal);
            return checks();
          });
        return scanPages(db, owner, cmd, ocr, guard, signal);
      },
      async write(cmd: z.infer<typeof writeExam>) {
        const b = await write(cmd);
        if (b.evidence) await collect(db, owner, b.input, b.sources);
        return b;
      },
    };
  }
  return session;
}
export type ExamService = ReturnType<typeof examService>;
