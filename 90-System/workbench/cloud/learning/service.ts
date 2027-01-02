import { sameReviewQuestion, type ReviewTaskLink } from "../review-task-link";
import { prepareReviewTaskCompletion } from "../site-tasks";
import {
  understandingHasExcerpt,
  understandingFollowup,
  unpackUnderstandingFollowup,
  type UnderstandingContext,
} from "../../lib/learning/understanding";
import {
  hasConfirmedGrade,
  latestAnswers,
} from "../../lib/learning/completion";
import { shortReviewReason } from "../../lib/learning/short-review";
import { learningEvidence } from "../../lib/learning/evidence";
import type { OwnedMaterial } from "../../lib/materials/display";
import type { CourseMonitoring } from "../../lib/learning/monitor";
import {
  projectMasteryDashboard,
  type MasteryDashboard,
} from "../../lib/learning/dashboard";
import { reviewTime } from "../../lib/learning/review";
import { reviewOperationId } from "../../lib/learning/review-identity";
import { taskDuePresentation } from "../../lib/task-due-time.mjs";
import {
  orderReviewQueue,
  projectReview,
  reviewKindFromReason,
  type ReviewEvidenceEvent,
} from "../../lib/learning/review-scheduler.mjs";
import { timeLearning } from "./timing";
import { withLiveIdentityRead } from "../access/inflight-read";
import { z } from "zod";
import {
  uuid,
  type TrustedPrincipal,
  type LearningSourceSnapshot,
} from "../../lib/stage2-contracts";
import { account, canonical, requestHash } from "../../lib/intake/primitives";
import {
  openSchema,
  initialSetSchema,
  saveSchema,
  gradeRequestSchema,
  mutationSchema,
  followupCursorSchema,
  followupHistoryCursorSchema,
  archiveBlockedByGrade,
  sameAnswersAsUncertainJob,
  isGuidedUnknownAnswer,
  LearningError,
  type LearningSession,
  type SqlCheck,
  type Receipt,
  type VerifiedSource,
  type FollowupCandidate,
  type FollowupCheck,
  type FollowupCursor,
  type FollowupHistoryCursor,
  type GuidedContext,
  type LearningHistorySummary,
} from "../../lib/learning/domain";
import { strictGradeValidator } from "../../lib/learning/validation";
import type { LearningDependencies, LearningModelRequest } from "./ports";
import {
  disabledLearningModel,
  learningModelHash,
  LearningModelFailure,
} from "./model";
import { resolveLearningSource, learningSourceFingerprint } from "./source";
import {
  defaultGuidedTarget,
  guidedForModel,
  guidedPriorAnswers,
  sameGuidedTarget,
} from "../../lib/learning/guided-answers";
import {
  followupContext,
  followupFeedback,
} from "../../lib/learning/followup-context";
import { DailyUsageError } from "../intake/daily-usage";
import {
  allQuestionsAnswered,
  gradableAnswers,
} from "../../lib/learning/completion";
import { learningHistoryStatus } from "../../lib/learning/history-status";
import { reviewPreferencesInput } from "../../lib/learning/review-preferences";
import type { Task } from "../../lib/workbench-types";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new LearningError("INVALID_INPUT");
  return result.data;
}
function validCalendarRange(from: string, to: string, maxDays = 61) {
  const valid = (day: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const date = new Date(day + "T00:00:00Z");
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day;
  };
  return (
    valid(from) &&
    valid(to) &&
    from <= to &&
    Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z") <=
      maxDays * 86400000
  );
}

function legacyCreationInput(
  answerId: string,
  title: string,
  courseIds: string[],
  due: string,
  durationMinutes: number,
) {
  return {
    opId: answerId,
    kind: "create" as const,
    patch: {
      title,
      start: due.slice(0, 16).replace("T", " "),
      due: new Date(Date.parse(due) + durationMinutes * 60000 + 8 * 3600000)
        .toISOString()
        .slice(0, 16)
        .replace("T", " "),
      courseIds,
      type: "事务",
      optional: false,
    },
  };
}

