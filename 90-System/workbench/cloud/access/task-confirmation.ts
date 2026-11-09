import type { Data, Task } from "../../lib/workbench-types";
import {
  sha256,
  taskDraftSchema,
  uuid,
  type TaskConfirmationPort,
  type TaskDraft,
  type TaskWritePlan,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  readSiteTaskState,
  readReviewTaskReceipt,
  saveSiteTask,
  linkSiteTaskMaterial,
  unlinkSiteTaskMaterial,
  SiteTaskInputError,
  SiteTaskConflict,
  type SiteTaskSaveOptions,
  type SiteState,
} from "../site-tasks";
import type { AccessIdentityPort } from "./identity";
import { AccessError } from "./grants";
import {
  automaticAuthorityContext,
  type AutomaticIntakeAuthority,
} from "./automatic-intake-authority";
import type { IntakeRepository } from "../intake/repository";
import type { IntakeRecord } from "../intake/ports";

type Statement = TaskWritePlan["statements"][number];
type Predicate = { sql: string; bindings: Statement["bindings"] };
type Env = { DB: D1Database };
type Automatic = {
  authority: AutomaticIntakeAuthority;
  repository: IntakeRepository;
  record: IntakeRecord;
};
type Prepared = {
  automatic?: Automatic;
  principal: TrustedPrincipal;
  oldPayload: string | null;
  nextPayload: string;
  gatePayload: string;
  receiptPayload: string;
  courseId: string;
  versionId: string;
  createdAt: string;
  records: readonly {
    taskId: string;
    draftId: string;
    body: string;
    evidence: string;
  }[];
};
export const TASK_CONFIRMATION_GATE_ROUTE =
  "/api/local/v2/intake/confirm/task-gate";
export class TaskConfirmationError extends AccessError {
  constructor(
    code:
      | "INVALID_INPUT"
      | "REVISION_CONFLICT"
      | "IDEMPOTENCY_CONFLICT"
      | "UNAVAILABLE",
  ) {
    super(
      code,
      code === "INVALID_INPUT" ? 422 : code === "UNAVAILABLE" ? 503 : 409,
      code === "UNAVAILABLE",
    );
  }
}
const stable = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(stable)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, child]) => [key, stable(child)]),
        )
      : value;
async function digest(value: unknown) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(stable(value))),
  );
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
async function ownData(env: Env, accountId: string): Promise<Data> {
  const row = await env.DB.prepare(
    "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
  )
    .bind(accountId)
    .first<{ payload: string }>();
  if (!row) return { tasks: [], courses: [] } as unknown as Data;
  const value = JSON.parse(row.payload);
  if (!Array.isArray(value.tasks) || !Array.isArray(value.courses))
    throw new TaskConfirmationError("UNAVAILABLE");
  return value as Data;
}
const stateId = (owner: string) => "site-tasks:" + owner;
const receiptId = (owner: string, operation: string) =>
  "site-task-confirm-op:" + owner + ":" + operation;

