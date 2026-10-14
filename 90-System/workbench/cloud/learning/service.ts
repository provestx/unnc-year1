import { z } from "zod";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import { account, requestHash } from "../../lib/intake/primitives";
import {
  openSchema,
  saveSchema,
  mutationSchema,
  selectionSchema,
  LearningError,
  type LearningSession,
  type Mastery,
  type Receipt,
  type VerifiedSource,
} from "../../lib/learning/domain";
import { strictGradeValidator } from "../../lib/learning/validation";
import { schedule, chinaDate } from "../grader";
import type { Question } from "../../lib/workbench-types";
import type { LearningDependencies, LearningModelRequest } from "./ports";
import {
  disabledLearningModel,
  learningModelHash,
  LearningModelFailure,
} from "./model";
import { resolveLearningSource, learningSourceFingerprint } from "./source";
import { DailyUsageError } from "../intake/daily-usage";

const keyFor = (source: VerifiedSource, questionId: string) =>
  `${source.selection.materialVersionId}:${source.selection.setId}:${questionId}`;
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new LearningError("INVALID_INPUT");
  return result.data;
}

// No HTTP registration, legacy bridge, admin bypass, automatic model call or
// Notion export. The coordinator owns request security and production assembly.
export class PrivateLearningService {
  private readonly controllers = new Map<string, AbortController>();
  constructor(private readonly deps: LearningDependencies) {}
  private now() {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }
  private async actor(principal: TrustedPrincipal) {
    const ownerId = account(principal);
    const fresh = await this.deps.identity.revalidate(principal);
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
  ) {
    await this.actor(principal);
    const source = await resolveLearningSource(
      this.deps.materials,
      principal,
      selection,
    );
    await this.actor(principal);
    return source;
  }
  private async owned(principal: TrustedPrincipal, sessionId: string) {
    const ownerId = await this.actor(principal);
    const value = await this.deps.repository.session(
      ownerId,
      parse(uuid, sessionId),
    );
    if (!value || value.ownerId !== ownerId)
      throw new LearningError("NOT_FOUND", 404);
    await this.actor(principal);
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
  private async commit(
    principal: TrustedPrincipal,
    route: string,
    operationId: string,
    hash: string,
    old: LearningSession | null,
    next: LearningSession,
    mastery: readonly {
      expectedRevision: string | null;
      value: Mastery;
    }[] = [],
  ) {
    const lifecycle = ["cancel", "archive", "recover"].includes(route);
    const source = lifecycle
      ? null
      : await this.source(principal, next.source.selection);
    if (source && source.fingerprint !== next.source.fingerprint)
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    const ownerId = await this.actor(principal);
    if (next.ownerId !== ownerId) throw new LearningError("FORBIDDEN", 403);
    const checks = await this.deps.commitGuard?.checks(principal, source);
    if (!checks?.length) throw new LearningError("UNAVAILABLE", 503);
    // Revalidation also follows a potentially asynchronous guard plan; SQL
    // assertions close the remaining gap within the actual write transaction.
    await this.actor(principal);
    const result = await this.deps.repository.commit({
      ownerId,
      route,
      operationId,
      requestHash: hash,
      expectedRevision: old?.revision ?? null,
      session: next,
      mastery,
      checks,
    });
    await this.actor(principal);
    return result;
  }
  private next(old: LearningSession): LearningSession {
    return {
      ...structuredClone(old),
      revision: crypto.randomUUID(),
      updatedAt: this.now(),
    };
  }
  async open(principal: TrustedPrincipal, input: unknown): Promise<Receipt> {
    const request = parse(openSchema, input),
      ownerId = await this.actor(principal);
    const hash = await requestHash(request);
    const source = await this.source(principal, request.source);
    const existing = await this.existing(
      ownerId,
      "open",
      request.operationId,
      hash,
    );
    if (existing) {
      const stored = await this.owned(principal, existing.sessionId);
      if (stored.source.fingerprint !== source.fingerprint)
        throw new LearningError("SOURCE_UNAVAILABLE", 403);
      await this.actor(principal);
      return existing;
    }
    const now = this.now();
    const next: LearningSession = {
      ownerId,
      sessionId: crypto.randomUUID(),
      revision: crypto.randomUUID(),
      source,
      answers: [],
      job: null,
      state: "active",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      retentionUntil: null,
    };
    return (
      await this.commit(
        principal,
        "open",
        request.operationId,
        hash,
        null,
        next,
      )
    ).receipt;
  }
  async readSession(principal: TrustedPrincipal, sessionId: string) {
    const value = await this.owned(principal, sessionId);
    const source = await this.source(principal, value.source.selection);
    const historicalFingerprint = await learningSourceFingerprint(
      value.source.selection,
      value.source.questions,
      value.source.qualificationRevision ?? null,
    );
    const sameVerifiedContent =
      (await learningSourceFingerprint(source.selection, source.questions)) ===
      (await learningSourceFingerprint(
        value.source.selection,
        value.source.questions,
      ));
    if (
      historicalFingerprint !== value.source.fingerprint ||
      !sameVerifiedContent
    )
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    await this.actor(principal);
    return {
      ...structuredClone(value),
      ...(source.fingerprint !== value.source.fingerprint
        ? { readOnly: true }
        : {}),
    };
  }
  async readHistory(principal: TrustedPrincipal, limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new LearningError("INVALID_INPUT");
    const ownerId = await this.actor(principal);
    const history = await this.deps.repository.history(ownerId, limit);
    await this.actor(principal);
    return history;
  }
  async remaining(principal: TrustedPrincipal) {
    const ownerId = await this.actor(principal);
    const remaining = await this.deps.remaining?.(ownerId);
    await this.actor(principal);
    return remaining;
  }
  async readMastery(principal: TrustedPrincipal, input: unknown) {
    const selection = parse(selectionSchema, input),
      ownerId = await this.actor(principal);
    const source = await this.source(principal, selection);
    const mastery = await Promise.all(
      selection.questionIds.map((id) =>
        this.deps.repository.mastery(ownerId, keyFor(source, id)),
      ),
    );
    await this.actor(principal);
    return mastery.map((m) => (m ? structuredClone(m) : null));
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
    if (old.state !== "active")
      throw new LearningError("REVISION_CONFLICT", 409);
    if (!old.source.questions.some((q) => q.questionId === request.questionId))
      throw new LearningError("SOURCE_UNAVAILABLE", 403);
    if (old.answers.length >= 100)
      throw new LearningError("INVALID_INPUT", 413);
    const next = this.next(old);
    next.answers.push({
      answerId: crypto.randomUUID(),
      questionId: request.questionId,
      text: request.answer,
      savedAt: this.now(),
      grade: null,
    });
    if (next.job && ["queued", "running", "validated"].includes(next.job.state))
      next.job.state = "cancelled";
    const saved = (
      await this.commit(principal, "save", request.operationId, hash, old, next)
    ).receipt;
    if (old.job && next.job?.state === "cancelled")
      this.controllers.get(old.job.attemptId)?.abort();
    return saved;
  }
  async requestGrade(
    principal: TrustedPrincipal,
    input: unknown,
  ): Promise<Receipt> {
    const request = parse(mutationSchema, input),
      hash = await requestHash(request);
    const { old, receipt } = await this.mutation(
      principal,
      "grade",
      request,
      hash,
    );
    if (receipt) return receipt;
    if (!(this.deps.model ?? disabledLearningModel).enabled)
      throw new LearningError("MODEL_DISABLED", 503);
    if (old.job?.state === "unknown")
      throw new LearningError("GRADE_UNCERTAIN", 409);
    if (
      old.state !== "active" ||
      (old.job && ["queued", "running", "validated"].includes(old.job.state))
    )
      throw new LearningError("REVISION_CONFLICT", 409);
    const latest = old.source.questions.flatMap((q) => {
      const answer = old.answers
        .filter((a) => a.questionId === q.questionId)
        .at(-1);
      return answer && answer.text.trim() && !answer.grade ? [answer] : [];
    });
    if (!latest.length) throw new LearningError("INVALID_INPUT");
    if (old.job?.delivery === "possibly_sent")
      throw new LearningError("GRADE_UNCERTAIN", 409);
    const next = this.next(old),
      attemptId = crypto.randomUUID();
    const modelRequest: LearningModelRequest = {
      actor: principal,
      sessionId: old.sessionId,
      operationId: request.operationId,
      attemptId,
      requestHash: "",
      source: old.source,
      answers: latest,
    };
    next.job = {
      operationId: request.operationId,
      attemptId,
      requestHash: await learningModelHash(modelRequest),
      state: "queued",
      answerIds: latest.map((a) => a.answerId),
      delivery: "not_sent",
    };
    return (
      await this.commit(
        principal,
        "grade",
        request.operationId,
        hash,
        old,
        next,
      )
    ).receipt;
  }
  // Worker entry, not a browser DTO. Persisted queued->running CAS permits only
  // one sender across processes. A running/unknown job is never automatically resent.
  async executeGrade(
    principal: TrustedPrincipal,
    sessionId: string,
    operationId: string,
  ) {
    parse(uuid, operationId);
    const old = await this.owned(principal, sessionId);
    if (!old.job || old.job.operationId !== operationId)
      throw new LearningError("NOT_FOUND", 404);
    if (old.job.state === "validated")
      return this.applyValidatedGrade(principal, sessionId, operationId);
    if (old.job.state !== "queued") return { state: old.job.state };
    if (old.state !== "active")
      throw new LearningError("REVISION_CONFLICT", 409);
    const running = this.next(old);
    running.job!.state = "running";
    running.job!.delivery = "possibly_sent";
    const claimed = await this.commit(
      principal,
      "grade.claim",
      operationId,
      old.job.requestHash,
      old,
      running,
    );
    if (!claimed.applied) return { state: "running" as const };
    const controller = new AbortController();
    this.controllers.set(old.job.attemptId, controller);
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
    };
    try {
      // Recheck immediately before the potentially billable adapter is entered.
      const authorizeExecution = async () => {
        await this.actor(principal);
        const source = await this.source(principal, request.source.selection);
        if (source.fingerprint !== request.source.fingerprint)
          throw new LearningError("SOURCE_UNAVAILABLE", 403);
        const current = await this.owned(principal, sessionId);
        if (
          current.revision !== running.revision ||
          current.job?.state !== "running" ||
          current.job.attemptId !== request.attemptId
        )
          throw new LearningError("REVISION_CONFLICT", 409);
      };
      await authorizeExecution();
      const output = await (this.deps.model ?? disabledLearningModel).grade(
        request,
        controller.signal,
        authorizeExecution,
      );
      const grade = await strictGradeValidator.validate(output, request);
      await this.actor(principal);
      const current = await this.owned(principal, sessionId);
      if (
        current.revision !== running.revision ||
        current.job?.state !== "running" ||
        current.job.attemptId !== request.attemptId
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
      );
      return this.applyValidatedGrade(principal, sessionId, operationId);
    } catch (error) {
      // A durable running claim survives auth/source/CAS failures; recovery can
      // mark it unknown, never infer no charge or rerun the provider blindly.
      try {
        const current = await this.owned(principal, sessionId);
        if (
          current.revision === running.revision &&
          current.job?.state === "running"
        ) {
          const next = this.next(current);
          const notSentQuota =
            error instanceof DailyUsageError &&
            ["USAGE_LIMIT", "DAY_CHANGED"].includes(error.code);
          next.job!.state =
            notSentQuota ||
            (error instanceof LearningModelFailure &&
              ["not_sent", "reported"].includes(error.outcome))
              ? "failed"
              : "unknown";
          if (
            notSentQuota ||
            (error instanceof LearningModelFailure &&
              error.outcome === "not_sent")
          )
            next.job!.delivery = "not_sent";
          if (
            error instanceof LearningModelFailure &&
            error.outcome === "reported"
          )
            next.job!.delivery = "returned";
          await this.commit(
            principal,
            "grade.failure",
            operationId,
            request.requestHash,
            current,
            next,
          );
        }
      } catch {
        /* Leave the durable claim fenced for explicit recovery. */
      }
      throw error;
    } finally {
      this.controllers.delete(old.job.attemptId);
    }
  }
  async applyValidatedGrade(
    principal: TrustedPrincipal,
    sessionId: string,
    operationId: string,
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
      const source = await this.source(principal, old.source.selection);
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
    };
    if ((await learningModelHash(request)) !== request.requestHash)
      throw new LearningError("UNAVAILABLE", 503);
    const grade = await strictGradeValidator.validate(
      old.job.validatedGrade,
      request,
    );
    const next = this.next(old),
      mastery = [];
    for (const item of grade.items) {
      const answer = next.answers.find((a) => a.answerId === item.answerId)!;
      answer.grade = item;
      const key = keyFor(next.source, item.questionId);
      const prev = await this.deps.repository.mastery(next.ownerId, key);
      // schedule is the existing pure policy function; gradeItem is never called.
      const scheduled = schedule(
        prev ? ({ streak: prev.streak } as Question) : undefined,
        item.verdict === "correct"
          ? "正确"
          : item.verdict === "partial"
            ? "部分正确"
            : "错误",
        item.errorKind === "core",
        chinaDate(new Date(this.now())),
      );
      mastery.push({
        expectedRevision: prev?.revision ?? null,
        value: {
          ownerId: next.ownerId,
          key,
          revision: crypto.randomUUID(),
          materialVersionId: next.source.selection.materialVersionId,
          setId: next.source.selection.setId,
          questionId: item.questionId,
          ...scheduled,
          errors: (prev?.errors ?? 0) + Number(item.errorKind === "core"),
          nextPrompt: item.nextPrompt,
          sessionId,
          answerId: answer.answerId,
        } as Mastery,
      });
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
        mastery,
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
    if (!old.job || !["queued", "running", "validated"].includes(old.job.state))
      throw new LearningError("REVISION_CONFLICT", 409);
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