// No HTTP registration, legacy bridge, admin bypass, automatic model call or
// Notion export. The coordinator owns request security and production assembly.
export class PrivateLearningService {
  private readonly controllers = new Map<string, AbortController>();
  constructor(private readonly deps: LearningDependencies) {}
  async readTaskDeadlineBasis(
    principal: TrustedPrincipal,
    tasks: readonly Task[],
  ) {
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    if (!this.deps.repository.taskDeadlineEvidence)
      throw new LearningError("UNAVAILABLE", 503);
    if (tasks.length > 10000) throw new LearningError("UNAVAILABLE", 503);
    const byId = new Map<string, Task[]>();
    for (const task of tasks) {
      const id = task.id ?? task.pageId;
      if (typeof id !== "string" || !id || id.length > 120) continue;
      const values = byId.get(id) ?? [];
      values.push(task);
      byId.set(id, values);
    }
    const evidence = await timeLearning("deadline_evidence", () =>
      this.deps.repository.taskDeadlineEvidence!(ownerId, [...byId.keys()]),
    );
    const grouped = new Map<string, string[]>();
    for (const row of evidence.rows) {
      if (!byId.has(row.taskId)) throw new LearningError("UNAVAILABLE", 503);
      const values = grouped.get(row.taskId) ?? [];
      values.push(row.evidence);
      grouped.set(row.taskId, values);
    }
    const schema = z.object({
      deadline: z.object({
        basis: z.enum(["source", "proposed", "none", "needs_confirmation"]),
        value: z.string().nullable(),
      }),
    });
    const key = (value: string | null) => {
      if (!value) return null;
      const p = taskDuePresentation(value);
      return p ? (p.allDay ? "date:" + p.date : "time:" + p.sortKey) : null;
    };
    const basis: Record<string, "source" | "proposed" | "unknown"> =
      Object.create(null);
    const dueById: Record<string, string | null> = Object.create(null);
    for (const [id, items] of byId) {
      basis[id] = "unknown";
      dueById[id] =
        items.length === 1 && typeof items[0].due === "string"
          ? items[0].due
          : null;
      if (evidence.limited || items.length !== 1) continue;
      const due = key(items[0].due);
      const rows = grouped.get(id);
      if (!due || !rows?.length) continue;
      const matches: ("source" | "proposed")[] = [];
      for (const raw of rows) {
        let parsed: z.SafeParseReturnType<unknown, z.infer<typeof schema>>;
        try {
          parsed = schema.safeParse(JSON.parse(raw));
        } catch {
          break;
        }
        if (
          !parsed.success ||
          !["source", "proposed"].includes(parsed.data.deadline.basis) ||
          key(parsed.data.deadline.value) !== due
        )
          break;
        matches.push(parsed.data.deadline.basis as "source" | "proposed");
      }
      if (
        matches.length === rows.length &&
        matches.every((v) => v === matches[0])
      )
        basis[id] = matches[0];
    }
    await withLiveIdentityRead(() => this.actor(principal));
    return {
      coverage: evidence.limited ? ("partial" as const) : ("complete" as const),
      basis,
      due: dueById,
    };
  }
  async readTutorialCompletion(principal: TrustedPrincipal) {
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    if (!this.deps.repository.tutorialComplete)
      throw new LearningError("UNAVAILABLE", 503);
    const complete = await this.deps.repository.tutorialComplete(ownerId);
    await this.actor(principal);
    return complete;
  }
  async saveTutorialCompletion(principal: TrustedPrincipal, sessionId: string) {
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:write");
    const repo = this.deps.repository;
    if (!repo.tutorialComplete || !repo.completeTutorial)
      throw new LearningError("UNAVAILABLE", 503);
    if (await repo.tutorialComplete(ownerId)) return true;
    const session = await this.owned(principal, parse(uuid, sessionId));
    if (
      learningHistoryStatus(session) !== "graded" ||
      session.mode === "understanding"
    )
      throw new LearningError("INVALID_INPUT", 422);
    const checks = await this.deps.commitGuard.checks(principal, null);
    await repo.completeTutorial(
      ownerId,
      session.sessionId,
      session.revision,
      checks,
      this.now(),
    );
    await this.actor(principal);
    return true;
  }
  async readReviewPreferences(principal: TrustedPrincipal) {
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    if (!this.deps.repository.readReviewPreferences)
      throw new LearningError("UNAVAILABLE", 503);
    const preferences = await timeLearning("db_read", () =>
      this.deps.repository.readReviewPreferences!(ownerId),
    );
    await withLiveIdentityRead(() => this.actor(principal));
    return preferences;
  }
  async saveReviewPreferences(principal: TrustedPrincipal, input: unknown) {
    const request = parse(reviewPreferencesInput, input);
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:write");
    if (
      !this.deps.repository.writeReviewPreferences ||
      !this.deps.repository.readReviewPreferences
    )
      throw new LearningError("UNAVAILABLE", 503);
    const hash = await requestHash(request);
    const checks = await this.deps.commitGuard.checks(principal, null);
    let saved;
    try {
      saved = await this.deps.repository.writeReviewPreferences(
        ownerId,
        request,
        hash,
        checks,
        this.now(),
      );
    } catch (error) {
      await this.actor(principal);
      throw error;
    }
    const preferences =
      await this.deps.repository.readReviewPreferences(ownerId);
    await this.actor(principal);
    return {
      preferences,
      receipt: {
        status: "saved" as const,
        operationId: saved.operationId,
        requestHash: saved.requestHash,
        revision: saved.preferences.revision,
        preferences: saved.preferences,
      },
    };
  }
  private legacyVerifier(principal: TrustedPrincipal, ownerId: string) {
    let legacyLibrary: Promise<readonly OwnedMaterial[]> | undefined;
    const verifyLegacy = async (sessionId: string, answerId: string) => {
      if (
        !this.deps.repository.legacyReviewReceiptHash ||
        !this.deps.reviewMaterialLibrary
      )
        return false;
      const recorded = await this.deps.repository.legacyReviewReceiptHash(
        ownerId,
        answerId,
      );
      if (!recorded) return false;
      legacyLibrary ??= this.deps.reviewMaterialLibrary(principal);
      const library = await legacyLibrary;
      try {
        const session = await this.readSession(principal, sessionId);
        const answer = session.answers.find(
          (item) => item.answerId === answerId,
        );
        const plan = answer?.grade?.report?.review;
        if (!plan) return false;
        for (let choice = 0; choice < plan.options.length; choice++) {
          const original = await this.reviewTaskInputFromSession(
            principal,
            { sessionId, answerId, choice },
            library,
            session,
          );
          const matchesPatch = Object.entries(original.taskInput.patch).every(
            ([field, value]) =>
              canonical(recorded.task[field]) === canonical(value),
          );
          if (
            (await requestHash(original.taskInput)) === recorded.requestHash &&
            matchesPatch
          ) {
            // A shared snapshot is only valid for this request. Recheck the
            // source and revision after comparing the immutable receipt.
            const fresh = await this.readSession(principal, sessionId);
            if (fresh.readOnly || fresh.revision !== session.revision)
              return false;
            return recorded;
          }
        }
        return false;
      } catch (error) {
        if (
          error instanceof LearningError &&
          ["SOURCE_UNAVAILABLE", "INVALID_INPUT", "NOT_FOUND"].includes(
            error.code,
          )
        )
          return false;
        throw error;
      }
    };
    return verifyLegacy;
  }
  // A collision check can only veto a second commitment. Never use it
  // to authorize a practice, reveal a source, or complete a task. Renaming
  // or withdrawing a file must not erase the original scheduling decision.
  private async historicalReview(ownerId: string, row: ReviewTaskLink) {
    if (!this.deps.repository.legacyReviewReceiptHash)
      throw new LearningError("UNAVAILABLE", 503);
    const session = await this.deps.repository.session(ownerId, row.sessionId);
    if (
      !session ||
      session.ownerId !== ownerId ||
      session.sessionId !== row.sessionId ||
      session.mode === "drill" ||
      session.mode === "understanding" ||
      session.guided
    )
      return false;
    const { selection, questions, qualificationRevision, fingerprint } =
      session.source;
    const answer = session.answers.find(
      (a) => a.answerId === row.answerId && a.questionId === row.questionId,
    );
    const plan = answer?.grade?.report?.review;
    const question = questions.find((q) => q.questionId === row.questionId);
    if (
      !plan ||
      !question ||
      row.materialVersionId !== selection.materialVersionId ||
      row.setId !== selection.setId ||
      row.setRevision !== selection.setRevision ||
      (await learningSourceFingerprint(
        selection,
        questions,
        qualificationRevision ?? null,
      )) !== fingerprint
    )
      return false;
    const receipt = await this.deps.repository.legacyReviewReceiptHash(
      ownerId,
      row.answerId,
    );
    if (!receipt) return false;
    // The display name and course were mutable. Only their values in the
    // original owner/operation-bound immutable receipt can reproduce its hash.
    const { title, courseIds } = receipt.task;
    if (
      typeof title !== "string" ||
      !title.startsWith("复测 · ") ||
      title.length > 200 ||
      (title.length < 200 && !title.endsWith(" · " + question.prompt)) ||
      !Array.isArray(courseIds) ||
      courseIds.length > 1 ||
      !courseIds.every((id) => uuid.safeParse(id).success)
    )
      return false;
    for (const [choice, option] of plan.options.entries()) {
      const due = reviewTime(plan, choice);
      if (!due) continue;
      const input = legacyCreationInput(
        row.answerId,
        title,
        courseIds,
        due,
        option.durationMinutes,
      );
      if (
        Object.entries(input.patch).every(
          ([key, value]) => canonical(receipt.task[key]) === canonical(value),
        ) &&
        (await requestHash(input)) === receipt.requestHash
      )
        return true;
    }
    return false;
  }
  // Old tasks have no reviewLink. Never infer one from a title or id alone.
  // Consult the exact historical records, even when a practice session was
  // archived. This check cannot reopen a session or grant access to a source.
  async conflictingLegacyReview(
    principal: TrustedPrincipal,
    taskIds: readonly string[],
    links: readonly ReviewTaskLink[],
    restoringId?: string,
  ) {
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    if (!this.deps.repository.legacyReviewCandidates)
      throw new LearningError("UNAVAILABLE", 503);
    const rows = await this.deps.repository.legacyReviewCandidates(
      ownerId,
      taskIds,
    );
    if (restoringId) {
      const target = rows.find((row) => "site_" + row.answerId === restoringId);
      if (!target || !(await this.historicalReview(ownerId, target)))
        return false;
      if (links.some((link) => sameReviewQuestion(link, target))) return true;
      links = [target];
    }
    for (const row of rows) {
      if ("site_" + row.answerId === restoringId) continue;
      if (
        links.some((link) => sameReviewQuestion(link, row)) &&
        (await this.historicalReview(ownerId, row))
      )
        return true;
    }
    return false;
  }
  async readReviewPlan(
    principal: TrustedPrincipal,
    from: string,
    to: string,
    internal = false,
    focus?: { sessionId: string; answerId: string },
    snapshotForResults?: {
      state: import("../site-tasks").SiteState;
      payload: string | null;
    },
  ) {
    if (!validCalendarRange(from, to, internal ? 366 : 61))
      throw new LearningError("INVALID_INPUT", 422);
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    if (
      !this.deps.reviewTasks ||
      !this.deps.repository.readReviewPreferences ||
      !this.deps.repository.reviewEvidence ||
      !this.deps.repository.reviewAttemptState
    )
      throw new LearningError("UNAVAILABLE", 503);
    // The owner was checked above and is checked again before disclosure.
    // These reads have no data dependency; source and archive checks still
    // happen after the evidence read and are never skipped.
    const evidenceRead = timeLearning("db_read", () =>
      this.deps.repository.reviewEvidence!(ownerId),
    );
    // Attempt state must follow the evidence, but does not depend on the
    // task snapshot or the owner's display preferences.
    const [
      preferences,
      taskSnapshot,
      evidence,
      { archived, active: attempts },
    ] = await Promise.all([
      timeLearning("db_read", () =>
        this.deps.repository.readReviewPreferences!(ownerId),
      ),
      snapshotForResults ?? this.deps.reviewTasks(principal),
      evidenceRead,
      evidenceRead.then(() =>
        timeLearning("db_read", () =>
          this.deps.repository.reviewAttemptState!(ownerId),
        ),
      ),
    ]);
    const archivedReviewIds = new Set(archived);
    const openAttemptIds = new Set(attempts.map((row) => row.operationId));
    const submitted = new Set(
      attempts.filter((row) => row.submitted).map((row) => row.operationId),
    );
    const commitments = new Map<
      string,
      NonNullable<(typeof taskSnapshot.state.tasks)[number]["reviewLink"]>[]
    >();
    for (const task of taskSnapshot.state.tasks) {
      const link = task.reviewLink;
      if (!link || task.archived || task.completed) continue;
      const key = JSON.stringify([
        link.materialVersionId,
        link.setId,
        link.setRevision,
        link.questionId,
      ]);
      const list = commitments.get(key) ?? [];
      list.push(link);
      commitments.set(key, list);
    }
    const groups = new Map<string, (typeof evidence)[number][]>();
    for (const row of evidence) {
      const key = JSON.stringify([
        row.selection.materialVersionId,
        row.selection.setId,
        row.selection.setRevision,
        row.questionId,
      ]);
      const rows = groups.get(key) ?? [];
      rows.push(row);
      groups.set(key, rows);
    }
    type Item = {
      id: string;
      title: string;
      date: string;
      originalDate: string;
      deferred: boolean;
      deferReason: "overdue" | "capacity" | null;
      reason: string;
      intervalDays?: number;
      materialVersionId: string;
      setId: string;
      setRevision: string;
      questionId: string;
      sessionId: string;
      answerId: string;
      scheduled: boolean;
      attemptOpen?: boolean;
      taskId?: string;
      scheduledDate?: string;
      legacyStatus?: "verified" | "previous" | "uncertain";
      legacyTaskId?: string;
      legacyReceiptHash?: string;
      legacyReceiptDigest?: string;
    };
    const candidates: Item[] = [];
    const sourceCache = new Map<string, Promise<VerifiedSource | null>>();
    // Opening still verifies original bytes. Listing must use that same
    // snapshot, but one plan request should not re-read the same version for
    // every question or session subset.
    const snapshotByVersion = new Map<
      string,
      Promise<LearningSourceSnapshot | null>
    >();
    const snapshot = this.deps.materials.learningSourceSnapshot;
    const materialsForPlan = snapshot
      ? {
          ...this.deps.materials,
          learningSourceSnapshot: (
            actor: TrustedPrincipal,
            id: string,
            signal?: AbortSignal,
          ) => {
            let pending = snapshotByVersion.get(id);
            if (!pending) {
              pending = snapshot.call(this.deps.materials, actor, id, signal);
              snapshotByVersion.set(id, pending);
            }
            return pending;
          },
        }
      : this.deps.materials;
    // Rank the bounded evidence window before selecting groups. This ranking
    // is only a work-order hint: every selected source is still verified below.
    // It prevents recent, later-due groups from displacing an older due group.
    const preliminary = ([key, rows]: [
      string,
      (typeof evidence)[number][],
    ]) => {
      const events = new Map<string, ReviewEvidenceEvent>();
      for (const row of rows) {
        const id = row.route + ":" + row.answerId;
        const prior = events.get(id);
        if (!prior || row.order < prior.order)
          events.set(id, {
            id,
            day: row.day,
            anchorDay: row.anchorDay,
            order: row.order,
            result: row.result,
            condition: row.condition,
          });
      }
      try {
        const projected = projectReview([...events.values()]);
        const priority =
          projected?.reason.includes("不会") ||
          projected?.reason.includes("没有答对")
            ? 0
            : projected?.reason.includes("遗漏")
              ? 1
              : 2;
        return {
          key,
          rows,
          date: commitments.has(key) ? "" : (projected?.date ?? "9999-12-31"),
          priority,
        };
      } catch {
        // Keep invalid older evidence out of the fast ranking; selected rows
        // still go through the existing validation and source checks.
        return { key, rows, date: "9999-12-31", priority: 3 };
      }
    };
    const orderedGroups = [...groups]
      .map(preliminary)
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          a.priority - b.priority ||
          a.key.localeCompare(b.key),
      );
    const selected = focus
      ? orderedGroups.filter(({ rows }) =>
          rows.some(
            (row) =>
              row.sessionId === focus.sessionId &&
              row.answerId === focus.answerId,
          ),
        )
      : orderedGroups.slice(0, 200);
    // A single upload can supply many consecutive questions. Give each
    // material one turn before scheduling another group for the same version.
    // Selection above and the final review ranking below remain unchanged.
    const turns = new Map<string, number>();
    const entries = selected
      .map(({ key, rows }) => {
        const version = rows[0].selection.materialVersionId;
        const turn = turns.get(version) ?? 0;
        turns.set(version, turn + 1);
        return { key, rows, turn };
      })
      .sort((a, b) => a.turn - b.turn);
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, entries.length) }, async () => {
        while (cursor < entries.length) {
          const { key, rows } = entries[cursor++];
          const events = new Map<string, ReviewEvidenceEvent>();
          const refs = new Map<string, (typeof rows)[number]>();
          const titles = new Map<string, string>();
          for (const row of rows) {
            const sourceKey = JSON.stringify([row.selection, row.fingerprint]);
            let promise = sourceCache.get(sourceKey);
            if (!promise) {
              // Opening a review uses the verified snapshot, not schedule
              // metadata. Listing an item the student cannot open would show
              // it in 建议复习 and then fail on click.
              promise = this.source(
                principal,
                row.selection,
                undefined,
                "verified",
                materialsForPlan,
              )
                .then((source) =>
                  source.fingerprint === row.fingerprint ? source : null,
                )
                .catch((error: unknown) => {
                  if (
                    error instanceof LearningError &&
                    error.code === "SOURCE_UNAVAILABLE"
                  )
                    return null;
                  throw error;
                });
              sourceCache.set(sourceKey, promise);
            }
            const source = await promise;
            if (!source) continue;
            const question = source.questions.find(
              (q) => q.questionId === row.questionId,
            );
            if (!question) continue;
            const id = row.route + ":" + row.answerId;
            const prior = events.get(id);
            if (!prior || row.order < prior.order) {
              events.set(id, {
                id,
                day: row.day,
                anchorDay: row.anchorDay,
                order: row.order,
                result: row.result,
                condition: row.condition,
              });
              refs.set(id, row);
              titles.set(
                id,
                Array.from(question.prompt).slice(0, 180).join(""),
              );
            }
          }
          // A later independent practice may change advice, never replace a
          // date the student chose. Resolve the accepted cycle on its original
          // verified evidence. Missing/archived sources cannot authorize a
          // replacement. Old duplicates are addressable by exact basis only.
          const active = commitments.get(key);
          let history = [...events.values()];
          if (active) {
            const link =
              active.length === 1
                ? active[0]
                : active.find(
                    (t) =>
                      t.sessionId === focus?.sessionId &&
                      t.answerId === focus.answerId,
                  );
            if (!link) continue;
            const held = history.find((e) => {
              const row = refs.get(e.id);
              return (
                row?.sessionId === link.sessionId &&
                row.answerId === link.answerId
              );
            });
            if (!held) continue;
            history = history.filter((e) => e.order <= held.order);
          }
          const projected = projectReview(history);
          if (!projected) continue;
          const target = refs.get(projected.evidenceId);
          if (!target) throw new LearningError("UNAVAILABLE", 503);
          const op = await reviewOperationId(
            ownerId,
            target.sessionId,
            target.answerId,
          );
          if (archivedReviewIds.has(op) || (!active && submitted.has(op)))
            continue;
          candidates.push({
            id: key,
            title: titles.get(projected.evidenceId)!,
            date: projected.date,
            originalDate: projected.date,
            deferred: false,
            deferReason: null,
            reason: projected.reason,
            ...(projected.stage >= 0
              ? { intervalDays: projected.intervalDays }
              : {}),
            materialVersionId: target.selection.materialVersionId,
            setId: target.selection.setId,
            setRevision: target.selection.setRevision,
            questionId: target.questionId,
            sessionId: target.sessionId,
            answerId: target.answerId,
            scheduled: false,
            ...(openAttemptIds.has(op) ? { attemptOpen: true } : {}),
          });
        }
      }),
    );
    // Recommendations are projected from today onward. Past days cannot be
    // reconstructed from present evidence as if this scheduler had existed.
    const today = new Date(Date.parse(this.now()) + 8 * 3600000)
      .toISOString()
      .slice(0, 10);
    const addDay = (day: string) =>
      new Date(Date.parse(day + "T00:00:00Z") + 86400000)
        .toISOString()
        .slice(0, 10);
    const ranked = orderReviewQueue(
      candidates.map((item) => ({
        ...item,
        kind: reviewKindFromReason(item.reason),
        source: item.materialVersionId,
      })),
      today,
    );
    candidates.length = 0;
    candidates.push(...ranked);
    const load = new Map<string, number>();
    const activeCandidates: Item[] = [];
    const verifyLegacy = this.legacyVerifier(principal, ownerId);
    const linkedTasks = new Map<string, typeof taskSnapshot.state.tasks>();
    const legacyTasks = new Map<
      string,
      (typeof taskSnapshot.state.tasks)[number]
    >();
    for (const task of taskSnapshot.state.tasks) {
      const link = task.reviewLink;
      if (link) {
        const key = JSON.stringify([
          link.materialVersionId,
          link.setId,
          link.setRevision,
          link.questionId,
          link.sessionId,
          link.answerId,
        ]);
        const matches = linkedTasks.get(key) ?? [];
        matches.push(task);
        linkedTasks.set(key, matches);
      } else {
        for (const id of [task.id, task.pageId])
          if (id && !legacyTasks.has(id)) legacyTasks.set(id, task);
      }
    }
    // An active commitment may be older than the suggestion window. Surface
    // it before offering a new date, even if its practice is now archived.
    const missingLegacy = new Map<string, string>();
    if (
      candidates.length &&
      legacyTasks.size &&
      this.deps.repository.legacyReviewCandidates
    ) {
      const known = new Set(evidence.map((row) => "site_" + row.answerId));
      const ids = [...legacyTasks]
        .filter(
          ([id, t]) =>
            !known.has(id) &&
            !t.archived &&
            !t.completed &&
            id.startsWith("site_") &&
            uuid.safeParse(id.slice(5)).success,
        )
        .map(([id]) => id);
      if (ids.length) {
        const activeKeys = new Set(candidates.map((c) => c.id));
        for (const row of await this.deps.repository.legacyReviewCandidates(
          ownerId,
          ids,
        )) {
          const key = JSON.stringify([
            row.materialVersionId,
            row.setId,
            row.setRevision,
            row.questionId,
          ]);
          if (
            activeKeys.has(key) &&
            (await this.historicalReview(ownerId, row))
          )
            missingLegacy.set(key, "site_" + row.answerId);
        }
      }
    }
    for (const item of candidates) {
      const matches =
        linkedTasks.get(
          JSON.stringify([
            item.materialVersionId,
            item.setId,
            item.setRevision,
            item.questionId,
            item.sessionId,
            item.answerId,
          ]),
        ) ?? [];
      if (matches.length > 1) throw new LearningError("UNAVAILABLE", 503);
      let task = matches[0];
      if (!task) {
        // The legacy task ID is only a candidate locator; exact immutable
        // receipt hash and a current verified original source are mandatory.
        const oldRows = groups.get(item.id) ?? [];
        const seen = new Set<string>();
        const legacy = [];
        for (const row of oldRows) {
          if (seen.has(row.answerId)) continue;
          seen.add(row.answerId);
          const old = legacyTasks.get(`site_${row.answerId}`);
          if (
            old &&
            (!(old.archived || old.completed) ||
              (row.sessionId === item.sessionId &&
                row.answerId === item.answerId))
          )
            legacy.push({ old, row });
        }
        if (missingLegacy.has(item.id)) {
          item.legacyTaskId = missingLegacy.get(item.id);
          item.legacyStatus = "previous";
        } else if (legacy.length === 1) {
          const { old, row } = legacy[0];
          item.legacyTaskId = old.id ?? old.pageId;
          const verified = await verifyLegacy(row.sessionId, row.answerId);
          if (!verified) item.legacyStatus = "uncertain";
          else if (
            row.sessionId === item.sessionId &&
            row.answerId === item.answerId
          ) {
            item.legacyStatus = "verified";
            item.legacyReceiptHash = verified.requestHash;
            item.legacyReceiptDigest = verified.receiptDigest;
            task = old;
          } else item.legacyStatus = "previous";
        } else if (legacy.length > 1) {
          item.legacyStatus = "uncertain";
          item.legacyTaskId = legacy[0].old.id ?? legacy[0].old.pageId;
        }
      }
      if (task) {
        if (task.archived || task.completed) continue;
        const due = taskDuePresentation(task.due);
        if (!due) {
          // Keep an undated task out of calendar projections, but allow the
          // internal exact-basis resolver to start that existing task.
          if (!internal) continue;
          item.taskId = task.id ?? task.pageId;
          if (!item.taskId) throw new LearningError("UNAVAILABLE", 503);
          item.scheduled = true;
          activeCandidates.push(item);
          continue;
        }
        item.date = due.date < today ? today : due.date;
        item.scheduledDate = due.date;
        item.deferred = due.date < today;
        item.deferReason = due.date < today ? "overdue" : null;
        item.taskId = task.id ?? task.pageId;
        if (!item.taskId) throw new LearningError("UNAVAILABLE", 503);
        item.scheduled = true;
        load.set(item.date, (load.get(item.date) ?? 0) + 1);
      }
      activeCandidates.push(item);
    }
    for (const item of activeCandidates) {
      if (item.scheduled) continue;
      let day = item.originalDate < today ? today : item.originalDate;
      const initialDay = day;
      const capacity = Math.min(
        preferences.maxItems,
        Math.floor(preferences.maxMinutes / 2.5),
      );
      while ((load.get(day) ?? 0) >= capacity) day = addDay(day);
      load.set(day, (load.get(day) ?? 0) + 1);
      item.date = day;
      // Suggestions refresh with the Beijing day. Only a saved task has a
      // deadline. Retain the evidence date for ranking and spacing history.
      item.deferred = day > initialDay;
      item.deferReason = item.deferred ? "capacity" : null;
    }
    const inRange = activeCandidates.filter(
      (item) => internal || (item.date >= from && item.date <= to),
    );
    const byDate = new Map<string, Item[]>();
    for (const item of inRange) {
      const rows = byDate.get(item.date) ?? [];
      rows.push(item);
      byDate.set(item.date, rows);
    }
    const reviews = [...byDate.keys()].sort().flatMap((date) =>
      orderReviewQueue(
        (byDate.get(date) ?? []).map((item) => ({
          ...item,
          kind: reviewKindFromReason(item.reason),
          source: item.materialVersionId,
        })),
        today,
      ),
    );
    await withLiveIdentityRead(() => this.actor(principal));
    return { from, to, coverage: "partial" as const, preferences, reviews };
  }
  async readCalendarActivity(
    principal: TrustedPrincipal,
    from: string,
    to: string,
  ) {
    if (!validCalendarRange(from, to))
      throw new LearningError("INVALID_INPUT", 422);
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    if (!this.deps.repository.calendarActivity)
      throw new LearningError("UNAVAILABLE", 503);
    const activity = await this.deps.repository.calendarActivity(
      ownerId,
      from,
      to,
    );
    await withLiveIdentityRead(() => this.actor(principal));
    // Existing save snapshots don't constitute a complete day-activity index.
    return { from, to, coverage: "partial" as const, activity };
  }
  private now() {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }
  private async actor(principal: TrustedPrincipal, signal?: AbortSignal) {
    if (signal?.aborted) throw new LearningError("UNAVAILABLE", 503);
    const ownerId = account(principal);
    const fresh = await timeLearning("auth", () =>
      this.deps.identity.revalidate(principal, undefined, signal),
    );
    if (signal?.aborted) throw new LearningError("UNAVAILABLE", 503);
    if (
      account(fresh) !== ownerId ||
      fresh.grantRevision !== principal.grantRevision
    )
      throw new LearningError("FORBIDDEN", 403);
    return ownerId;
  }
  private async source(
    principal: TrustedPrincipal,
    selection: VerifiedSource["selection"],
    signal?: AbortSignal,
    mode: "verified" | "schedule" = "verified",
    materialsPort: LearningDependencies["materials"] = this.deps.materials,
  ) {
    await this.actor(principal, signal);
    const materials =
      mode === "schedule" && materialsPort.learningSourceMetadata
        ? {
            availability: materialsPort.availability,
            initialQuestions: materialsPort.initialQuestions,
            learningSourceRevision: materialsPort.learningSourceRevision,
            learningSourceSnapshot: (
              actor: TrustedPrincipal,
              id: string,
              sourceSignal?: AbortSignal,
            ) => materialsPort.learningSourceMetadata!(actor, id, sourceSignal),
          }
        : materialsPort;
    const source = await timeLearning("source", () =>
      resolveLearningSource(materials, principal, selection, signal),
    );
    await this.actor(principal, signal);
    return source;
  }
  private async owned(
    principal: TrustedPrincipal,
    sessionId: string,
    signal?: AbortSignal,
  ) {
    const ownerId = await this.actor(principal, signal);
    const value = await this.deps.repository.session(
      ownerId,
      parse(uuid, sessionId),
    );
    if (signal?.aborted) throw new LearningError("UNAVAILABLE", 503);
    if (!value || value.ownerId !== ownerId)
      throw new LearningError("NOT_FOUND", 404);
    await this.actor(principal, signal);
    return value;
  }
  private async existing(
    ownerId: string,
    route: string,
    operationId: string,
    hash: string,
  ) {
    const receipt = await this.deps.repository.operation(
      ownerId,
      route,
      operationId,
    );
    if (receipt && receipt.requestHash !== hash)
      throw new LearningError("IDEMPOTENCY_CONFLICT", 409);
    return receipt;
  }
  // Receipt metadata is independent of whether the source is currently
  // writable. Ownership and immutable evidence are still checked by the
  // repository; this never returns source text or starts a model request.
  async readGradeDelivery(
    principal: TrustedPrincipal,
    receipt: { sessionId: string; operationId: string },
  ) {
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    const result = await this.deps.repository.gradeDelivery?.(
      ownerId,
      receipt.sessionId,
      receipt.operationId,
    );
    await this.actor(principal);
    return (
      result ?? { delivery: "unknown", accounting: "unknown", questions: null }
    );
  }
  async readFollowupCheck(
    principal: TrustedPrincipal,
    input: { sessionId: string; answerId: string; operationId?: string },
  ): Promise<FollowupCheck | null> {
    account(principal, "own:learning:read");
    const current = await this.owned(principal, input.sessionId);
    const answerId = parse(uuid, input.answerId);
    const answer = current.answers.find((a) => a.answerId === answerId);
    if (
      !current.guided ||
      !answer?.text.trim() ||
      answer.questionId !== current.guided.questionId
    )
      throw new LearningError("NOT_FOUND", 404);
    const repository = this.deps.repository;
    const operationId = input.operationId
      ? parse(uuid, input.operationId)
      : await repository.followupOperation?.(
          current.ownerId,
          current.sessionId,
          answerId,
        );
    if (!operationId || !repository.operationSnapshot) {
      await this.actor(principal);
      return null;
    }
    const submitted = await repository.operationSnapshot(
      current.ownerId,
      "grade",
      operationId,
    );
    const job = submitted?.job;
    const original = submitted?.answers.find((a) => a.answerId === answerId);
    if (
      !submitted?.guided ||
      !job ||
      job.operationId !== operationId ||
      job.state !== "queued" ||
      submitted.ownerId !== current.ownerId ||
      submitted.sessionId !== current.sessionId ||
      submitted.source.fingerprint !== current.source.fingerprint ||
      canonical(submitted.guided.basis) !== canonical(current.guided.basis) ||
      submitted.guided.questionId !== answer.questionId ||
      job.answerIds.length !== 1 ||
      job.answerIds[0] !== answerId ||
      !original ||
      original.questionId !== answer.questionId ||
      original.text !== answer.text ||
      original.savedAt !== answer.savedAt ||
      canonical(original.guidedSubmission ?? null) !==
        canonical(answer.guidedSubmission ?? null) ||
      (await learningModelHash({
        actor: principal,
        sessionId: submitted.sessionId,
        operationId,
        attemptId: job.attemptId,
        requestHash: job.requestHash,
        source: submitted.source,
        answers: [original],
        guided: guidedForModel(submitted),
      })) !== job.requestHash
    ) {
      await this.actor(principal);
      return null;
    }
    const usage = await repository.gradeDelivery?.(
      current.ownerId,
      current.sessionId,
      operationId,
      {
        attemptId: job.attemptId,
        requestHash: job.requestHash,
        fingerprint: submitted.source.fingerprint,
      },
    );
    await this.actor(principal);
    return {
      sessionId: current.sessionId,
      operationId,
      answerId,
      questionId: original.questionId,
      text: original.text,
      submittedAt: submitted.updatedAt,
      usage: usage ?? {
        delivery: "unknown",
        accounting: "unknown",
        questions: null,
      },
    };
  }

  async readOperationReceipt(
    principal: TrustedPrincipal,
    route: "open" | "answer" | "grade",
    operationId: string,
  ) {
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    const receipt = await this.deps.repository.operation(
      ownerId,
      route === "answer" ? "save" : route,
      parse(uuid, operationId),
    );
    await this.actor(principal);
    return receipt;
  }
  async readOriginalGrade(
    principal: TrustedPrincipal,
    sessionId: string,
    operationId: string,
  ) {
    const current = await this.readSession(principal, parse(uuid, sessionId));
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    if (!this.deps.repository.operationSnapshot)
      throw new LearningError("UNAVAILABLE", 503);
    const historical = await this.deps.repository.operationSnapshot(
      ownerId,
      "grade.complete",
      parse(uuid, operationId),
    );
    if (!historical) {
      await this.actor(principal);
      return null;
    }
    if (
      historical.ownerId !== ownerId ||
      historical.sessionId !== current.sessionId ||
      canonical(historical.source.selection) !==
        canonical(current.source.selection) ||
      canonical(historical.source.questions) !==
        canonical(current.source.questions) ||
      historical.job?.operationId !== operationId ||
      historical.job.state !== "complete" ||
      (await learningSourceFingerprint(
        historical.source.selection,
        historical.source.questions,
        historical.source.qualificationRevision ?? null,
      )) !== historical.source.fingerprint
    )
      throw new LearningError("UNAVAILABLE", 503);
    await this.actor(principal);
    // Expose only answers bound to this submitted operation. Other draft or
    // later-replaced answers in the old snapshot are not this report's data.
    const answerIds = new Set(historical.job.answerIds);
    if (historical.guided) {
      // A supplement's prior text is part of this check, but never include
      // an unrelated draft, failed version, or superseded full response.
      const answer = historical.answers.find((a) => answerIds.has(a.answerId));
      for (const prior of guidedPriorAnswers(
        historical.answers,
        answer?.guidedSubmission,
      ))
        answerIds.add(prior.answerId);
    }
    return {
      ...historical,
      guidedDraft: undefined,
      answers: historical.answers.filter((answer) =>
        answerIds.has(answer.answerId),
      ),
      readOnly: true,
    };
  }
  private async commit(
    principal: TrustedPrincipal,
    route: string,
    operationId: string,
    hash: string,
    old: LearningSession | null,
    next: LearningSession,
    verifiedSource?: VerifiedSource,
    additionalChecks: readonly SqlCheck[] = [],
    reviewTaskCompletion?: import("../../lib/learning/domain").CommitPlan["reviewTaskCompletion"],
    backgroundExecution?: true,
  ) {
    const lifecycle = ["cancel", "archive", "recover", "grade.unsent"].includes(
      route,
    );
    const source = lifecycle
      ? null
      : (verifiedSource ??
        (await this.source(principal, next.source.selection)));
    if (source && source.fingerprint !== next.source.fingerprint)
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const ownerId = await this.actor(principal);
    if (next.ownerId !== ownerId) throw new LearningError("FORBIDDEN", 403);
    const checks = await this.deps.commitGuard?.checks(principal, source);
    if (!checks?.length) throw new LearningError("UNAVAILABLE", 503);
    // Revalidation also follows a potentially asynchronous guard plan; SQL
    // assertions close the remaining gap within the actual write transaction.
    await this.actor(principal);
    const result = await timeLearning("save", () =>
      this.deps.repository.commit({
        ownerId,
        route,
        operationId,
        requestHash: hash,
        expectedRevision: old?.revision ?? null,
        session: next,
        checks: [...checks, ...additionalChecks],
        ...(reviewTaskCompletion ? { reviewTaskCompletion } : {}),
        ...(backgroundExecution ? { backgroundExecution } : {}),
      }),
    );
    await this.actor(principal);
    return result;
  }
  private async prepareReviewCompletion(
    principal: TrustedPrincipal,
    session: LearningSession,
    operationId: string,
  ) {
    if (!session.reviewBasis) return undefined;
    const ownerId = await this.actor(principal);
    account(principal, "own:tasks:write");
    if (!this.deps.reviewTasks) throw new LearningError("UNAVAILABLE", 503);
    const snapshot = await this.deps.reviewTasks(principal);
    let legacyReceiptPayload: string | undefined;
    if (session.reviewLegacyTask) {
      const recorded = await this.deps.repository.legacyReviewReceiptHash?.(
        ownerId,
        session.reviewBasis.answerId,
      );
      if (
        !recorded ||
        recorded.requestHash !== session.reviewLegacyTask.receiptHash ||
        recorded.receiptDigest !== session.reviewLegacyTask.receiptDigest
      )
        throw new LearningError("REVISION_CONFLICT", 409);
      legacyReceiptPayload = recorded.payload;
    }
    const completion = await prepareReviewTaskCompletion(
      ownerId,
      snapshot,
      session.source.selection,
      session.reviewBasis,
      operationId,
      session.updatedAt,
      session.reviewLegacyTask,
      legacyReceiptPayload,
    );
    await this.actor(principal);
    return completion;
  }
  private next(old: LearningSession): LearningSession {
    return {
      ...structuredClone(old),
      revision: crypto.randomUUID(),
      updatedAt: this.now(),
    };
  }
  private async passed(ownerId: string, basis: GuidedContext["basis"]) {
    if (this.deps.repository.hasPassedFollowup)
      return this.deps.repository.hasPassedFollowup(ownerId, basis);
    // In-memory repositories used for offline verification have no JSON query.
    for (const entry of await this.deps.repository.history(ownerId, 100)) {
      const session = await this.deps.repository.session(
        ownerId,
        entry.sessionId,
      );
      if (
        session?.guided?.state === "passed" &&
        canonical(session.guided.basis) === canonical(basis)
      )
        return true;
    }
    return false;
  }
  private async followup(
    principal: TrustedPrincipal,
    session: LearningSession,
    answerId: string,
  ): Promise<FollowupCandidate | null> {
    const feedback = followupFeedback(session, answerId);
    if (!feedback) return null;
    const { question, grade } = feedback;
    const basis = { sessionId: session.sessionId, answerId };
    if (this.deps.repository.followupCandidates) {
      const eligible = await this.deps.repository.followupCandidates(
        session.ownerId,
        basis,
      );
      if (
        !eligible.some(
          (value) =>
            value.session.sessionId === session.sessionId &&
            value.answerId === answerId,
        )
      )
        return null;
    }
    if (await this.passed(session.ownerId, basis)) return null;
    const selection = {
      ...session.source.selection,
      questionIds: [question.questionId],
    };
    const current = await this.source(principal, selection);
    if (canonical(current.questions[0]) !== canonical(question)) return null;
    return {
      source: selection,
      basis,
      questionId: question.questionId,
      prompt: grade.nextPrompt,
      feedback: grade.feedback,
    };
  }
  async readFollowups(
    principal: TrustedPrincipal,
    materialVersionId?: string,
    page?: { cursor?: FollowupCursor; nextCursor: FollowupCursor | null },
    sourceSessionId?: string,
  ): Promise<FollowupCandidate[]> {
    if (materialVersionId && !uuid.safeParse(materialVersionId).success)
      throw new LearningError("INVALID_INPUT", 422);
    if (sourceSessionId && !uuid.safeParse(sourceSessionId).success)
      throw new LearningError("INVALID_INPUT", 422);
    const ownerId = await this.actor(principal);
    if (
      page?.cursor &&
      (!followupCursorSchema.safeParse(page.cursor).success ||
        page.cursor.ownerId !== ownerId ||
        page.cursor.materialVersionId !== (materialVersionId ?? null))
    )
      throw new LearningError("INVALID_INPUT", 422);
    const candidates: FollowupCandidate[] = [];
    if (this.deps.repository.followupCandidates) {
      // This map belongs only to this read. A single persisted source snapshot
      // serves questions from the same owner/version/set; opening a candidate
      // still performs the independent full original/hash validation.
      const sources = new Map<string, Promise<LearningSourceSnapshot | null>>();
      let cursor = page?.cursor;
      let scanned = 0;
      while (true) {
        const rows = await this.deps.repository.followupCandidates(
          ownerId,
          undefined,
          materialVersionId,
          cursor,
          sourceSessionId,
        );
        let last: FollowupCursor | undefined;
        for (const { session, answerId } of rows) {
          scanned++;
          last = {
            ownerId,
            updatedAt: session.updatedAt,
            sessionId: session.sessionId,
            answerId,
            materialVersionId: materialVersionId ?? null,
          };
          if (session.ownerId !== ownerId)
            throw new LearningError("FORBIDDEN", 403);
          if (sourceSessionId && session.sessionId !== sourceSessionId)
            continue;

          if (
            materialVersionId &&
            session.source.selection.materialVersionId !== materialVersionId
          )
            continue;
          const feedback = followupFeedback(session, answerId);
          if (!feedback) continue;
          const { question, grade } = feedback;
          const selection = {
            ...session.source.selection,
            questionIds: [question.questionId],
          };
          try {
            const resolver = this.deps.materials.learningSourceMetadata;
            let current: VerifiedSource;
            if (resolver) {
              const key = JSON.stringify([
                ownerId,
                selection.materialVersionId,
                selection.setId,
                selection.setRevision,
              ]);
              let snapshot = sources.get(key);
              if (!snapshot) {
                snapshot = resolver.call(
                  this.deps.materials,
                  principal,
                  selection.materialVersionId,
                );
                sources.set(key, snapshot);
              }
              const metadata = await snapshot;
              current = await resolveLearningSource(
                {
                  ...this.deps.materials,
                  learningSourceSnapshot: async () => metadata,
                },
                principal,
                selection,
              );
            } else current = await this.source(principal, selection);
            if (canonical(current.questions[0]) !== canonical(question))
              continue;
            candidates.push({
              source: selection,
              basis: { sessionId: session.sessionId, answerId },
              questionId: question.questionId,
              prompt: grade.nextPrompt,
              feedback: grade.feedback,
            });
            if (candidates.length === 20) break;
          } catch (error) {
            if (
              !(error instanceof LearningError) ||
              error.code !== "SOURCE_UNAVAILABLE"
            )
              throw error;
          }
        }
        if (rows.length < 20 && candidates.length < 20) {
          if (page) page.nextCursor = null;
          break;
        }
        if (!last) {
          if (page) page.nextCursor = null;
          break;
        }
        if (cursor && canonical(cursor) === canonical(last))
          throw new LearningError("UNAVAILABLE", 503);
        cursor = last;
        if (page) page.nextCursor = last;
        if (candidates.length >= 20 || scanned >= 100) break;
      }
      await this.actor(principal);
      return candidates;
    }
    if (page) throw new LearningError("UNAVAILABLE", 503);
    if (this.deps.repository.followupBases) {
      for (const basis of await this.deps.repository.followupBases(ownerId)) {
        const session = await this.owned(principal, basis.sessionId);
        if (sourceSessionId && session.sessionId !== sourceSessionId) continue;
        if (
          materialVersionId &&
          session.source.selection.materialVersionId !== materialVersionId
        )
          continue;
        try {
          const candidate = await this.followup(
            principal,
            session,
            basis.answerId,
          );
          if (candidate) candidates.push(candidate);
        } catch (error) {
          if (
            !(error instanceof LearningError) ||
            error.code !== "SOURCE_UNAVAILABLE"
          )
            throw error;
        }
      }
      await this.actor(principal);
      return candidates;
    }
    for (const entry of await this.deps.repository.history(ownerId, 100)) {
      const session = await this.owned(principal, entry.sessionId);
      if (sourceSessionId && session.sessionId !== sourceSessionId) continue;
      if (
        materialVersionId &&
        session.source.selection.materialVersionId !== materialVersionId
      )
        continue;
      if (session.mode === "drill" || session.mode === "understanding")
        continue;
      for (const question of session.source.questions) {
        const latest = session.answers
          .filter((a) => a.questionId === question.questionId && a.grade)
          .at(-1);
        if (!latest) continue;
        try {
          const candidate = await this.followup(
            principal,
            session,
            latest.answerId,
          );
          if (candidate) candidates.push(candidate);
        } catch (error) {
          if (
            !(error instanceof LearningError) ||
            error.code !== "SOURCE_UNAVAILABLE"
          )
            throw error;
        }
        if (candidates.length === 20) return candidates;
      }
    }
    await this.actor(principal);
    return candidates;
  }
  async readFollowupRound(
    principal: TrustedPrincipal,
    sourceSessionId: string,
    materialVersionId?: string,
  ) {
    const parent = await this.owned(principal, parse(uuid, sourceSessionId));
    account(principal, "own:learning:read");
    const selection = parent.source.selection;
    if (materialVersionId && materialVersionId !== selection.materialVersionId)
      throw new LearningError("NOT_FOUND", 404);
    if (parent.mode === "drill" || parent.mode === "understanding")
      return { candidates: [], passedAnswerIds: [] };
    const candidates = await this.readFollowups(
      principal,
      selection.materialVersionId,
      undefined,
      sourceSessionId,
    );
    const passed = new Set(
      this.deps.repository.passedFollowupAnswerIds
        ? await this.deps.repository.passedFollowupAnswerIds(
            parent.ownerId,
            sourceSessionId,
          )
        : await Promise.all(
            parent.answers.map(async ({ answerId }) =>
              (await this.passed(parent.ownerId, {
                sessionId: sourceSessionId,
                answerId,
              }))
                ? answerId
                : null,
            ),
          ),
    );
    await this.actor(principal);
    // Only the current parent's selected questions can count toward this
    // round. Lack of an available prompt is not evidence of a passed drill.
    const passedAnswerIds = parent.answers
      .filter(
        (answer) =>
          passed.has(answer.answerId) &&
          hasConfirmedGrade(answer) &&
          answer.grade?.verdict !== "correct",
      )
      .map((answer) => answer.answerId);
    const current = selection.questionIds.flatMap((id) => {
      const answer = parent.answers.findLast(
        (item) => item.questionId === id && item.grade,
      );
      return answer ? [answer.answerId] : [];
    });
    return {
      candidates: current.flatMap((id) =>
        candidates.filter((c) => c.basis.answerId === id && !passed.has(id)),
      ),
      // Older versions still carry their own badges on the report. Only
      // the latest graded version of a selected question counts here.
      completedAnswerIds: current.filter((id) => passedAnswerIds.includes(id)),
      passedAnswerIds,
    };
  }
  async readFollowupsPage(
    principal: TrustedPrincipal,
    materialVersionId?: string,
    cursor?: FollowupCursor,
  ) {
    const page: { cursor?: FollowupCursor; nextCursor: FollowupCursor | null } =
      { cursor, nextCursor: null };
    const candidates = await this.readFollowups(
      principal,
      materialVersionId,
      page,
    );
    return { candidates, nextCursor: page.nextCursor };
  }
  async open(principal: TrustedPrincipal, input: unknown): Promise<Receipt> {
    const request = parse(openSchema, input),
      ownerId = await this.actor(principal);
    const hash = await requestHash(request);
    if (
      request.reviewBasis &&
      request.operationId !==
        (await reviewOperationId(
          ownerId,
          request.reviewBasis.sessionId,
          request.reviewBasis.answerId,
        ))
    )
      throw new LearningError("INVALID_INPUT", 422);
    const existing = await this.existing(
      ownerId,
      "open",
      request.operationId,
      hash,
    );
    if (existing) {
      // A stored, matching receipt confirms the original operation. Replaying
      // it does not create a new session or disclose the withdrawn source.
      await this.owned(principal, existing.sessionId);
      await this.actor(principal);
      return existing;
    }
    if (
      !request.understanding &&
      request.source.setRevision.startsWith("private-pages-v1:")
    )
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const source = await this.source(principal, request.source);
    if (
      request.understanding &&
      (!source.questions.every((q) => q.sourceText?.length) ||
        !understandingHasExcerpt(request.understanding, source.questions))
    )
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const understanding: UnderstandingContext | undefined =
      request.understanding;
    if (understanding?.parentSessionId) {
      const parent = await this.owned(principal, understanding.parentSessionId);
      const followup = unpackUnderstandingFollowup(understanding.question);
      if (
        !followup ||
        !followup.question.trim() ||
        parent.mode !== "understanding" ||
        !parent.understanding ||
        parent.state !== "active" ||
        parent.source.fingerprint !== source.fingerprint ||
        parent.understanding.excerpt !== understanding.excerpt ||
        parent.understanding.citationPage !== understanding.citationPage ||
        !parent.answers.some((a) => a.grade?.understanding) ||
        understandingFollowup(parent, followup.question).question !==
          understanding.question
      )
        throw new LearningError("SOURCE_UNAVAILABLE", 403);
      understanding.threadId =
        parent.understanding.threadId ?? parent.sessionId;
    }
    let reviewWatermark: number | undefined;
    let reviewPreferenceRevision: string | null | undefined;
    let reviewTaskPayload: string | null | undefined;
    let reviewLegacyTask: LearningSession["reviewLegacyTask"];
    let reviewLegacyReceiptPayload: string | undefined;
    if (request.reviewBasis) {
      if (
        !this.deps.repository.reviewWatermark ||
        !this.deps.repository.readReviewPreferences
      )
        throw new LearningError("UNAVAILABLE", 503);
      // Read before projection; the transaction guard rejects any intervening
      // owner operation, including one committed while projection is running.
      reviewWatermark = await this.deps.repository.reviewWatermark(ownerId);
      reviewPreferenceRevision = (
        await this.deps.repository.readReviewPreferences(ownerId)
      ).revision;
      if (this.deps.reviewTasks)
        reviewTaskPayload = (await this.deps.reviewTasks(principal)).payload;
      const resolved = await this.resolveReviewTarget(
        principal,
        request.reviewBasis.sessionId,
        request.reviewBasis.answerId,
      );
      if (canonical(resolved.source) !== canonical(request.source))
        throw new LearningError("REVISION_CONFLICT", 409);
      if (resolved.item.legacyStatus === "verified") {
        const recorded = await this.deps.repository.legacyReviewReceiptHash?.(
          ownerId,
          request.reviewBasis.answerId,
        );
        if (
          !recorded ||
          recorded.requestHash !== resolved.item.legacyReceiptHash ||
          recorded.receiptDigest !== resolved.item.legacyReceiptDigest ||
          resolved.item.taskId !== `site_${request.reviewBasis.answerId}`
        )
          throw new LearningError("REVISION_CONFLICT", 409);
        reviewLegacyTask = {
          taskId: resolved.item.taskId,
          receiptHash: recorded.requestHash,
          receiptDigest: recorded.receiptDigest,
        };
        reviewLegacyReceiptPayload = recorded.payload;
      }
    }
    let guided: GuidedContext | undefined;
    let followupWatermark: number | undefined;
    if (request.mode === "drill" && request.basis) {
      if (
        !this.deps.repository.reviewWatermark ||
        !this.deps.repository.activeFollowupSession
      )
        throw new LearningError("UNAVAILABLE", 503);
      // Qualification depends on the latest feedback and completed followups,
      // including changes in other sessions. Fence the owner operation log
      // before reading those inputs and recheck it in the creation batch.
      followupWatermark = await this.deps.repository.reviewWatermark(ownerId);
      const conflictSessionId =
        await this.deps.repository.activeFollowupSession(
          ownerId,
          request.basis,
        );
      if (conflictSessionId) {
        const receipt = await this.existing(
          ownerId,
          "open",
          request.operationId,
          hash,
        );
        if (receipt) {
          await this.owned(principal, receipt.sessionId);
          await this.actor(principal);
          return receipt;
        }
        throw new LearningError("REVISION_CONFLICT", 409, false, false, {
          reason: "active-followup",
          conflictSessionId,
        });
      }
      const parent = await this.owned(principal, request.basis.sessionId);
      const candidate = await this.followup(
        principal,
        parent,
        request.basis.answerId,
      );
      if (
        !candidate ||
        canonical(candidate.source) !== canonical(request.source)
      )
        throw new LearningError("SOURCE_UNAVAILABLE", 403);
      guided = {
        basis: candidate.basis,
        questionId: candidate.questionId,
        prompt: candidate.prompt,
        state: "answering",
      };
    }
    const now = this.now();
    const next: LearningSession = {
      ownerId,
      sessionId: crypto.randomUUID(),
      revision: crypto.randomUUID(),
      source,
      ...(request.mode ? { mode: request.mode } : {}),
      ...(guided ? { guided } : {}),
      ...(request.reviewBasis ? { reviewBasis: request.reviewBasis } : {}),
      ...(reviewLegacyTask ? { reviewLegacyTask } : {}),
      ...(understanding ? { understanding } : {}),
      answers: [],
      job: null,
      state: "active",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      retentionUntil: null,
    };
    try {
      return (
        await this.commit(
          principal,
          "open",
          request.operationId,
          hash,
          null,
          next,
          source,
          [
            ...(followupWatermark === undefined
              ? []
              : [
                  {
                    sql: "SELECT CASE WHEN COALESCE((SELECT MAX(rowid) FROM private_learning_operations WHERE owner_id=?),0)=? THEN 1 ELSE 0 END",
                    bindings: [ownerId, followupWatermark],
                  },
                  {
                    sql: "SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM private_learning_sessions WHERE owner_id=? AND state='active' AND json_extract(payload,'$.guided.basis.sessionId')=? AND json_extract(payload,'$.guided.basis.answerId')=? AND json_extract(payload,'$.guided.state') IN ('answering','needs_correction')) THEN 1 ELSE 0 END",
                    bindings: [
                      ownerId,
                      request.basis!.sessionId,
                      request.basis!.answerId,
                    ],
                  },
                ]),
            ...(reviewWatermark === undefined
              ? []
              : [
                  {
                    sql: "SELECT CASE WHEN COALESCE((SELECT MAX(rowid) FROM private_learning_operations WHERE owner_id=?),0)=? THEN 1 ELSE 0 END",
                    bindings: [ownerId, reviewWatermark],
                  },
                  {
                    sql: "SELECT CASE WHEN (SELECT revision FROM private_learning_review_preferences WHERE owner_id=?) IS ? THEN 1 ELSE 0 END",
                    bindings: [ownerId, reviewPreferenceRevision ?? null],
                  },
                  ...(reviewLegacyTask && request.reviewBasis
                    ? [
                        {
                          sql: "SELECT CASE WHEN (SELECT payload FROM workbench_snapshot WHERE id=?) IS ? THEN 1 ELSE 0 END",
                          bindings: [
                            "site-task-op:" +
                              ownerId +
                              ":" +
                              request.reviewBasis.answerId,
                            reviewLegacyReceiptPayload!,
                          ],
                        },
                      ]
                    : []),
                  ...(reviewTaskPayload === undefined
                    ? []
                    : [
                        {
                          sql: "SELECT CASE WHEN (SELECT payload FROM workbench_snapshot WHERE id=?) IS ? THEN 1 ELSE 0 END",
                          bindings: [
                            "site-tasks:" + ownerId,
                            reviewTaskPayload,
                          ],
                        },
                      ]),
                ]),
          ],
        )
      ).receipt;
    } catch (error) {
      if (
        followupWatermark !== undefined &&
        this.deps.repository.reviewWatermark
      ) {
        // A response can be lost after commit; never turn the same operation
        // into a new creation just because its own write advanced the fence.
        const receipt = await this.existing(
          ownerId,
          "open",
          request.operationId,
          hash,
        );
        if (receipt) {
          await this.owned(principal, receipt.sessionId);
          await this.actor(principal);
          return receipt;
        }
        const conflictSessionId =
          this.deps.repository.activeFollowupSession && request.basis
            ? await this.deps.repository.activeFollowupSession(
                ownerId,
                request.basis,
              )
            : null;
        if (conflictSessionId)
          throw new LearningError("REVISION_CONFLICT", 409, false, false, {
            reason: "active-followup",
            conflictSessionId,
          });
        if (
          (await this.deps.repository.reviewWatermark(ownerId)) !==
          followupWatermark
        )
          throw new LearningError("REVISION_CONFLICT", 409);
      }
      if (
        reviewWatermark !== undefined &&
        this.deps.repository.reviewWatermark
      ) {
        // A lost response may follow a committed batch: recover its exact
        // receipt before deciding whether the watermark fence rejected it.
        const receipt = await this.existing(
          ownerId,
          "open",
          request.operationId,
          hash,
        );
        if (receipt) {
          await this.actor(principal);
          return receipt;
        }
        if (
          (await this.deps.repository.reviewWatermark(ownerId)) !==
          reviewWatermark
        )
          throw new LearningError("REVISION_CONFLICT", 409);
        if (
          this.deps.repository.readReviewPreferences &&
          (await this.deps.repository.readReviewPreferences(ownerId))
            .revision !== reviewPreferenceRevision
        )
          throw new LearningError("REVISION_CONFLICT", 409);
        if (
          reviewTaskPayload !== undefined &&
          this.deps.reviewTasks &&
          (await this.deps.reviewTasks(principal)).payload !== reviewTaskPayload
        )
          throw new LearningError("REVISION_CONFLICT", 409);
      }
      throw error;
    }
  }
  // Display-only: one owned session row, one answer. Opening still verifies
  // the current source. This path never reads originals, remaining quota, or a model.
  async readFollowupContext(
    principal: TrustedPrincipal,
    sessionId: string,
    answerId: string,
  ) {
    const session = await this.owned(principal, parse(uuid, sessionId));
    account(principal, "own:learning:read");
    const value = followupContext(session, {
      sessionId: session.sessionId,
      answerId: parse(uuid, answerId),
    });
    await this.actor(principal);
    return value;
  }
  async readSession(principal: TrustedPrincipal, sessionId: string) {
    const value = await this.owned(principal, sessionId);
    account(principal, "own:learning:read");
    // The immutable saved source must remain intact, but viewing a person's
    // own answers is independent from eligibility for another paid action.
    const historicalFingerprint = await learningSourceFingerprint(
      value.source.selection,
      value.source.questions,
      value.source.qualificationRevision ?? null,
    );
    if (historicalFingerprint !== value.source.fingerprint)
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    let source: VerifiedSource | null = null;
    try {
      // owned() has just revalidated the actor after reading the session;
      // revalidate again below after the source read before returning data.
      // Avoid two identical intermediate authority reads on this read-only path.
      source = await timeLearning("source", () =>
        resolveLearningSource(
          this.deps.materials,
          principal,
          value.source.selection,
        ),
      );
    } catch (error) {
      if (
        !(error instanceof LearningError) ||
        !["SOURCE_UNAVAILABLE", "UNAVAILABLE"].includes(error.code)
      )
        throw error;
    }
    const sameVerifiedContent =
      source !== null &&
      (await learningSourceFingerprint(source.selection, source.questions)) ===
        (await learningSourceFingerprint(
          value.source.selection,
          value.source.questions,
        ));
    await this.actor(principal);
    return {
      ...structuredClone(value),
      ...(!sameVerifiedContent ||
      source?.fingerprint !== value.source.fingerprint
        ? { readOnly: true }
        : {}),
    };
  }

  async readMonitoring(
    principal: TrustedPrincipal,
    librarySource:
      readonly OwnedMaterial[] | (() => Promise<readonly OwnedMaterial[]>),
    courseId?: string,
  ): Promise<CourseMonitoring> {
    const ownerId = await this.actor(principal);
    if (courseId && !uuid.safeParse(courseId).success)
      throw new LearningError("INVALID_INPUT", 422);
    if (!this.deps.repository.monitoringSessions)
      throw new LearningError("UNAVAILABLE", 503);
    const [sessions, library] = await Promise.all([
      Promise.resolve().then(() =>
        this.deps.repository.monitoringSessions!(ownerId, 100),
      ),
      Promise.resolve().then(() =>
        typeof librarySource === "function" ? librarySource() : librarySource,
      ),
    ]);
    if (sessions.some((session) => session.ownerId !== ownerId))
      throw new LearningError("FORBIDDEN", 403, false, false, {
        reason: "session-owner-mismatch",
      });
    const materials: CourseMonitoring["materials"] = [];
    const chosen = library
      .slice(0, 100)
      .filter((material) => (courseId ? material.courseId === courseId : true));
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, chosen.length) }, async () => {
        while (cursor < chosen.length) {
          const material = chosen[cursor++];
          const row: CourseMonitoring["materials"][number] = {
            materialVersionId: material.materialVersionId,
            title: material.displayName ?? material.filename,
            courseId: material.courseId ?? null,
            available: false,
            evidence: [],
            evidenceLimited: false,
            sourceExcluded: false,
            points: [],
          };
          let metadata: LearningSourceSnapshot | null | undefined;
          try {
            metadata = await this.deps.materials.learningSourceMetadata?.(
              principal,
              material.materialVersionId,
            );
          } catch (error) {
            if (
              !(error instanceof LearningError) ||
              error.code !== "SOURCE_UNAVAILABLE"
            )
              throw error;
            if (error.reason === "session-owner-mismatch")
              throw new LearningError("FORBIDDEN", 403, false, false, {
                reason: "session-owner-mismatch",
              });
            row.title = "这份资料暂时无法核对";
            row.courseId = null;
            try {
              console.warn(
                JSON.stringify({
                  step: "learning_monitor_material",
                  reason: error.reason ?? "source-unavailable",
                }),
              );
            } catch {
              /* Diagnostics must not replace the original result. */
            }
          }
          if (metadata?.availability.available && metadata.initialQuestions) {
            const set = metadata.initialQuestions;
            const eligibleSessions: LearningSession[] = [];
            const materialSessions = sessions.filter(
              (s) =>
                s.state === "active" &&
                s.mode !== "drill" &&
                s.mode !== "understanding" &&
                !s.guided &&
                s.source.selection.materialVersionId ===
                  material.materialVersionId,
            );
            for (const session of materialSessions) {
              try {
                const current = await resolveLearningSource(
                  {
                    ...this.deps.materials,
                    learningSourceSnapshot: async () => metadata,
                  },
                  principal,
                  session.source.selection,
                );
                if (current.fingerprint === session.source.fingerprint)
                  eligibleSessions.push(session);
              } catch (error) {
                if (
                  !(error instanceof LearningError) ||
                  error.code !== "SOURCE_UNAVAILABLE"
                )
                  throw error;
              }
            }
            row.available = true;
            row.sourceExcluded =
              materialSessions.length > eligibleSessions.length;
            const evidence = learningEvidence(eligibleSessions);
            row.evidence = evidence.slice(0, 20);
            row.evidenceLimited = evidence.length > row.evidence.length;
            const answersByQuestion = new Map<
              string,
              Array<{
                session: LearningSession;
                answer: LearningSession["answers"][number];
              }>
            >();
            for (const session of eligibleSessions) {
              for (const answer of session.answers.slice().reverse()) {
                const records = answersByQuestion.get(answer.questionId) ?? [];
                records.push({ session, answer });
                answersByQuestion.set(answer.questionId, records);
              }
            }
            row.points = set.questions.map((question) => {
              const records = (
                answersByQuestion.get(question.questionId) ?? []
              ).sort((a, b) =>
                b.answer.savedAt.localeCompare(a.answer.savedAt),
              );
              const latest = records[0];
              const unanswered = Boolean(
                latest &&
                latest.answer.kind !== "dont_know" &&
                !latest.answer.text.trim(),
              );
              const pending = Boolean(
                latest &&
                !hasConfirmedGrade(latest.answer) &&
                latest.answer.kind !== "dont_know" &&
                !unanswered,
              );
              const grade = hasConfirmedGrade(latest?.answer)
                ? latest.answer.grade
                : null;
              return {
                questionId: question.questionId,
                prompt: question.prompt.slice(0, 180),
                pending,
                state:
                  !latest || unanswered
                    ? sessions.length === 100
                      ? ("unknown" as const)
                      : ("untested" as const)
                    : !grade
                      ? ("pending" as const)
                      : grade.verdict === "correct"
                        ? ("initial" as const)
                        : ("review" as const),
                sessionId: latest?.session.sessionId ?? null,
                answerId: latest?.answer.answerId ?? null,
                reviewAnswerIds: records
                  .filter(
                    (r) =>
                      hasConfirmedGrade(r.answer) &&
                      r.answer.grade?.report?.review,
                  )
                  .map((r) => r.answer.answerId),
                lastAt: latest?.answer.savedAt ?? null,
                feedback: grade?.feedback.slice(0, 300) ?? null,
                sources: question.sources.map((source) => ({
                  page: source.page,
                  ...(source.unit ? { unit: source.unit } : {}),
                })),
              };
            });
          }
          materials.push(row);
        }
      }),
    );
    await this.actor(principal);
    materials.sort((a, b) => a.title.localeCompare(b.title));
    return {
      materials,
      historyLimited: sessions.length === 100,
      materialsLimited: library.length > 100,
      updatedAt: this.now(),
    };
  }
  async readMasteryDashboard(
    principal: TrustedPrincipal,
    librarySource:
      readonly OwnedMaterial[] | (() => Promise<readonly OwnedMaterial[]>),
    courseId?: string,
  ): Promise<MasteryDashboard> {
    const ownerId = await this.actor(principal);
    if (courseId && !uuid.safeParse(courseId).success)
      throw new LearningError("INVALID_INPUT", 422);
    if (
      !this.deps.repository.dashboardAnswerFacts ||
      !this.deps.repository.dashboardQuestionCounts
    )
      throw new LearningError("UNAVAILABLE", 503);
    const [answerRows, library, questionRows, snapshot] = await Promise.all([
      Promise.resolve().then(() =>
        this.deps.repository.dashboardAnswerFacts!(ownerId),
      ),
      Promise.resolve().then(() =>
        typeof librarySource === "function" ? librarySource() : librarySource,
      ),
      Promise.resolve().then(() =>
        this.deps.repository.dashboardQuestionCounts!(ownerId),
      ),
      this.deps.reviewTasks?.(principal),
    ]);
    if (snapshot && snapshot.state.ownerId !== ownerId)
      throw new LearningError("FORBIDDEN", 403);
    if (answerRows.facts.some((fact) => fact.ownerId !== ownerId))
      throw new LearningError("FORBIDDEN", 403, false, false, {
        reason: "session-owner-mismatch",
      });
    const questionCount = new Map(
      questionRows.map((row) => [row.materialVersionId, row.questionCount]),
    );
    const chosen = library
      .filter((material) => (courseId ? material.courseId === courseId : true))
      .slice(0, 100)
      .map((material) => ({
        materialVersionId: material.materialVersionId,
        title: material.displayName ?? material.filename,
        courseId: material.courseId ?? null,
        sourceReady: material.sourceReady ?? null,
        questionCount: questionCount.get(material.materialVersionId) ?? null,
      }));
    const allowed = new Set(chosen.map((row) => row.materialVersionId));
    // A grade's review options are suggestions. Only a live, dated task
    // supplies a deadline, including edits made since accepting it.
    const reviewDates = new Map<string, string[]>();
    const legacy = new Map(
      answerRows.facts
        .filter(
          (fact) =>
            fact.mode === "recall" &&
            fact.reviewGeneratedAt &&
            allowed.has(fact.materialVersionId),
        )
        .map((fact) => ["site_" + fact.answerId, fact]),
    );
    const verifyLegacy = this.legacyVerifier(principal, ownerId);
    for (const task of snapshot?.state.tasks ?? []) {
      if (task.archived || task.completed) continue;
      const due = taskDuePresentation(task.due);
      if (!due) continue;
      let materialId = task.reviewLink?.materialVersionId;
      if (!materialId) {
        const fact = legacy.get(task.id ?? task.pageId ?? "");
        if (!fact || !(await verifyLegacy(fact.sessionId, fact.answerId)))
          continue;
        materialId = fact.materialVersionId;
      }
      if (!allowed.has(materialId)) continue;
      const dates = reviewDates.get(materialId) ?? [];
      dates.push(due.date);
      reviewDates.set(materialId, dates);
    }
    await this.actor(principal);
    return projectMasteryDashboard({
      ownerId,
      reviewDates: snapshot ? reviewDates : undefined,
      materials: chosen.sort((a, b) => a.title.localeCompare(b.title)),
      facts: answerRows.facts.filter((fact) =>
        allowed.has(fact.materialVersionId),
      ),
      factsLimited: answerRows.limited,
      materialsLimited: library.length > 100,
      updatedAt: this.now(),
    });
  }
  async reviewSelection(principal: TrustedPrincipal, answerId: string) {
    const ownerId = await this.actor(principal);
    if (!this.deps.repository.answerSession)
      throw new LearningError("UNAVAILABLE", 503);
    const stored = await this.deps.repository.answerSession(
      ownerId,
      parse(uuid, answerId),
    );
    if (!stored || stored.ownerId !== ownerId)
      throw new LearningError("NOT_FOUND", 404);
    const session = await this.readSession(principal, stored.sessionId);
    const answer = session.answers.find((a) => a.answerId === answerId);
    if (
      session.state !== "active" ||
      session.readOnly ||
      session.mode === "drill" ||
      session.mode === "understanding" ||
      !answer?.grade?.report?.review
    )
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    await this.actor(principal);
    return { ...session.source.selection, questionIds: [answer.questionId] };
  }
  // Resolve the exact saved question against its original current version.
  // Merely possessing an answer ID never authorizes another user's source.
  private async resolveReviewTarget(
    principal: TrustedPrincipal,
    sessionId: string,
    answerId: string,
  ) {
    const session = await this.readSession(principal, parse(uuid, sessionId));
    const answer = session.answers.find(
      (item) => item.answerId === parse(uuid, answerId),
    );
    if (
      session.state !== "active" ||
      session.readOnly ||
      session.mode === "drill" ||
      session.mode === "understanding" ||
      session.guided ||
      !answer ||
      !(answer.kind === "dont_know" || (answer.text.trim() && answer.grade)) ||
      !session.source.questions.some(
        (question) => question.questionId === answer.questionId,
      )
    )
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const today = new Date(Date.parse(this.now()) + 8 * 3600000)
      .toISOString()
      .slice(0, 10);
    const end = new Date(Date.parse(today + "T00:00:00Z") + 61 * 86400000)
      .toISOString()
      .slice(0, 10);
    const plan = await this.readReviewPlan(principal, today, end, true, {
      sessionId,
      answerId,
    });
    const active = plan.reviews.find(
      (item) => item.sessionId === sessionId && item.answerId === answerId,
    );
    if (
      !active ||
      active.legacyStatus === "previous" ||
      active.legacyStatus === "uncertain"
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    await this.actor(principal);
    return {
      source: { ...session.source.selection, questionIds: [answer.questionId] },
      item: active,
    };
  }
  async reviewLegacyTaskTarget(principal: TrustedPrincipal, answerId: string) {
    const ownerId = await this.actor(principal);
    if (!this.deps.repository.answerSession)
      throw new LearningError("UNAVAILABLE", 503);
    const session = await this.deps.repository.answerSession(
      ownerId,
      parse(uuid, answerId),
    );
    if (!session || session.ownerId !== ownerId)
      throw new LearningError("NOT_FOUND", 404);
    const resolved = await this.resolveReviewTarget(
      principal,
      session.sessionId,
      answerId,
    );
    if (
      resolved.item.legacyStatus !== "verified" ||
      resolved.item.taskId !== `site_${answerId}`
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    await this.actor(principal);
    return { source: resolved.source, sessionId: session.sessionId };
  }
  async readReviewAttempt(
    principal: TrustedPrincipal,
    sessionId: string,
    answerId: string,
  ) {
    const ownerId = await this.actor(principal);
    const basis = await this.readSession(principal, parse(uuid, sessionId));
    parse(uuid, answerId);
    if (!basis.answers.some((answer) => answer.answerId === answerId))
      throw new LearningError("NOT_FOUND", 404);
    const operationId = await reviewOperationId(ownerId, sessionId, answerId);
    const receipt = await this.deps.repository.operation(
      ownerId,
      "open",
      operationId,
    );
    if (!receipt) {
      await this.actor(principal);
      return { sessionId: null };
    }
    const attempt = await this.readSession(principal, receipt.sessionId);
    if (
      attempt.reviewBasis?.sessionId !== sessionId ||
      attempt.reviewBasis.answerId !== answerId
    )
      throw new LearningError("UNAVAILABLE", 503);
    await this.actor(principal);
    return { sessionId: attempt.sessionId };
  }
  async reviewTarget(
    principal: TrustedPrincipal,
    sessionId: string,
    answerId: string,
  ) {
    return (await this.resolveReviewTarget(principal, sessionId, answerId))
      .source;
  }
  async readReviewResults(principal: TrustedPrincipal, sessionId: string) {
    const session = await this.readSession(principal, parse(uuid, sessionId));
    const today = new Date(Date.parse(this.now()) + 8 * 3600000)
      .toISOString()
      .slice(0, 10);
    const available = !session.readOnly && session.state === "active";
    const snapshot = available
      ? await this.deps.reviewTasks?.(principal)
      : undefined;
    const plan = available
      ? await this.readReviewPlan(
          principal,
          today,
          today,
          true,
          undefined,
          snapshot,
        )
      : null;
    const tasks = snapshot?.state.tasks ?? [];
    const basis = session.reviewBasis;
    const roundTask =
      basis &&
      tasks.find((t) =>
        t.reviewLink
          ? t.reviewLink.sessionId === basis.sessionId &&
            t.reviewLink.answerId === basis.answerId
          : session.reviewLegacyTask &&
            (t.id ?? t.pageId) === session.reviewLegacyTask.taskId,
      );
    const status = (t: (typeof tasks)[number]) =>
      t.archived
        ? ("archived" as const)
        : t.completed
          ? ("completed" as const)
          : ("open" as const);
    const group = roundTask?.reviewLink?.shortReviewId;
    const due = taskDuePresentation(roundTask?.due)?.date;
    // Resolve a sibling from the verified live plan. New obligations,
    // cancelled items and tasks moved to a different day never qualify.
    const next =
      available &&
      basis &&
      group &&
      due &&
      due <= today &&
      roundTask?.completed &&
      !roundTask.archived &&
      session.answers.some(
        (a) =>
          a.kind === "dont_know" || session.job?.answerIds.includes(a.answerId),
      )
        ? plan?.reviews.find(
            (item) =>
              item.sessionId === basis.sessionId &&
              item.answerId !== basis.answerId &&
              item.scheduled &&
              item.scheduledDate === due &&
              item.materialVersionId ===
                session.source.selection.materialVersionId &&
              tasks.some(
                (t) =>
                  !t.completed &&
                  !t.archived &&
                  (t.id ?? t.pageId) === item.taskId &&
                  t.reviewLink?.sessionId === item.sessionId &&
                  t.reviewLink.answerId === item.answerId &&
                  t.reviewLink.shortReviewId === group,
              ),
          )
        : undefined;
    const round =
      basis && snapshot
        ? {
            round: roundTask ? status(roundTask) : ("unscheduled" as const),
            ...(next
              ? {
                  nextReview: {
                    sessionId: next.sessionId,
                    answerId: next.answerId,
                  },
                }
              : {}),
          }
        : {};
    return {
      results: session.answers.map((answer) => {
        if (!available)
          return { answerId: answer.answerId, state: "unavailable" as const };
        if (answer.kind !== "dont_know" && !answer.grade)
          return {
            answerId: answer.answerId,
            ...round,
            state:
              answer.text.trim() &&
              session.job?.answerIds.includes(answer.answerId) &&
              ["queued", "running", "validated"].includes(session.job.state)
                ? ("pending" as const)
                : ("no_plan" as const),
          };
        const item = plan!.reviews.find(
          (row) =>
            row.sessionId === sessionId && row.answerId === answer.answerId,
        );
        if (!item) {
          const selection = session.source.selection;
          const sameQuestion = tasks.filter(
            (t) =>
              t.reviewLink &&
              t.reviewLink.materialVersionId === selection.materialVersionId &&
              t.reviewLink.setId === selection.setId &&
              t.reviewLink.setRevision === selection.setRevision &&
              t.reviewLink.questionId === answer.questionId,
          );
          const existing =
            sameQuestion.find(
              (t) =>
                t.reviewLink?.sessionId === sessionId &&
                t.reviewLink.answerId === answer.answerId,
            ) ?? sameQuestion.find((t) => !t.completed && !t.archived);
          return {
            ...round,
            answerId: answer.answerId,
            state: "no_plan" as const,
            ...(existing
              ? {
                  taskStatus: status(existing),
                  taskId: existing.id ?? existing.pageId,
                  scheduledDate: taskDuePresentation(existing.due)?.date,
                }
              : {}),
          };
        }
        return {
          answerId: answer.answerId,
          ...round,
          state: "ready" as const,
          date: item.date,
          reason: item.intervalDays
            ? `独立答对，建议间隔 ${item.intervalDays} 天`
            : item.reason,
          scheduled: item.scheduled,
          ...(item.scheduled && item.taskId
            ? {
                shortReviewId: tasks.find(
                  (t) => (t.id ?? t.pageId) === item.taskId,
                )?.reviewLink?.shortReviewId,
              }
            : {}),
          ...(item.legacyStatus ? { legacyStatus: item.legacyStatus } : {}),
          ...(item.legacyTaskId ? { legacyTaskId: item.legacyTaskId } : {}),
          deferReason: item.deferReason,
          ...(item.scheduledDate ? { scheduledDate: item.scheduledDate } : {}),
          ...(item.taskId ? { taskId: item.taskId } : {}),
        };
      }),
    };
  }
  async readReviewResult(
    principal: TrustedPrincipal,
    sessionId: string,
    answerId: string,
  ) {
    const parsedId = parse(uuid, answerId);
    const result = (
      await this.readReviewResults(principal, sessionId)
    ).results.find((row) => row.answerId === parsedId);
    if (!result) throw new LearningError("NOT_FOUND", 404);
    const { answerId: _answerId, ...value } = result;
    void _answerId;
    return value;
  }
  async prepareReviewTask(
    principal: TrustedPrincipal,
    input: unknown,
    library: readonly OwnedMaterial[],
  ) {
    const request = parse(
      z
        .object({
          operationId: uuid,
          sessionId: uuid,
          answerId: uuid,
          date: z.string(),
          shortReviewId: uuid.optional(),
        })
        .strict(),
      input,
    );
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    account(principal, "own:tasks:write");
    const today = new Date(Date.parse(this.now()) + 8 * 3600000)
      .toISOString()
      .slice(0, 10);
    if (!validCalendarRange(request.date, request.date) || request.date < today)
      throw new LearningError("INVALID_INPUT", 422);
    if (
      !this.deps.repository.reviewWatermark ||
      !this.deps.repository.readReviewPreferences ||
      !this.deps.reviewTasks
    )
      throw new LearningError("UNAVAILABLE", 503);
    const watermark = await this.deps.repository.reviewWatermark(ownerId);
    const preferences =
      await this.deps.repository.readReviewPreferences(ownerId);
    const taskSnapshot = await this.deps.reviewTasks(principal);
    const currentPlan = await this.readReviewPlan(
      principal,
      today,
      today,
      true,
      undefined,
      taskSnapshot,
    );
    const entry = currentPlan.reviews.find(
      (item) =>
        item.sessionId === request.sessionId &&
        item.answerId === request.answerId,
    );
    if (
      !entry ||
      entry.scheduled ||
      entry.legacyStatus === "previous" ||
      entry.legacyStatus === "uncertain"
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    const selection = await this.reviewTarget(
      principal,
      request.sessionId,
      request.answerId,
    );
    const session = await this.readSession(principal, request.sessionId);
    if (request.shortReviewId) {
      const answer = latestAnswers(session).get(entry.questionId);
      if (
        !answer ||
        answer.answerId !== request.answerId ||
        !shortReviewReason(answer) ||
        request.date !== entry.date
      )
        throw new LearningError("REVISION_CONFLICT", 409);
      // The first answer anchors at most one companion. Never group by
      // date/title alone or silently reuse a task that was edited elsewhere.
      if (request.shortReviewId !== request.answerId) {
        const members = taskSnapshot.state.tasks.filter(
          (t) =>
            t.reviewLink?.sessionId === request.sessionId &&
            t.reviewLink.shortReviewId === request.shortReviewId,
        );
        const first = members[0];
        if (
          members.length !== 1 ||
          first.reviewLink?.answerId !== request.shortReviewId ||
          first.completed ||
          first.archived ||
          first.due !== request.date ||
          first.reviewLink.materialVersionId !== selection.materialVersionId ||
          first.reviewLink.setId !== selection.setId ||
          first.reviewLink.setRevision !== selection.setRevision ||
          !currentPlan.reviews.some(
            (row) =>
              row.sessionId === request.sessionId &&
              row.answerId === request.shortReviewId &&
              row.scheduled &&
              row.scheduledDate === request.date,
          )
        )
          throw new LearningError("REVISION_CONFLICT", 409);
      }
    }
    const current = await this.source(principal, session.source.selection);
    if (current.fingerprint !== session.source.fingerprint || session.readOnly)
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const material = library.find(
      (item) => item.materialVersionId === selection.materialVersionId,
    );
    const question = current.questions.find(
      (item) => item.questionId === selection.questionIds[0],
    );
    if (!material || !question)
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const sourceChecks = await this.deps.commitGuard.checks(principal, current);
    if (!sourceChecks.length) throw new LearningError("UNAVAILABLE", 503);
    await this.actor(principal);
    return {
      taskInput: {
        opId: request.operationId,
        kind: "create" as const,
        patch: {
          title: (
            "复测 · " +
            (material.displayName ?? material.filename) +
            " · " +
            question.prompt
          ).slice(0, 200),
          due: request.date,
          start: null,
          courseIds: material.courseId ? [material.courseId] : [],
          type: "事务",
          optional: false,
        },
      },
      options: {
        conflictingLegacyReview: (
          ids: readonly string[],
          links: readonly ReviewTaskLink[],
        ) => this.conflictingLegacyReview(principal, ids, links),
        reviewLink: {
          version: 1 as const,
          materialVersionId: selection.materialVersionId,
          setId: selection.setId,
          setRevision: selection.setRevision,
          questionId: selection.questionIds[0],
          sessionId: request.sessionId,
          answerId: request.answerId,
          ...(request.shortReviewId
            ? { shortReviewId: request.shortReviewId }
            : {}),
        },
        checks: [
          ...sourceChecks,
          {
            sql: "SELECT CASE WHEN COALESCE((SELECT MAX(rowid) FROM private_learning_operations WHERE owner_id=?),0)=? THEN 1 ELSE 0 END",
            bindings: [ownerId, watermark],
          },
          {
            sql: "SELECT CASE WHEN (SELECT revision FROM private_learning_review_preferences WHERE owner_id=?) IS ? THEN 1 ELSE 0 END",
            bindings: [ownerId, preferences.revision],
          },
        ],
        preChecks: [
          {
            sql: "SELECT CASE WHEN (SELECT payload FROM workbench_snapshot WHERE id=?) IS ? THEN 1 ELSE 0 END",
            bindings: ["site-tasks:" + ownerId, taskSnapshot.payload],
          },
        ],
      },
    };
  }
  async reviewTaskInput(
    principal: TrustedPrincipal,
    input: unknown,
    library: readonly OwnedMaterial[],
  ) {
    if (
      principal.kind !== "account" ||
      !principal.capabilities.includes("own:learning:read")
    )
      throw new LearningError("FORBIDDEN", 403);
    const request = parse(
      z
        .object({
          sessionId: uuid,
          answerId: uuid,
          choice: z.number().int().min(0).max(2),
        })
        .strict(),
      input,
    );
    const session = await this.readSession(principal, request.sessionId);
    return this.reviewTaskInputFromSession(
      principal,
      request,
      library,
      session,
    );
  }
  private async reviewTaskInputFromSession(
    principal: TrustedPrincipal,
    request: { sessionId: string; answerId: string; choice: number },
    library: readonly OwnedMaterial[],
    session: LearningSession & { readOnly?: boolean },
  ) {
    if (
      session.state !== "active" ||
      session.readOnly ||
      session.mode === "drill" ||
      session.mode === "understanding"
    )
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const answer = session.answers.find((a) => a.answerId === request.answerId);
    const plan = answer?.grade?.report?.review;
    if (!answer || !plan) throw new LearningError("INVALID_INPUT");
    const due = reviewTime(plan, request.choice);
    if (!due) throw new LearningError("INVALID_INPUT");
    const material = library.find(
      (m) => m.materialVersionId === session.source.selection.materialVersionId,
    );
    if (!material) throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const option = plan.options[request.choice];
    const question = session.source.questions.find(
      (q) => q.questionId === answer.questionId,
    )!;
    await this.actor(principal);
    return {
      replayOnly: Date.parse(due) <= Date.parse(this.now()),
      taskInput: legacyCreationInput(
        answer.answerId,
        (
          "复测 · " +
          (material.displayName ?? material.filename) +
          " · " +
          question.prompt
        ).slice(0, 200),
        material.courseId ? [material.courseId] : [],
        due,
        option.durationMinutes,
      ),
    };
  }
  async readQuestionCoverage(
    principal: TrustedPrincipal,
    materialVersionId: string,
  ) {
    const ownerId = await this.actor(principal);
    account(principal, "own:learning:read");
    parse(uuid, materialVersionId);
    const { repository, materials } = this.deps;
    if (!repository.coveredQuestionIds || !materials.learningSourceMetadata)
      throw new LearningError("UNAVAILABLE", 503);
    const source = await materials.learningSourceMetadata(
      principal,
      materialVersionId,
    );
    const set = initialSetSchema.safeParse(source?.initialQuestions);
    if (
      !source?.availability.available ||
      source.availability.materialVersionId !== materialVersionId ||
      source.availability.initialQuestions !== "ready" ||
      !set.success ||
      set.data.materialVersionId !== materialVersionId ||
      set.data.provenance === "private_pages"
    )
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const target = {
      materialVersionId,
      setId: set.data.setId,
      setRevision: set.data.revision,
    };
    const covered = new Set(
      await repository.coveredQuestionIds(ownerId, target),
    );
    await withLiveIdentityRead(() => this.actor(principal));
    return {
      ownerId,
      ...target,
      questionIds: set.data.questions
        .map((q) => q.questionId)
        .filter((id) => covered.has(id)),
    };
  }
  async readHistory(
    principal: TrustedPrincipal,
    limit = 50,
    summaries = false,
    understanding = false,
    pagination?:
      | {
          materialVersionId?: string;
          cursor?: FollowupHistoryCursor;
          nextCursor: FollowupHistoryCursor | null;
        }
      | { updatedAt: string; sessionId: string },
    includeContinuation = false,
    includeFollowups = false,
  ) {
    const page =
      pagination && "nextCursor" in pagination ? pagination : undefined;
    const before =
      pagination && "updatedAt" in pagination ? pagination : undefined;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new LearningError("INVALID_INPUT");
    const ownerId = await this.actor(principal);
    if (
      page?.materialVersionId &&
      !uuid.safeParse(page.materialVersionId).success
    )
      throw new LearningError("INVALID_INPUT", 422);
    if (
      page?.cursor &&
      (!followupHistoryCursorSchema.safeParse(page.cursor).success ||
        page.cursor.ownerId !== ownerId ||
        page.cursor.materialVersionId !== (page.materialVersionId ?? null))
    )
      throw new LearningError("INVALID_INPUT", 422);
    account(principal, "own:learning:read");
    const repository = this.deps.repository;
    if (page && (!summaries || !repository.historySummaries || limit >= 100))
      throw new LearningError("UNAVAILABLE", 503);
    if (!summaries || !repository.historySummaries) {
      const history = await repository.history(
        ownerId,
        limit,
        understanding ? "understanding" : "practice",
        before,
      );
      await withLiveIdentityRead(() => this.actor(principal));
      return history.filter(
        (e) => (e.mode === "understanding") === understanding,
      );
    }
    const fetched = (
      await repository.historySummaries(
        ownerId,
        page ? limit + 1 : limit,
        page ? "drill" : understanding ? "understanding" : "practice",
        page
          ? {
              materialVersionId: page.materialVersionId,
              cursor: page.cursor,
              activeOnly: true,
            }
          : { before, includeFollowups: includeFollowups && !understanding },
      )
    ).filter((e) => (e.entry.mode === "understanding") === understanding);
    const rows = page ? fetched.slice(0, limit) : fetched;
    if (page && fetched.length > limit) {
      const last = rows.at(-1)!.entry;
      page.nextCursor = {
        ownerId,
        materialVersionId: page.materialVersionId ?? null,
        updatedAt: last.updatedAt,
        sessionId: last.sessionId,
      };
    }
    const resolver = this.deps.materials.learningSourceMetadata;
    const versions = [
      ...new Set(rows.map((row) => row.source.selection.materialVersionId)),
    ];
    const metadata = new Map<string, LearningSourceSnapshot | null>();
    // Bound the metadata fan-out; each distinct version is read once in this
    // request. There are no per-session detail reads or original-object reads.
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(6, versions.length) }, async () => {
        while (cursor < versions.length) {
          const id = versions[cursor++];
          try {
            metadata.set(
              id,
              resolver
                ? await timeLearning("source", () =>
                    resolver.call(this.deps.materials, principal, id),
                  )
                : null,
            );
          } catch (error) {
            if (
              !(error instanceof LearningError) ||
              !["SOURCE_UNAVAILABLE", "UNAVAILABLE"].includes(error.code)
            )
              throw error;
            metadata.set(id, null);
          }
        }
      }),
    );
    const history = await Promise.all(
      rows.map(async (row) => {
        const snapshot =
          metadata.get(row.source.selection.materialVersionId) ?? null;
        const summary: LearningHistorySummary = {
          ...(row.status ? { status: row.status } : {}),
          ...(row.followupState ? { followupState: row.followupState } : {}),
          ...(row.incorrectQuestions
            ? { incorrectQuestions: row.incorrectQuestions }
            : {}),
          ...((page || includeContinuation) && row.followupPrompt
            ? { followupPrompt: row.followupPrompt }
            : {}),
          ...(page && row.basis ? { basis: row.basis } : {}),
          ...(understanding && row.understandingQuestion
            ? {
                understandingQuestion: row.understandingQuestion,
                ...(row.understandingHistory
                  ? {
                      understandingHistory: {
                        ...row.understandingHistory,
                        topic: "",
                      },
                    }
                  : {}),
                ...(row.understandingPage
                  ? { understandingPage: row.understandingPage }
                  : {}),
                ...(row.understandingCheck
                  ? {
                      understandingCheck: row.understandingCheck,
                      ...(row.understandingAssistance
                        ? {
                            understandingAssistance:
                              row.understandingAssistance,
                          }
                        : {}),
                    }
                  : {}),
              }
            : {}),
          materialVersionId: row.source.selection.materialVersionId,
          materialTitle: null,
          answeredQuestions: row.answeredQuestions,
          ...(row.dontKnowQuestions !== undefined
            ? { dontKnowQuestions: row.dontKnowQuestions }
            : {}),
          ...(row.gradedQuestions !== undefined
            ? { gradedQuestions: row.gradedQuestions }
            : {}),
          totalQuestions: row.totalQuestions,
          hasFeedback: row.hasFeedback,
          sourceAvailable: false,
          readOnly: true,
          ...(includeContinuation && row.jobOperationId !== undefined
            ? { jobOperationId: row.jobOperationId }
            : {}),
        };
        // This owner-scoped display name does not depend on the current
        // question set matching the one used by a historical session.
        if (snapshot?.title !== undefined) {
          const title = z
            .string()
            .trim()
            .min(1)
            .max(200)
            .safeParse(snapshot.title);
          if (!title.success) throw new LearningError("UNAVAILABLE", 503);
          summary.materialTitle = title.data;
        }
        // Followup history is a saved-session index. Opening still verifies
        // the source; this page must not wait on that heavy read.
        if (!page)
          try {
            const current = await resolveLearningSource(
              {
                ...this.deps.materials,
                learningSourceSnapshot: async () => snapshot,
              },
              principal,
              row.source.selection,
            );
            const historical = await learningSourceFingerprint(
              row.source.selection,
              row.source.questions,
              row.source.qualificationRevision ?? null,
            );
            if (
              historical !== row.source.fingerprint ||
              (await learningSourceFingerprint(
                current.selection,
                current.questions,
              )) !==
                (await learningSourceFingerprint(
                  row.source.selection,
                  row.source.questions,
                ))
            )
              throw new LearningError("SOURCE_UNAVAILABLE", 403);
            summary.sourceAvailable = true;
            // Only add the excerpt preview after verifying current access
            // and the original source fingerprint for this owner.
            if (understanding && row.understandingHistory) {
              summary.understandingHistory = row.understandingHistory;
              if (row.understandingTopic)
                summary.understandingTopic = row.understandingTopic;
            }
            summary.readOnly = current.fingerprint !== row.source.fingerprint;
            if (
              includeFollowups &&
              !summary.readOnly &&
              row.entry.state === "active" &&
              row.availableFollowups !== undefined
            )
              summary.availableFollowups = row.availableFollowups;
          } catch (error) {
            if (
              !(error instanceof LearningError) ||
              error.code !== "SOURCE_UNAVAILABLE"
            )
              throw error;
          }
        if (includeContinuation && row.continuation) {
          summary.continuation = summary.readOnly
            ? { ...row.continuation, action: "history" }
            : row.continuation;
        }
        return { ...row.entry, summary };
      }),
    );
    await withLiveIdentityRead(() => this.actor(principal));
    return history;
  }
  async readFollowupHistoryPage(
    principal: TrustedPrincipal,
    materialVersionId?: string,
    cursor?: FollowupHistoryCursor,
  ) {
    const page: {
      materialVersionId?: string;
      cursor?: FollowupHistoryCursor;
      nextCursor: FollowupHistoryCursor | null;
    } = { materialVersionId, cursor, nextCursor: null };
    const history = await this.readHistory(principal, 20, true, false, page);
    return { history, nextCursor: page.nextCursor };
  }
  async remaining(principal: TrustedPrincipal) {
    const ownerId = account(principal);
    const remaining = await this.deps.remaining?.(ownerId).catch(() => null);
    await withLiveIdentityRead(() => this.actor(principal));
    return remaining;
  }
  private async mutation(
    principal: TrustedPrincipal,
    route: string,
    request: z.infer<typeof mutationSchema>,
    hash: string,
  ) {
    const old = await this.owned(principal, request.sessionId);
    const receipt = await this.existing(
      old.ownerId,
      route,
      request.operationId,
      hash,
    );
    if (receipt) {
      if (!["cancel", "archive", "recover"].includes(route)) {
        const source = await this.source(principal, old.source.selection);
        if (source.fingerprint !== old.source.fingerprint)
          throw new LearningError("SOURCE_UNAVAILABLE", 403);
      }
      await this.actor(principal);
      return { old, receipt };
    }
    if (old.revision !== request.expectedRevision)
      throw new LearningError("REVISION_CONFLICT", 409);
    return { old, receipt: null };
  }
  async setFollowupState(
    principal: TrustedPrincipal,
    input: unknown,
    route: "pause" | "end" | "resume",
  ): Promise<Receipt> {
    const request = parse(mutationSchema, input);
    const hash = await requestHash(request);
    const { old, receipt } = await this.mutation(
      principal,
      route,
      request,
      hash,
    );
    if (receipt) return receipt;
    if (
      old.state !== "active" ||
      !old.guided ||
      old.guided.state === "passed" ||
      (old.job && ["queued", "running", "validated"].includes(old.job.state)) ||
      (route === "resume" ? !old.followupState : !!old.followupState)
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    const next = this.next(old);
    if (route === "resume") delete next.followupState;
    else next.followupState = route === "pause" ? "paused" : "ended";
    return (
      await this.commit(principal, route, request.operationId, hash, old, next)
    ).receipt;
  }
  async saveAnswer(
    principal: TrustedPrincipal,
    input: unknown,
  ): Promise<Receipt> {
    const request = parse(saveSchema, input),
      hash = await requestHash(request);
    const { old, receipt } = await this.mutation(
      principal,
      "save",
      request,
      hash,
    );
    if (receipt) return receipt;
    if (old.state !== "active" || old.followupState)
      throw new LearningError("REVISION_CONFLICT", 409);
    const guidedUnknown =
      old.mode === "drill" && request.answerKind === "dont_know";
    if (
      (request.answerKind === "dont_know" || request.answer.length === 0) &&
      (old.mode === "understanding" ||
        old.understanding ||
        ((old.mode === "drill" || old.guided) && !guidedUnknown))
    )
      throw new LearningError("INVALID_INPUT", 422);
    // A delayed autosave is not consent to cancel submitted grading. Keep the
    // claimed answers/result and uncertain delivery intact until resolved.
    if (
      ((request.draft === true || guidedUnknown) &&
        archiveBlockedByGrade(old.job) &&
        // A new guided version never clears the old job or replaces its answer.
        !(
          old.guided &&
          request.answer.trim() &&
          !guidedUnknown &&
          old.job?.answerIds.every(
            (id) =>
              old.answers.find((a) => a.answerId === id)?.text.trim() !==
              request.answer.trim(),
          )
        )) ||
      (old.job && ["queued", "running", "validated"].includes(old.job.state))
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    if (
      old.understanding &&
      (archiveBlockedByGrade(old.job) ||
        (!old.understanding.checkPrompt &&
          (old.answers.some((a) => a.grade?.understanding) ||
            request.answer !== old.understanding.question)))
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    if (old.guided?.state === "passed")
      throw new LearningError("REVISION_CONFLICT", 409);
    if (!old.source.questions.some((q) => q.questionId === request.questionId))
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    if (
      request.guidedSubmission &&
      (!old.guided || !request.draft || guidedUnknown)
    )
      throw new LearningError("INVALID_INPUT", 422);
    if (old.guided && request.draft && !guidedUnknown) {
      const target = request.guidedSubmission ?? { mode: "full" as const };
      if (
        !request.answer.trim() ||
        request.questionId !== old.guided.questionId ||
        (target.mode === "supplement" &&
          !sameGuidedTarget(target, defaultGuidedTarget(old.answers)))
      )
        throw new LearningError("INVALID_INPUT", 422);
      const next = this.next(old);
      next.guidedDraft = {
        text: request.answer,
        target,
        updatedAt: next.updatedAt,
      };
      return (
        await this.commit(
          principal,
          "save",
          request.operationId,
          hash,
          old,
          next,
        )
      ).receipt;
    }
    // Autosave updates an ungraded draft in place. Answers referenced by a job
    // and graded originals remain immutable evidence.
    const draftIndex = old.answers.findLastIndex(
      (answer) => answer.questionId === request.questionId,
    );
    const next = this.next(old);
    // Editing a saved draft leaves the previous "don't know" event in place.
    // Pause the current draft even when that event can be reused.
    if (guidedUnknown && next.guidedDraft) next.guidedDraft.paused = true;
    // Repeated autosaves across pages can have new operation IDs. Keep
    // one learning event and one completion, but receipt each accepted save.
    if (
      request.answerKind === "dont_know" &&
      (guidedUnknown
        ? isGuidedUnknownAnswer(old.answers[draftIndex])
        : old.answers[draftIndex]?.kind === "dont_know")
    ) {
      return (
        await this.commit(
          principal,
          "save",
          request.operationId,
          hash,
          old,
          next,
        )
      ).receipt;
    }
    const replaceDraft =
      request.draft === true &&
      !guidedUnknown &&
      draftIndex >= 0 &&
      !old.answers[draftIndex].grade &&
      // A confirmed 不会 is actionable evidence, potentially already linked
      // to a task or completion. A subsequent draft cannot erase its basis.
      old.answers[draftIndex].kind !== "dont_know" &&
      !(
        old.mode === "drill" && isGuidedUnknownAnswer(old.answers[draftIndex])
      ) &&
      !old.job?.answerIds.includes(old.answers[draftIndex].answerId);
    if (!replaceDraft && old.answers.length >= 100)
      throw new LearningError("INVALID_INPUT", 413, false, true);
    if (next.guided) {
      next.guided.state = "answering";
      if (!guidedUnknown) delete next.guidedDraft;
    }
    // A previous answer's feedback, or a guided question, is known assistance.
    // Never allow a later client declaration to erase that evidence within the
    // same session. Legacy answers with no declaration stay unknown.
    const condition = guidedUnknown
      ? "unknown"
      : old.mode === "drill" ||
          old.guided ||
          old.answers.some(
            (item) =>
              item.questionId === request.questionId &&
              (item.grade || item.condition === "hinted"),
          )
        ? ("hinted" as const)
        : request.condition;
    const answer = {
      answerId: crypto.randomUUID(),
      questionId: request.questionId,
      text: request.answer,
      ...(guidedUnknown
        ? { kind: "text" as const }
        : request.answerKind
          ? { kind: request.answerKind }
          : {}),
      ...(condition ? { condition } : {}),
      savedAt: this.now(),
      grade: null,
    };
    if (replaceDraft) next.answers[draftIndex] = answer;
    else next.answers.push(answer);
    const completion =
      request.answerKind === "dont_know" && !guidedUnknown
        ? await this.prepareReviewCompletion(
            principal,
            next,
            request.operationId,
          )
        : undefined;
    const saved = (
      await this.commit(
        principal,
        "save",
        request.operationId,
        hash,
        old,
        next,
        undefined,
        [],
        completion,
      )
    ).receipt;
    return saved;
  }
  async requestGrade(
    principal: TrustedPrincipal,
    input: unknown,
    backgroundExecution = false,
  ): Promise<Receipt> {
    const request = parse(gradeRequestSchema, input),
      hash = await requestHash(request);
    const { old, receipt } = await this.mutation(
      principal,
      "grade",
      request,
      hash,
    );
    if (receipt) return receipt;
    if (old.mode === "understanding" && !allQuestionsAnswered(old))
      throw new LearningError("INVALID_INPUT", 422);
    if (!(this.deps.model ?? disabledLearningModel).enabled)
      throw new LearningError("MODEL_DISABLED", 503);
    if (!old.guided && old.job?.state === "unknown")
      throw new LearningError("GRADE_UNCERTAIN", 409);
    if (
      old.state !== "active" ||
      old.followupState ||
      old.guided?.state === "passed" ||
      (old.job && ["queued", "running", "validated"].includes(old.job.state))
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    const next = this.next(old);
    const draft = old.guidedDraft;
    if (old.guided && draft) {
      if (
        draft.paused ||
        (draft.target.mode === "supplement" &&
          (!sameGuidedTarget(draft.target, defaultGuidedTarget(old.answers)) ||
            draft.target.baseAnswerId !== request.confirmedBaseAnswerId))
      )
        throw new LearningError("INVALID_INPUT", 422);
      if (old.answers.length >= 100)
        throw new LearningError("INVALID_INPUT", 413, false, true);
      // The revision-bound draft, answer version, job and matching receipt
      // change in one commit. A lost receipt cannot create a second answer.
      next.answers.push({
        answerId: crypto.randomUUID(),
        questionId: old.guided.questionId,
        text: draft.text,
        guidedSubmission: draft.target,
        condition: "hinted",
        savedAt: next.updatedAt,
        grade: null,
      });
      next.guided!.state = "answering";
      delete next.guidedDraft;
    }
    const latest = gradableAnswers(next);
    if (!latest.length)
      throw new LearningError("INVALID_INPUT", old.guided ? 422 : 400);
    if (
      request.confirmedBaseAnswerId &&
      (!next.guided ||
        latest[0].guidedSubmission?.mode !== "supplement" ||
        latest[0].guidedSubmission.baseAnswerId !==
          request.confirmedBaseAnswerId)
    )
      throw new LearningError("INVALID_INPUT", 422);
    if (old.guided) {
      // Saving the same words under a fresh row ID does not make an
      // unresolved send safe. Also check past versions after session.job moves on.
      const target = latest[0];
      for (const answer of old.answers) {
        if (
          answer.questionId !== target.questionId ||
          answer.text.trim() !== target.text.trim()
        )
          continue;
        if (answer.grade) {
          if (answer.grade.verdict === "correct" && hasConfirmedGrade(answer))
            throw new LearningError("REVISION_CONFLICT", 409);
          continue;
        }
        const previous = old.job?.answerIds.includes(answer.answerId)
          ? old.job.operationId
          : answer.answerId === target.answerId
            ? null
            : await this.deps.repository.followupOperation?.(
                old.ownerId,
                old.sessionId,
                answer.answerId,
              );
        if (!previous) continue;
        const check = await this.readFollowupCheck(principal, {
          sessionId: old.sessionId,
          operationId: previous,
          answerId: answer.answerId,
        }).catch((error) => {
          if (error instanceof LearningError && error.code === "FORBIDDEN")
            throw error;
          return null;
        });
        if (
          check?.usage.delivery !== "not_sent" ||
          check.usage.accounting !== "none" ||
          check.usage.questions !== 0
        )
          throw new LearningError("GRADE_UNCERTAIN", 409);
      }
    } else if (
      old.job?.delivery === "possibly_sent" ||
      sameAnswersAsUncertainJob(old.job, latest, old.answers)
    )
      throw new LearningError("GRADE_UNCERTAIN", 409);
    // Replays returned the original receipt above. A fresh operation must
    // promote a fresh draft, never reuse an already submitted version.
    if (!draft && latest[0].guidedSubmission)
      throw new LearningError("INVALID_INPUT", 422);
    const attemptId = crypto.randomUUID();
    const modelRequest: LearningModelRequest = {
      actor: principal,
      sessionId: old.sessionId,
      operationId: request.operationId,
      attemptId,
      requestHash: "",
      source: old.source,
      answers: latest,
      ...(next.guided ? { guided: guidedForModel(next) } : {}),
      ...(old.understanding ? { understanding: old.understanding } : {}),
    };
    next.job = {
      operationId: request.operationId,
      attemptId,
      requestHash: await learningModelHash(modelRequest),
      state: "queued",
      answerIds: latest.map((a) => a.answerId),
      delivery: "not_sent",
      ...(principal.grantRevision
        ? { authorizationRevision: principal.grantRevision }
        : {}),
    };
    return (
      await this.commit(
        principal,
        "grade",
        request.operationId,
        hash,
        old,
        next,
        old.source,
        [],
        // A new delivery attempt for the same saved answer must not undo
        // a later manual reopen or deferral of the finished task.
        latest.every((answer) => old.job?.answerIds.includes(answer.answerId))
          ? undefined
          : await this.prepareReviewCompletion(
              principal,
              next,
              request.operationId,
            ),
        backgroundExecution && old.mode === "drill" ? true : undefined,
      )
    ).receipt;
  }
  // Server-only recovery of failures BEFORE a sender claimed the queued job.
  // The revision CAS and queued predicate prohibit downgrading a running send.
  async rejectQueuedGrade(
    principal: TrustedPrincipal,
    sessionId: string,
    operationId: string,
    failureCode: string,
  ) {
    const old = await this.owned(principal, sessionId);
    if (
      old.job?.operationId !== operationId ||
      old.job.state !== "queued" ||
      old.job.delivery !== "not_sent"
    )
      return false;
    const next = this.next(old);
    next.job!.state = "failed";
    next.job!.failureCode = /^[A-Z_]{1,40}$/.test(failureCode)
      ? failureCode
      : "UNAVAILABLE";
    await this.commit(
      principal,
      "grade.unsent",
      operationId,
      old.job.requestHash,
      old,
      next,
    );
    return true;
  }
  // Worker entry, not a browser DTO. Persisted queued->running CAS permits only
  // one sender across processes. A running/unknown job is never automatically resent.
  async executeGrade(
    principal: TrustedPrincipal,
    sessionId: string,
    operationId: string,
    recoveryOnly = false,
  ) {
    parse(uuid, operationId);
    const old = await this.owned(principal, sessionId);
    if (!old.job || old.job.operationId !== operationId)
      throw new LearningError("NOT_FOUND", 404);
    if (old.job.state === "validated")
      return this.applyValidatedGrade(principal, sessionId, operationId);
    if (
      recoveryOnly &&
      old.job.state !== "running" &&
      !(old.job.state === "failed" && old.job.delivery === "returned")
    )
      return { state: old.job.state };
    if (!recoveryOnly && old.job.state !== "queued")
      return { state: old.job.state };
    if (recoveryOnly && !this.deps.model?.recover)
      throw new LearningError("UNAVAILABLE", 503);
    if (old.state !== "active")
      throw new LearningError("REVISION_CONFLICT", 409);
    if (old.mode === "understanding" && !allQuestionsAnswered(old))
      throw new LearningError("INVALID_INPUT", 422);
    // The only original-object read in this execution. Later guards rebuild
    // current D1 source evidence and assert its exact bytes atomically.
    const verifiedSource = structuredClone(
      await this.source(principal, old.source.selection),
    );
    if (verifiedSource.fingerprint !== old.source.fingerprint)
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const running = recoveryOnly ? old : this.next(old);
    if (!recoveryOnly) {
      running.job!.state = "running";
      running.job!.delivery = "possibly_sent";
      const claimed = await this.commit(
        principal,
        "grade.claim",
        operationId,
        old.job.requestHash,
        old,
        running,
        verifiedSource,
      );
      if (!claimed.applied) return { state: "running" as const };
    }
    const controller = new AbortController();
    if (!recoveryOnly) this.controllers.set(old.job.attemptId, controller);
    const request: LearningModelRequest = {
      actor: principal,
      sessionId,
      operationId,
      attemptId: old.job.attemptId,
      requestHash: old.job.requestHash,
      source: structuredClone(old.source),
      answers: old.job.answerIds.map((id) => {
        const answer = old.answers.find((a) => a.answerId === id);
        if (!answer) throw new LearningError("UNAVAILABLE", 503);
        return structuredClone(answer);
      }),
      ...(old.guided ? { guided: guidedForModel(old) } : {}),
      ...(old.understanding ? { understanding: old.understanding } : {}),
    };
    try {
      // Recheck immediately before the potentially billable adapter is entered.
      const authorizeExecution = async (signal?: AbortSignal) => {
        const current = await this.owned(principal, sessionId, signal);
        if (
          current.revision !== running.revision ||
          current.job?.state !== running.job?.state ||
          current.job?.attemptId !== request.attemptId
        )
          throw new LearningError("REVISION_CONFLICT", 409);
      };
      await authorizeExecution();
      const output = await timeLearning("model", () =>
        recoveryOnly
          ? this.deps.model!.recover!(
              request,
              controller.signal,
              authorizeExecution,
            )
          : (this.deps.model ?? disabledLearningModel).grade(
              request,
              controller.signal,
              authorizeExecution,
            ),
      );
      const grade = await strictGradeValidator.validate(output, request);
      await this.actor(principal);
      const current = await this.owned(principal, sessionId);
      if (
        current.revision !== running.revision ||
        current.job?.state !== running.job?.state ||
        current.job?.attemptId !== request.attemptId
      )
        throw new LearningError("REVISION_CONFLICT", 409);
      const next = this.next(current);
      next.job!.state = "validated";
      next.job!.validatedGrade = grade;
      next.job!.delivery = "returned";
      // A validated result survives projection contention, worker interruption
      // or a lost response. Recovery reads this result instead of paying again.
      await this.commit(
        principal,
        "grade.validated",
        operationId,
        request.requestHash,
        current,
        next,
        verifiedSource,
      );
      return this.completeValidatedGrade(
        principal,
        sessionId,
        operationId,
        verifiedSource,
      );
    } catch (error) {
      if (recoveryOnly) throw error;
      // A durable running claim survives auth/source/CAS failures; recovery can
      // mark it unknown, never infer no charge or rerun the provider blindly.
      try {
        const current = await this.owned(principal, sessionId);
        if (
          current.revision === running.revision &&
          current.job?.state === "running"
        ) {
          const next = this.next(current);
          const outcome =
            error instanceof DailyUsageError &&
            ["USAGE_LIMIT", "DAY_CHANGED"].includes(error.code)
              ? "not_sent"
              : error instanceof LearningModelFailure
                ? error.outcome
                : "unknown";
          next.job!.state = ["not_sent", "reported"].includes(outcome)
            ? "failed"
            : "unknown";
          const code = (error as { code?: unknown })?.code;
          if (typeof code === "string" && /^[A-Z_]{1,40}$/.test(code))
            next.job!.failureCode = code;
          if (outcome === "not_sent") next.job!.delivery = "not_sent";
          if (outcome === "reported") next.job!.delivery = "returned";
          await this.commit(
            principal,
            "grade.failure",
            operationId,
            request.requestHash,
            current,
            next,
            verifiedSource,
          );
        }
      } catch {
        /* Leave the durable claim fenced for explicit recovery. */
      }
      throw error;
    } finally {
      if (!recoveryOnly) this.controllers.delete(old.job.attemptId);
    }
  }
  async applyValidatedGrade(
    principal: TrustedPrincipal,
    sessionId: string,
    operationId: string,
  ) {
    return this.completeValidatedGrade(principal, sessionId, operationId);
  }
  private async completeValidatedGrade(
    principal: TrustedPrincipal,
    sessionId: string,
    operationId: string,
    verifiedSource?: VerifiedSource,
  ) {
    parse(uuid, operationId);
    const old = await this.owned(principal, sessionId);
    if (!old.job || old.job.operationId !== operationId)
      throw new LearningError("NOT_FOUND", 404);
    if (old.job.state === "complete") {
      const receipt = await this.existing(
        old.ownerId,
        "grade.complete",
        operationId,
        old.job.requestHash,
      );
      if (!receipt) throw new LearningError("UNAVAILABLE", 503);
      const source =
        verifiedSource ?? (await this.source(principal, old.source.selection));
      if (source.fingerprint !== old.source.fingerprint)
        throw new LearningError("SOURCE_UNAVAILABLE", 403);
      await this.actor(principal);
      return { state: "complete" as const, receipt };
    }
    if (
      old.state !== "active" ||
      old.job.state !== "validated" ||
      !old.job.validatedGrade
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    const request: LearningModelRequest = {
      actor: principal,
      sessionId,
      operationId,
      attemptId: old.job.attemptId,
      requestHash: old.job.requestHash,
      source: old.source,
      answers: old.job.answerIds.map((id) => {
        const answer = old.answers.find((a) => a.answerId === id);
        if (!answer) throw new LearningError("UNAVAILABLE", 503);
        return answer;
      }),
      ...(old.guided ? { guided: guidedForModel(old) } : {}),
      ...(old.understanding ? { understanding: old.understanding } : {}),
    };
    if ((await learningModelHash(request)) !== request.requestHash)
      throw new LearningError("UNAVAILABLE", 503);
    const grade = await strictGradeValidator.validate(
      old.job.validatedGrade,
      request,
    );
    const next = this.next(old);
    for (const item of grade.items) {
      const answer = next.answers.find((a) => a.answerId === item.answerId)!;
      if (item.report?.review) item.report.review.generatedAt = next.updatedAt;
      answer.grade = item;
      if (
        next.understanding &&
        item.understanding &&
        item.understanding.support !== "missing"
      )
        next.understanding.checkPrompt = item.nextPrompt;
      if (next.guided)
        next.guided.state =
          item.verdict === "correct" ? "passed" : "needs_correction";
    }
    next.job!.state = "complete";
    const receipt = (
      await this.commit(
        principal,
        "grade.complete",
        operationId,
        request.requestHash,
        old,
        next,
        verifiedSource,
      )
    ).receipt;
    return { state: "complete" as const, receipt };
  }
  async cancelGrade(
    principal: TrustedPrincipal,
    input: unknown,
  ): Promise<Receipt> {
    const request = parse(mutationSchema, input),
      hash = await requestHash(request);
    const { old, receipt } = await this.mutation(
      principal,
      "cancel",
      request,
      hash,
    );
    if (receipt) return receipt;
    // A validated job already owns a durable result. Let the existing
    // projection path finish it; cancelling here would strand paid feedback.
    if (!old.job) throw new LearningError("REVISION_CONFLICT", 409);
    if (["queued", "running"].includes(old.job.state)) {
      const next = this.next(old);
      next.job!.state = "cancelled";
      const saved = (
        await this.commit(
          principal,
          "cancel",
          request.operationId,
          hash,
          old,
          next,
        )
      ).receipt;
      this.controllers.get(old.job.attemptId)?.abort();
      return saved;
    }
    // Ending the wait does not change the dispatch evidence for a guided
    // answer. Only a bound, read-only ledger lookup may prove non-delivery.
    if (old.job.state !== "unknown")
      throw new LearningError("REVISION_CONFLICT", 409);
    const next = this.next(old);
    next.job!.state = "failed";
    next.job!.failureCode = "GRADE_UNCERTAIN";
    next.job!.delivery = old.guided ? "possibly_sent" : "not_sent";
    return (
      await this.commit(
        principal,
        "cancel",
        request.operationId,
        hash,
        old,
        next,
      )
    ).receipt;
  }
  async archive(principal: TrustedPrincipal, input: unknown): Promise<Receipt> {
    return this.setArchive(principal, input, true);
  }
  async restore(principal: TrustedPrincipal, input: unknown): Promise<Receipt> {
    return this.setArchive(principal, input, false);
  }
  private async setArchive(
    principal: TrustedPrincipal,
    input: unknown,
    archive: boolean,
  ): Promise<Receipt> {
    const request = parse(mutationSchema, input),
      hash = await requestHash(request),
      route = archive ? "archive" : "restore";
    const { old, receipt } = await this.mutation(
      principal,
      route,
      request,
      hash,
    );
    if (receipt) return receipt;
    // Replays above return their original receipt. Only a new soft archive is
    // blocked; restoration and ordinary material archival use their own rules.
    if (archive && archiveBlockedByGrade(old.job))
      throw new LearningError("ARCHIVE_BLOCKED", 409);
    if ((old.state === "archived") === archive)
      throw new LearningError("REVISION_CONFLICT", 409);
    if (
      !archive &&
      (!old.retentionUntil ||
        Date.parse(old.retentionUntil) <= Date.parse(this.now()))
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    const next = this.next(old);
    next.state = archive ? "archived" : "active";
    next.archivedAt = archive ? this.now() : null;
    next.retentionUntil = archive
      ? new Date(Date.parse(this.now()) + 30 * 86400000).toISOString()
      : null;
    if (next.job && ["queued", "running", "validated"].includes(next.job.state))
      next.job.state = "cancelled";
    const saved = (
      await this.commit(principal, route, request.operationId, hash, old, next)
    ).receipt;
    if (old.job && next.job?.state === "cancelled")
      this.controllers.get(old.job.attemptId)?.abort();
    return saved;
  }
  // Explicit crash recovery; caller supplies the current revision. No resend,
  // refund, physical deletion or fresh attempt is implied by this transition.
  async recoverGrade(
    principal: TrustedPrincipal,
    input: unknown,
  ): Promise<Receipt> {
    const request = parse(mutationSchema, input),
      hash = await requestHash(request);
    const { old, receipt } = await this.mutation(
      principal,
      "recover",
      request,
      hash,
    );
    if (receipt) return receipt;
    if (old.job?.state !== "running")
      throw new LearningError("REVISION_CONFLICT", 409);
    const next = this.next(old);
    next.job!.state = "unknown";
    return (
      await this.commit(
        principal,
        "recover",
        request.operationId,
        hash,
        old,
        next,
      )
    ).receipt;
  }
}