export function createTaskConfirmationPort(
  env: Env,
  identity: AccessIdentityPort,
  options: {
    readOwnData?: (accountId: string) => Promise<Data>;
    now?: () => Date;
  } = {},
): TaskConfirmationPort & {
  prepareAutomatic(
    authority: AutomaticIntakeAuthority,
    repository: IntakeRepository,
    record: IntakeRecord,
    operationId: string,
    requestHash: string,
    courseId: string,
    evidenceVersionId: string,
  ): Promise<TaskWritePlan>;
  verifyAutomatic(
    plan: TaskWritePlan,
    authority: AutomaticIntakeAuthority,
    repository: IntakeRepository,
    record: IntakeRecord,
  ): Promise<void>;
  gate(plan: TaskWritePlan, prerequisite: Predicate): Statement;
  winningGate(plan: TaskWritePlan): Predicate;
  committedCondition(plan: TaskWritePlan): Predicate;
  save(
    principal: TrustedPrincipal,
    input: Record<string, unknown>,
    data?: Data,
    saveOptions?: SiteTaskSaveOptions,
  ): Promise<unknown>;
  read(
    principal: TrustedPrincipal,
  ): Promise<{ state: SiteState; payload: string | null }>;
  reviewReceipt(
    principal: TrustedPrincipal,
    input: {
      operationId: string;
      sessionId: string;
      answerId: string;
      date: string;
    },
  ): ReturnType<typeof readReviewTaskReceipt>;
} {
  const prepared = new WeakMap<TaskWritePlan, Prepared>();
  const load = options.readOwnData || ((id: string) => ownData(env, id));
  function metadata(plan: TaskWritePlan) {
    const value = prepared.get(plan);
    if (!value) throw new TaskConfirmationError("INVALID_INPUT");
    return value;
  }
  function gateCondition(plan: TaskWritePlan): Predicate {
    const value = metadata(plan);
    return {
      sql: "EXISTS(SELECT 1 FROM account_access_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND receipt=?)",
      bindings: [
        plan.ownerId,
        TASK_CONFIRMATION_GATE_ROUTE,
        plan.operationId,
        plan.requestHash,
        value.gatePayload,
      ],
    };
  }
  function nextCondition(plan: TaskWritePlan): Predicate {
    const value = metadata(plan);
    return {
      sql: "EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)",
      bindings: [stateId(plan.ownerId), value.nextPayload],
    };
  }
  function committedCondition(plan: TaskWritePlan): Predicate {
    const gate = gateCondition(plan),
      next = nextCondition(plan),
      value = metadata(plan);
    if (!value.records.length) return gate;
    return {
      sql: `(${gate.sql}) AND (${next.sql})`,
      bindings: [...gate.bindings, ...next.bindings],
    };
  }
  async function assertChecks(checks: readonly Statement[]) {
    try {
      for (const check of checks) {
        const result = await env.DB.prepare(check.sql)
          .bind(...check.bindings)
          .first<Record<string, unknown>>();
        if (!result || Object.values(result)[0] !== 1)
          throw new AccessError("FORBIDDEN");
      }
    } catch (error) {
      if (error instanceof AccessError) throw error;
      throw new TaskConfirmationError("UNAVAILABLE");
    }
  }
  async function preparePlan(
    principal: TrustedPrincipal,
    accountId: string,
    operationId: string,
    requestHash: string,
    inputTasks: readonly TaskDraft[],
    courseId: string,
    evidenceVersionId: string,
    automatic?: Automatic,
  ): Promise<TaskWritePlan> {
    try {
      if (
        !uuid.safeParse(operationId).success ||
        !sha256.safeParse(requestHash).success ||
        !uuid.safeParse(courseId).success ||
        !uuid.safeParse(evidenceVersionId).success ||
        !Array.isArray(inputTasks) ||
        inputTasks.length > 30
      )
        throw new TaskConfirmationError("INVALID_INPUT");
      const drafts = inputTasks.map((task) => {
        const result = taskDraftSchema.safeParse(task);
        if (!result.success) throw new TaskConfirmationError("INVALID_INPUT");
        return result.data;
      });
      if (
        new Set(drafts.map((task) => task.draftTaskId.toLowerCase())).size !==
          drafts.length ||
        drafts.some(
          (task) =>
            (task.deadline.basis === "none" ||
              task.deadline.basis === "needs_confirmation") !==
            (task.deadline.value === null),
        )
      )
        throw new TaskConfirmationError("INVALID_INPUT");
      const data = await load(accountId),
        { payload, state } = await readSiteTaskState(env, data, {
          ownerId: accountId,
          source: "provided",
        }),
        time = (options.now?.() || new Date()).toISOString(),
        operation = operationId.toLowerCase(),
        ids = drafts.map(
          (task) => "site_" + operation + "_" + task.draftTaskId.toLowerCase(),
        );
      if (state.tasks.some((task) => ids.includes(task.id || "")))
        throw new TaskConfirmationError("IDEMPOTENCY_CONFLICT");
      const tasks: Task[] = drafts.map((task, index) => ({
        id: ids[index],
        pageId: ids[index],
        title: task.title,
        type:
          task.kind === "exam"
            ? "考试"
            : task.kind === "event"
              ? "活动"
              : ["assignment", "quiz", "preparation"].includes(task.kind)
                ? "作业"
                : "事务",
        due: task.deadline.value,
        start: null,
        next: "",
        notion: "",
        course: courseId,
        courseIds: [courseId],
        courses: [courseId],
        courseMapping: "website",
        optional: false,
        completed: false,
        verified: true,
        overdue: false,
        withinWeek: false,
        changed: false,
        version: "site:" + operation,
        syncStatus: "saved",
        operationId: operation,
        savedAt: time,
      }));
      const nextPayload =
        automatic || !drafts.length
          ? (payload ?? JSON.stringify(state))
          : JSON.stringify({
              ...state,
              tasks: [...state.tasks, ...tasks],
              updatedAt: time,
            }),
        expected = await digest(payload),
        next = await digest(nextPayload),
        intentHash = await digest({
          owner: accountId,
          operation,
          requestHash,
          drafts,
          courseId,
          evidenceVersionId,
        }),
        receiptPayload = JSON.stringify({
          version: 1,
          ownerId: accountId,
          operationId: operation,
          requestHash,
          intentHash,
          taskIds: ids,
          courseId,
          evidenceVersionId,
          nextStateRevision: next,
        }),
        gatePayload = JSON.stringify({
          version: 1,
          ownerId: accountId,
          operationId: operation,
          requestHash,
          intentHash,
          expectedStateRevision: expected,
          nextStateRevision: next,
          courseId,
          evidenceVersionId,
        }),
        plan: TaskWritePlan = {
          ownerId: accountId,
          operationId: operation,
          requestHash,
          expectedStateRevision: expected,
          statements: [],
          taskIds: Object.freeze(ids),
          nextStateRevision: next,
        };
      const records = drafts.map((draft, index) => ({
        taskId: ids[index],
        draftId: draft.draftTaskId,
        body: JSON.stringify({
          format: "markdown-v1",
          markdown: draft.body,
          complete: true,
        }),
        evidence: JSON.stringify({
          version: 1,
          sources: draft.evidence,
          deadline: draft.deadline,
          kind: draft.kind,
        }),
      }));
      prepared.set(plan, {
        principal,
        automatic,
        oldPayload: payload,
        nextPayload,
        gatePayload,
        receiptPayload,
        courseId,
        versionId: evidenceVersionId,
        createdAt: time,
        records,
      });
      const gate = gateCondition(plan),
        post = committedCondition(plan),
        unreceipted = {
          sql: "NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)",
          bindings: [receiptId(accountId, operation)],
        },
        writes: Statement[] = drafts.length
          ? [
              {
                sql: `INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE (${gate.sql}) AND (${unreceipted.sql}) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE workbench_snapshot.payload=? AND (${gate.sql}) AND (${unreceipted.sql})`,
                bindings: [
                  stateId(accountId),
                  nextPayload,
                  ...gate.bindings,
                  ...unreceipted.bindings,
                  payload,
                  ...gate.bindings,
                  ...unreceipted.bindings,
                ],
              },
            ]
          : [];
      for (const [index, record] of records.entries()) {
        writes.push({
          sql: `INSERT INTO account_task_content(owner_id,task_key,read_at,edited_at,payload) SELECT ?,?,?,?,? WHERE (${post.sql}) AND (${unreceipted.sql})`,
          bindings: [
            accountId,
            ids[index],
            time,
            time,
            record.body,
            ...post.bindings,
            ...unreceipted.bindings,
          ],
        });
        writes.push({
          sql: `INSERT INTO material_task_links(owner_id,task_id,material_version_id,draft_task_id,evidence_json) SELECT ?,?,?,?,? WHERE (${post.sql}) AND (${unreceipted.sql})`,
          bindings: [
            accountId,
            ids[index],
            evidenceVersionId,
            record.draftId,
            record.evidence,
            ...post.bindings,
            ...unreceipted.bindings,
          ],
        });
      }
      const complete: Predicate = drafts.length
        ? {
            sql: `(${nextCondition(plan).sql}) AND EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)`,
            bindings: [
              ...nextCondition(plan).bindings,
              receiptId(accountId, operation),
              receiptPayload,
            ],
          }
        : {
            sql: "EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)",
            bindings: [receiptId(accountId, operation), receiptPayload],
          };
      writes.push(
        {
          sql: `INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE ${post.sql} ON CONFLICT(id) DO NOTHING`,
          bindings: [
            receiptId(accountId, operation),
            receiptPayload,
            ...post.bindings,
          ],
        },
        // D1 does not roll back a zero-row CAS. A failed state mutation after
        // a winning gate must deliberately abort the entire caller batch.
        {
          sql: `INSERT INTO workbench_snapshot(id,payload) SELECT ?,NULL WHERE (${gate.sql}) AND NOT (${complete.sql})`,
          bindings: [
            "stage2-task-assert:" + accountId + ":" + operation,
            ...gate.bindings,
            ...complete.bindings,
          ],
        },
      );
      // D1's parameter bound is narrower than local SQLite's. Validate every
      // record in small groups without reducing the 30-task contract limit.
      for (let start = 0; start < records.length; start += 10) {
        const check: Predicate = { sql: "1", bindings: [] };
        for (const record of records.slice(start, start + 10)) {
          check.sql +=
            " AND EXISTS(SELECT 1 FROM account_task_content WHERE owner_id=? AND task_key=? AND payload=?) AND EXISTS(SELECT 1 FROM material_task_links WHERE owner_id=? AND task_id=? AND material_version_id=? AND draft_task_id=? AND evidence_json=?)";
          check.bindings = [
            ...check.bindings,
            accountId,
            record.taskId,
            record.body,
            accountId,
            record.taskId,
            evidenceVersionId,
            record.draftId,
            record.evidence,
          ];
        }
        writes.push({
          sql: `INSERT INTO workbench_snapshot(id,payload) SELECT ?,NULL WHERE (${gate.sql}) AND NOT (${check.sql})`,
          bindings: [
            "stage2-task-assert:" + accountId + ":" + operation,
            ...gate.bindings,
            ...check.bindings,
          ],
        });
      }
      plan.statements = Object.freeze(
        writes.map((write) =>
          Object.freeze({
            sql: write.sql,
            bindings: Object.freeze([...write.bindings]),
          }),
        ),
      );
      return Object.freeze(plan);
    } catch (error) {
      if (error instanceof AccessError) throw error;
      throw new TaskConfirmationError("UNAVAILABLE");
    }
  }

  async function verifyPlan(plan: TaskWritePlan) {
    const value = metadata(plan);
    try {
      const receipt = await env.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id=?",
      )
        .bind(receiptId(plan.ownerId, plan.operationId))
        .first<{ payload: string }>();
      if (!receipt || receipt.payload !== value.receiptPayload)
        throw new TaskConfirmationError("REVISION_CONFLICT");
      if (!value.records.length) return;
      const state = await env.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id=?",
      )
        .bind(stateId(plan.ownerId))
        .first<{ payload: string }>();
      if (!state) throw new TaskConfirmationError("UNAVAILABLE");
      const current = JSON.parse(state.payload);
      if (
        current.ownerId !== plan.ownerId ||
        !Array.isArray(current.tasks) ||
        !plan.taskIds.every((id) =>
          current.tasks.some((task: Task) => task.id === id),
        )
      )
        throw new TaskConfirmationError("UNAVAILABLE");
      if (value.records.length) {
        const result = await env.DB.prepare(
          `SELECT l.task_id,l.draft_task_id,l.evidence_json,c.payload FROM material_task_links l JOIN account_task_content c ON c.owner_id=l.owner_id AND c.task_key=l.task_id WHERE l.owner_id=? AND l.material_version_id=? AND l.task_id IN (${value.records.map(() => "?").join(",")})`,
        )
          .bind(
            plan.ownerId,
            value.versionId,
            ...value.records.map((record) => record.taskId),
          )
          .all<{
            task_id: string;
            draft_task_id: string;
            evidence_json: string;
            payload: string;
          }>();
        if (!result.success || result.results.length !== value.records.length)
          throw new TaskConfirmationError("UNAVAILABLE");
        const rows = new Map(result.results.map((row) => [row.task_id, row]));
        if (rows.size !== value.records.length)
          throw new TaskConfirmationError("UNAVAILABLE");
        for (const record of value.records) {
          const row = rows.get(record.taskId);
          if (
            !row ||
            row.draft_task_id !== record.draftId ||
            row.evidence_json !== record.evidence ||
            row.payload !== record.body
          )
            throw new TaskConfirmationError("UNAVAILABLE");
        }
      }
    } catch (error) {
      if (error instanceof TaskConfirmationError) throw error;
      throw new TaskConfirmationError("UNAVAILABLE");
    }
  }
  return {
    async prepare(
      principal,
      operationId,
      requestHash,
      inputTasks,
      courseId,
      evidenceVersionId,
    ) {
      try {
        const actor = await identity.revalidate(
          principal,
          "own:intake:confirm",
        );
        return preparePlan(
          principal,
          actor.accountId,
          operationId,
          requestHash,
          inputTasks,
          courseId,
          evidenceVersionId,
        );
      } catch (error) {
        if (error instanceof AccessError) throw error;
        throw new TaskConfirmationError("UNAVAILABLE");
      }
    },
    async prepareAutomatic(
      authority,
      repository,
      record,
      operationId,
      requestHash,
      courseId,
      evidenceVersionId,
    ) {
      const context = automaticAuthorityContext(authority, repository, record);
      if (
        repository.db !== env.DB ||
        context.courseId !== courseId ||
        context.ownerId !== record.ownerId
      )
        throw new AccessError("FORBIDDEN");
      await assertChecks(context.checks);
      return preparePlan(
        context.principal,
        context.ownerId,
        operationId,
        requestHash,
        [],
        courseId,
        evidenceVersionId,
        { authority, repository, record },
      );
    },
    gate(plan, prerequisite) {
      const value = metadata(plan);
      if (!prerequisite.sql || /;/.test(prerequisite.sql))
        throw new TaskConfirmationError("INVALID_INPUT");
      const checks = value.automatic
        ? automaticAuthorityContext(
            value.automatic.authority,
            value.automatic.repository,
            value.automatic.record,
          ).checks
        : [];
      const authorization = checks
        .map((check) => ` AND ((${check.sql})=1)`)
        .join("");
      const old = value.oldPayload,
        skipState = value.records.length === 0,
        predicate = skipState
          ? "1"
          : old === null
            ? "NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)"
            : "EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)";
      return {
        sql: `INSERT INTO account_access_operations(actor_id,route,operation_id,request_hash,receipt,created_at) SELECT ?,?,?,?,?,? WHERE (${predicate}) AND (${prerequisite.sql})${authorization} ON CONFLICT(actor_id,route,operation_id) DO NOTHING`,
        bindings: [
          plan.ownerId,
          TASK_CONFIRMATION_GATE_ROUTE,
          plan.operationId,
          plan.requestHash,
          value.gatePayload,
          value.createdAt,
          ...(skipState ? [] : [stateId(plan.ownerId)]),
          ...(skipState || old === null ? [] : [old]),
          ...prerequisite.bindings,
          ...checks.flatMap((check) => [...check.bindings]),
        ],
      };
    },
    committedCondition,
    winningGate: gateCondition,
    async verify(plan) {
      const value = metadata(plan);
      await identity.revalidate(value.principal, "own:intake:confirm");
      await verifyPlan(plan);
    },
    async verifyAutomatic(plan, authority, repository, record) {
      const value = metadata(plan),
        context = automaticAuthorityContext(authority, repository, record);
      if (
        !value.automatic ||
        value.automatic.authority !== authority ||
        repository.db !== env.DB ||
        context.ownerId !== plan.ownerId ||
        context.courseId !== value.courseId
      )
        throw new AccessError("FORBIDDEN");
      await assertChecks(context.currentChecks);
      await assertChecks([
        {
          sql: `SELECT CASE WHEN (${gateCondition(plan).sql}) THEN 1 ELSE 0 END`,
          bindings: gateCondition(plan).bindings,
        },
      ]);
      await verifyPlan(plan);
    },
    async read(principal) {
      const actor = await identity.revalidate(principal, "own:learning:read");
      const snapshot = await readSiteTaskState(
        env,
        await load(actor.accountId),
        { ownerId: actor.accountId, source: "provided" },
      );
      await identity.revalidate(principal, "own:learning:read");
      return snapshot;
    },
    async reviewReceipt(principal, input) {
      const actor = await identity.revalidate(principal, "own:tasks:write");
      await identity.revalidate(principal, "own:learning:read");
      try {
        const result = await readReviewTaskReceipt(
          env,
          { ownerId: actor.accountId, source: "provided" },
          input,
        );
        await identity.revalidate(principal, "own:learning:read");
        return result;
      } catch (error) {
        if (error instanceof AccessError) throw error;
        throw new TaskConfirmationError(
          error instanceof SiteTaskInputError
            ? "INVALID_INPUT"
            : error instanceof SiteTaskConflict
              ? "IDEMPOTENCY_CONFLICT"
              : "UNAVAILABLE",
        );
      }
    },
    async save(principal, input, data, saveOptions) {
      const actor = await identity.revalidate(principal, "own:tasks:write");
      try {
        if (
          input.kind === "link-material" ||
          input.kind === "unlink-material"
        ) {
          const result = await (
            input.kind === "unlink-material"
              ? unlinkSiteTaskMaterial
              : linkSiteTaskMaterial
          )(
            env,
            data || (await load(actor.accountId)),
            input,
            { ownerId: actor.accountId, source: "provided" },
            await identity.transactionChecks(principal),
          );
          await identity.revalidate(principal, "own:tasks:write");
          return result;
        }
        return await saveSiteTask(
          env,
          data || (await load(actor.accountId)),
          input,
          { ownerId: actor.accountId, source: "provided" },
          saveOptions,
        );
      } catch (error) {
        if (error instanceof AccessError) throw error;
        throw new TaskConfirmationError(
          error instanceof SiteTaskInputError
            ? "INVALID_INPUT"
            : error instanceof SiteTaskConflict
              ? "REVISION_CONFLICT"
              : "UNAVAILABLE",
        );
      }
    },
  };
}
