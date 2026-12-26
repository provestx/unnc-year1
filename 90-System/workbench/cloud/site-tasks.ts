import {
  manualLinkActive,
  manualLinkTableAvailable,
  manualUnlinkTableAvailable,
} from "./task-manual-material-state";
import type { Data, Task } from "../lib/workbench-types";
import { siteCourseIds, sitePatchValues } from "../lib/site-tasks.mjs";
import { taskKey } from "./task-details";
import { commitSiteWrites } from "./access/site-writes";
import { ReleaseMaintenanceError } from "../lib/access/release-maintenance";
import {
  reviewTaskLinkSchema,
  sameReviewCycle,
  sameReviewQuestion,
  type ReviewTaskLink,
  type ReviewTaskCheck,
} from "./review-task-link";

// Server-only boundary: the authenticated handler supplies both the owner and
// the allowed seed source. This interface grants no account write permissions.
export type SiteTaskScope = {
  ownerId: string;
  source: "legacy-admin" | "provided";
};
type StoreScope = SiteTaskScope & { stateId: string; receiptPrefix: string };
type SiteTask = Task & {
  savedAt?: string;
  legacyPending?: boolean;
  reviewLink?: ReviewTaskLink;
};
export type SiteTaskSaveOptions = {
  replayOnly?: boolean;
  conflictingLegacyReview?: (
    ids: readonly string[],
    links: readonly ReviewTaskLink[],
    restoringId?: string,
  ) => Promise<boolean>;
  reviewLink?: ReviewTaskLink;
  checks?: readonly ReviewTaskCheck[];
  preChecks?: readonly ReviewTaskCheck[];
};
export type SiteState = {
  version: 1;
  ownerId: string;
  tasks: SiteTask[];
  legacyPending: number;
  updatedAt: string | null;
};
type SaveResult = {
  saved: true;
  task: SiteTask;
  operationId: string;
  committedTask?: SiteTask;
};
type Receipt = SaveResult & {
  version: 1;
  ownerId: string;
  requestHash: string;
};
type SiteEnv = { DB: D1Database };
type LegacyOperation = {
  op_id: string;
  entity_id: string;
  kind: string;
  base: string;
  patch: string;
  result_page_id: string | null;
};
export class SiteTaskInputError extends Error {}
export class SiteTaskConflict extends Error {}
export class SiteTaskUnavailable extends Error {}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    value,
  );
function storeScope(scope: SiteTaskScope): StoreScope {
  if (!object(scope) || typeof scope.ownerId !== "string")
    throw new SiteTaskUnavailable("网站任务存储作用域未正确配置");
  const ownerId = scope.ownerId.toLowerCase(),
    legacy = scope.source === "legacy-admin" && ownerId === "legacy:admin",
    provided =
      scope.source === "provided" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        ownerId,
      );
  if (!legacy && !provided)
    throw new SiteTaskUnavailable("网站任务存储作用域未正确配置");
  return {
    ownerId,
    source: scope.source,
    stateId: "site-tasks:" + ownerId,
    receiptPrefix: "site-task-op:" + ownerId + ":",
  };
}
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(value);
const pageKey = (value: string) =>
  /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(
    value,
  )
    ? value.replaceAll("-", "").toLowerCase()
    : value;
const stable = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(stable)
    : object(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, stable(value[key])]),
        )
      : value;
async function hash(value: unknown) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(stable(value))),
      ),
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
function available(error: unknown): never {
  if (
    error instanceof SiteTaskInputError ||
    error instanceof SiteTaskConflict ||
    error instanceof SiteTaskUnavailable ||
    error instanceof ReleaseMaintenanceError
  )
    throw error;
  throw new SiteTaskUnavailable("网站任务暂时无法读取或保存，请稍后重试");
}
async function row(env: SiteEnv, id: string) {
  return env.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
    .bind(id)
    .first<{ payload: string }>();
}
function parseState(payload: string, scope: StoreScope): SiteState {
  const value = JSON.parse(payload);
  if (
    !object(value) ||
    value.version !== 1 ||
    value.ownerId !== scope.ownerId ||
    !Array.isArray(value.tasks) ||
    !Number.isSafeInteger(value.legacyPending) ||
    (value.legacyPending as number) < 0 ||
    !value.tasks.every(
      (task) =>
        object(task) &&
        (task.reviewLink === undefined ||
          reviewTaskLinkSchema.safeParse(task.reviewLink).success) &&
        typeof task.title === "string" &&
        typeof task.completed === "boolean" &&
        typeof task.version === "string" &&
        taskKey(task as Task),
    )
  )
    throw new SiteTaskUnavailable("网站任务保存记录格式异常，已保留原记录");
  const keys = value.tasks.map((task) => taskKey(task as Task));
  if (new Set(keys).size !== keys.length)
    throw new SiteTaskUnavailable("网站任务标识重复，已保留原记录");
  return value as unknown as SiteState;
}
async function receipt(
  env: SiteEnv,
  opId: string,
  requestHash: string,
  scope: StoreScope,
): Promise<SaveResult | null> {
  const saved = await row(env, scope.receiptPrefix + opId);
  if (!saved) return null;
  const value = JSON.parse(saved.payload) as Receipt;
  if (
    !object(value) ||
    value.version !== 1 ||
    value.ownerId !== scope.ownerId ||
    value.saved !== true ||
    value.operationId !== opId ||
    typeof value.requestHash !== "string" ||
    !object(value.task) ||
    typeof value.task.version !== "string" ||
    !taskKey(value.task)
  )
    throw new SiteTaskUnavailable("网站任务保存回执异常，已保留原记录");
  if (value.requestHash !== requestHash)
    throw new SiteTaskConflict("同一操作 ID 的内容不能改变");
  // An old completion replay must show a later durable reopen correctly.
  // The immutable receipt proves this operation committed; the response uses
  // the latest durable task rather than presenting an obsolete task state.
  const latest = await row(env, scope.stateId),
    task =
      latest &&
      parseState(latest.payload, scope).tasks.find(
        (task) => taskKey(task) === taskKey(value.task),
      );
  if (!task) throw new SiteTaskUnavailable("网站任务与保存回执不一致，请重试");
  return {
    saved: true,
    task,
    operationId: value.operationId,
    committedTask: value.task,
  };
}
async function legacyRows<T>(env: SiteEnv, sql: string): Promise<T[]> {
  try {
    const result = await env.DB.prepare(sql).all<T>();
    if (result.success !== true || !Array.isArray(result.results))
      throw new SiteTaskUnavailable("旧任务状态暂时无法读取，已保留原记录");
    return result.results;
  } catch (error) {
    // These optional legacy tables may not exist in an older installation.
    if (/no such table:/i.test(String(error))) return [];
    throw error;
  }
}
function projected(task: SiteTask, data: Data): SiteTask {
  const ids = siteCourseIds(task, data.courses) as string[],
    courses = ids.filter((id) =>
      data.courses.some((course) => course.id === id),
    );
  return {
    ...task,
    courseIds: ids,
    courses,
    course: courses.length === 1 ? courses[0] : null,
    courseMapping: ids.length === courses.length ? "website" : "unmapped",
    desiredCompleted: task.completed,
    webChecked: false,
    webCheckedAt: null,
    webSyncedAt: null,
    conflict: null,
    conflictVersion: null,
    syncError: null,
  };
}
async function seed(
  env: SiteEnv,
  data: Data,
  scope: StoreScope,
): Promise<SiteState> {
  const legacy =
      scope.source === "legacy-admin" && scope.ownerId === "legacy:admin",
    cached = legacy
      ? await legacyRows<{ payload: string }>(
          env,
          "SELECT payload FROM task_cache",
        )
      : [],
    ops = legacy
      ? await legacyRows<LegacyOperation>(
          env,
          "SELECT op_id,entity_id,kind,base,patch,result_page_id FROM task_operations WHERE status!='confirmed'",
        )
      : [],
    checks = legacy
      ? await legacyRows<{ page_id: string }>(
          env,
          "SELECT page_id FROM task_checks WHERE synced_at IS NULL",
        )
      : [],
    tasks = new Map<string, SiteTask>();
  for (const [index, raw] of data.tasks.entries()) {
    const task: SiteTask = { ...raw };
    // Imported/legacy snapshots are not authoritative review links. Only the
    // server-side linked creation path may add this field to the task state.
    delete task.reviewLink;
    let key = taskKey(task);
    if (!key) {
      key = "legacy_" + (await hash({ index, task })).slice(0, 32);
      task.id = key;
    }
    if (tasks.has(key))
      throw new SiteTaskUnavailable("旧任务标识重复，已保留原记录");
    tasks.set(key, task);
  }
  for (const cachedTask of cached) {
    const task = JSON.parse(cachedTask.payload) as SiteTask,
      key = taskKey(task);
    if (
      !key ||
      typeof task.title !== "string" ||
      typeof task.completed !== "boolean"
    )
      throw new SiteTaskUnavailable("旧任务缓存格式异常，已保留原记录");
    const old = tasks.get(key);
    tasks.set(key, { ...old, ...task, id: old?.id || task.id || null });
  }
  for (const op of ops) {
    const key = pageKey(op.result_page_id || op.entity_id),
      task = tasks.get(key);
    if (task) {
      task.legacyPending = true;
      continue;
    }
    const base = JSON.parse(op.base);
    if (op.kind !== "create") {
      if (
        object(base) &&
        taskKey(base as Task) &&
        typeof base.title === "string" &&
        typeof base.completed === "boolean"
      )
        tasks.set(taskKey(base as Task), {
          ...(base as SiteTask),
          legacyPending: true,
        });
      continue;
    }
    const patch = JSON.parse(op.patch);
    if (
      !object(patch) ||
      typeof patch.title !== "string" ||
      !identifier(op.op_id)
    )
      throw new SiteTaskUnavailable("旧新增任务记录格式异常，已保留原记录");
    const id = "legacy_draft_" + op.op_id;
    if (!identifier(id))
      throw new SiteTaskUnavailable("旧新增任务标识异常，已保留原记录");
    tasks.set(id, {
      id,
      pageId: id,
      title: patch.title,
      type: "事务",
      due: null,
      start: null,
      next: "旧新增记录尚未确认，请保存到网站",
      notion: "",
      course: null,
      optional: false,
      verified: false,
      overdue: false,
      withinWeek: false,
      changed: false,
      ...patch,
      completed: false,
      legacyPending: true,
      syncStatus: "legacy-draft",
    } as SiteTask);
  }
  for (const check of checks) {
    const task = tasks.get(pageKey(check.page_id));
    if (task) task.legacyPending = true;
  }
  const normalized = [];
  for (const raw of tasks.values()) {
    const task = projected(raw, data);
    // Source versions are retained separately; they are never website authority.
    const sourceVersion = task.version;
    delete task.version;
    delete task.operationId;
    task.syncStatus =
      task.syncStatus === "legacy-draft" ? "legacy-draft" : "legacy";
    task.version = "site-legacy:" + (await hash(task));
    normalized.push({ ...task, ...(sourceVersion ? { sourceVersion } : {}) });
  }
  return {
    version: 1,
    ownerId: scope.ownerId,
    tasks: normalized,
    legacyPending: ops.length + checks.length,
    updatedAt: null,
  };
}
async function current(env: SiteEnv, data: Data, scope: StoreScope) {
  const saved = await row(env, scope.stateId);
  return {
    payload: saved?.payload || null,
    state: saved
      ? parseState(saved.payload, scope)
      : await seed(env, data, scope),
  };
}
// Read-only preparation for a larger caller-owned D1 transaction. This does
// not grant permission, seed a live row, or commit a task independently.
export async function readSiteTaskState(
  env: SiteEnv,
  data: Data,
  inputScope: SiteTaskScope,
) {
  try {
    return await current(env, data, storeScope(inputScope));
  } catch (error) {
    available(error);
  }
}
export async function overlaySiteTasks(
  env: SiteEnv,
  data: Data,
  inputScope: SiteTaskScope,
) {
  try {
    const scope = storeScope(inputScope);
    let snapshot = await current(env, data, scope);
    let visible = snapshot.state.tasks;
    if (scope.source === "provided" && visible.length) {
      // Read lifecycle and links together, and fence the task snapshot. The
      // projection never changes task state, so restore reveals the same task
      // (including edits or completion) and shared-source tasks remain visible.
      const hasManualLinks = await manualLinkTableAvailable(env.DB);
      const hasManualUnlinks =
        hasManualLinks && (await manualUnlinkTableAvailable(env.DB));
      let matched = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        const requested = snapshot.state.tasks.map((task) => ({
          id: taskKey(task),
          review: task.reviewLink?.materialVersionId ?? null,
        }));
        const result = await env.DB.prepare(
          `
          WITH requested AS MATERIALIZED (
            SELECT json_extract(j.value,'$.id') AS taskId,
              json_extract(j.value,'$.review') AS reviewVersion
            FROM json_each(?) j
          ), automatic AS (
            SELECT l.task_id,COUNT(*) AS sources,
              SUM(CASE WHEN m.state='withdrawn' THEN 0 ELSE 1 END) AS activeSources
            FROM requested q
            JOIN material_task_links l ON l.owner_id=? AND l.task_id=q.taskId
            LEFT JOIN material_lifecycle m ON m.owner_id=l.owner_id
              AND m.version_id=l.material_version_id
            GROUP BY l.task_id
          ), manual AS (
            ${
              hasManualLinks
                ? `SELECT l.task_id,
              SUM(CASE WHEN m.state='withdrawn' THEN 0 ELSE 1 END) AS activeManualSources
            FROM requested q
            JOIN task_manual_material_links l ON l.owner_id=? AND l.task_id=q.taskId
            LEFT JOIN material_lifecycle m ON m.owner_id=l.owner_id
              AND m.version_id=l.material_version_id
            ${hasManualUnlinks ? `WHERE ${manualLinkActive("l")}` : ""}
            GROUP BY l.task_id`
                : `SELECT NULL AS task_id, 0 AS activeManualSources WHERE 0`
            }
          )
          SELECT q.taskId,
            (SELECT payload FROM workbench_snapshot WHERE id=?) IS ? AS snapshotMatches,
            EXISTS(SELECT 1 FROM material_lifecycle m WHERE m.owner_id=?
              AND m.version_id=q.reviewVersion AND m.state='withdrawn') AS reviewWithdrawn,
            COALESCE(a.sources,0) AS sources,
            COALESCE(a.activeSources,0) AS activeSources,
            COALESCE(manual.activeManualSources,0) AS activeManualSources
          FROM requested q
          LEFT JOIN automatic a ON a.task_id=q.taskId
          LEFT JOIN manual ON manual.task_id=q.taskId
        `,
        )
          .bind(
            JSON.stringify(requested),
            scope.ownerId,
            ...(hasManualLinks ? [scope.ownerId] : []),
            scope.stateId,
            snapshot.payload,
            scope.ownerId,
          )
          .all<{
            taskId: string;
            snapshotMatches: number;
            reviewWithdrawn: number;
            sources: number;
            activeSources: number;
            activeManualSources: number;
          }>();
        if (!result.success || result.results.length !== requested.length)
          throw new SiteTaskUnavailable("任务来源暂时无法核对，请稍后重试");
        if (result.results.every((row) => row.snapshotMatches === 1)) {
          const hidden = new Set(
            result.results
              .filter(
                (row) =>
                  (row.reviewWithdrawn === 1 &&
                    row.activeManualSources === 0) ||
                  (row.sources > 0 &&
                    row.activeSources === 0 &&
                    row.activeManualSources === 0),
              )
              .map((row) => row.taskId),
          );
          visible = snapshot.state.tasks.filter(
            (task) => !hidden.has(taskKey(task)),
          );
          matched = true;
          break;
        }
        snapshot = await current(env, data, scope);
        if (!snapshot.state.tasks.length) {
          visible = [];
          matched = true;
          break;
        }
      }
      if (!matched)
        throw new SiteTaskUnavailable("任务状态正在变化，请稍后重试");
    }
    const { state } = snapshot;
    data.tasks = visible.map((task) => projected(task, data));
    data.taskSync = {
      authority: "website",
      configured: true,
      schemaReady: true,
      pending: 0,
      failed: 0,
      queueRemaining: 0,
      retryable: 0,
      legacyPending: state.legacyPending,
      readAt: state.updatedAt || undefined,
    };
  } catch (error) {
    available(error);
  }
}
export async function saveSiteTask(
  env: SiteEnv,
  data: Data,
  input: Record<string, unknown>,
  inputScope: SiteTaskScope,
  saveOptions: SiteTaskSaveOptions = {},
): Promise<SaveResult> {
  try {
    const scope = storeScope(inputScope);
    if (
      !object(input) ||
      Object.keys(input).some(
        (key) =>
          !["opId", "kind", "pageId", "baseVersion", "patch"].includes(key),
      )
    )
      throw new SiteTaskInputError("任务请求字段无效");
    if (!uuid(input.opId)) throw new SiteTaskInputError("操作 UUID 无效");
    if (!["create", "update"].includes(input.kind as string))
      throw new SiteTaskInputError("任务操作无效");
    const reviewLink =
      saveOptions.reviewLink === undefined
        ? undefined
        : reviewTaskLinkSchema.parse(saveOptions.reviewLink);
    if (
      reviewLink &&
      (input.kind !== "create" ||
        !saveOptions.checks?.length ||
        !object(input.patch) ||
        typeof input.patch.due !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(input.patch.due))
    )
      throw new SiteTaskInputError("复习关联条件无效");
    if (
      !reviewLink &&
      (saveOptions.checks?.length || saveOptions.preChecks?.length)
    )
      throw new SiteTaskInputError("复习关联条件无效");
    const opId = input.opId.toLowerCase(),
      requestHash = await hash(
        reviewLink ? { ...input, opId, reviewLink } : { ...input, opId },
      ),
      replay = await receipt(env, opId, requestHash, scope);
    if (replay) return replay;
    if (saveOptions.replayOnly)
      throw new SiteTaskInputError("建议时间已过期，请选择新的复测安排");
    const { state, payload } = await current(env, data, scope),
      create = input.kind === "create";
    if (
      !create &&
      (!identifier(input.pageId) ||
        typeof input.baseVersion !== "string" ||
        !input.baseVersion ||
        input.baseVersion.length > 200)
    )
      throw new SiteTaskInputError("任务标识或保存版本无效");
    if (
      reviewLink &&
      state.tasks.some(
        (task) =>
          task.reviewLink && sameReviewCycle(task.reviewLink, reviewLink),
      )
    )
      throw new SiteTaskConflict("此复习已安排，请刷新后查看");
    const key = create ? "site_" + opId : pageKey(input.pageId as string),
      matches = state.tasks.filter(
        (task) => taskKey(task) === key || task.id === key,
      );
    if (matches.length > 1)
      throw new SiteTaskInputError("任务标识重复，请使用唯一的任务地址");
    const existing = matches[0];
    if (create && existing)
      throw new SiteTaskConflict("此任务已创建，请刷新后重试");
    if (!create && !existing)
      throw new SiteTaskInputError("任务不存在或不属于此空间");
    if (!create && existing?.version !== input.baseVersion)
      throw new SiteTaskConflict("任务已在其他页面改变，请刷新后重新编辑");
    let patch: Partial<Task>;
    try {
      patch = sitePatchValues(input.patch, data.courses, create, existing);
    } catch (error) {
      throw new SiteTaskInputError(
        error instanceof Error ? error.message : "任务字段无效",
      );
    }
    // A new receipt or a manual restore must not create a second open
    // commitment for this exact source version and question. Closing either
    // of two historical duplicates must always remain possible.
    const restoring =
      existing &&
      (existing.completed || existing.archived) &&
      !(patch.completed ?? existing.completed) &&
      !(patch.archived ?? existing.archived);
    if (reviewLink || restoring) {
      const active = state.tasks.filter(
        (t) => t !== existing && !t.completed && !t.archived,
      );
      const activating = reviewLink ?? existing?.reviewLink;
      const conflict = "这道题已有未完成的复习安排，请先查看原任务";
      if (
        activating &&
        active.some(
          (other) =>
            other.reviewLink &&
            sameReviewQuestion(other.reviewLink, activating),
        )
      )
        throw new SiteTaskConflict(conflict);
      // A pre-upgrade task may have no explicit link on either side.
      if (active.length && saveOptions.conflictingLegacyReview) {
        const links = activating
          ? [activating]
          : active.flatMap((t) => (t.reviewLink ? [t.reviewLink] : []));
        const legacyId = (task: SiteTask) => {
          const id = taskKey(task);
          return !task.reviewLink &&
            id?.startsWith("site_") &&
            uuid(id.slice(5))
            ? id
            : null;
        };
        const restoringId = !activating && existing ? legacyId(existing) : null;
        const ids = active
          .map(legacyId)
          .filter((id): id is string => id !== null);
        if (restoringId) ids.push(restoringId);
        if (
          (activating || restoringId) &&
          ids.length &&
          (await saveOptions.conflictingLegacyReview(
            ids,
            links,
            restoringId ?? undefined,
          ))
        )
          throw new SiteTaskConflict(conflict);
      }
    }
    const time = new Date().toISOString(),
      task = projected(
        {
          ...(existing || {
            id: key,
            pageId: key,
            title: "",
            type: "事务",
            due: null,
            start: null,
            next: "",
            notion: "",
            course: null,
            optional: false,
            completed: false,
            verified: true,
            overdue: false,
            withinWeek: false,
            changed: false,
          }),
          ...patch,
          ...(reviewLink ? { reviewLink } : {}),
          version: "site:" + opId,
          savedAt: time,
          legacyPending: false,
          syncStatus: "saved",
          operationId: opId,
        },
        data,
      ),
      nextState: SiteState = {
        ...state,
        updatedAt: time,
        tasks: create
          ? [...state.tasks, task]
          : state.tasks.map((old) => (old === existing ? task : old)),
      },
      nextPayload = JSON.stringify(nextState),
      result: Receipt = {
        version: 1,
        ownerId: scope.ownerId,
        requestHash,
        saved: true,
        task,
        operationId: opId,
      },
      receiptId = scope.receiptPrefix + opId;
    // Both state and receipt commit in one D1 transaction. The receipt guard
    // prevents a concurrent reused UUID from ever applying different content.
    const guarded = (checks: readonly ReviewTaskCheck[]) =>
      checks.map((check) =>
        env.DB.prepare(
          `SELECT CASE WHEN (SELECT * FROM (${check.sql}))=1 THEN 1 ELSE json('review-task-guard-failed') END`,
        ).bind(...check.bindings),
      );
    const guards = guarded(saveOptions.checks ?? []);
    // A snapshot comparison is valid only before the task update. Authority,
    // source and learning evidence guards remain checked both before/after.
    const preGuards = guarded(saveOptions.preChecks ?? []);
    const writes = [
      env.DB.prepare(
        "INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE workbench_snapshot.payload=? AND NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)",
      ).bind(scope.stateId, nextPayload, receiptId, payload, receiptId),
      env.DB.prepare(
        "INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?) ON CONFLICT(id) DO NOTHING",
      ).bind(receiptId, JSON.stringify(result), scope.stateId, nextPayload),
    ];
    const batch = await commitSiteWrites(env.DB, [
      ...preGuards,
      ...guards,
      ...writes,
      ...guards,
    ]);
    if (batch.length !== 2 + preGuards.length + guards.length * 2)
      throw new SiteTaskUnavailable("网站任务未取得可靠保存回执，请重试");
    const results = batch.slice(
      preGuards.length + guards.length,
      preGuards.length + guards.length + 2,
    );
    if (
      !Array.isArray(results) ||
      results.length !== 2 ||
      results.some(
        (write) =>
          write.success !== true || !Number.isSafeInteger(write.meta?.changes),
      )
    )
      throw new SiteTaskUnavailable("网站任务未取得可靠保存回执，请重试");
    const confirmed = await receipt(env, opId, requestHash, scope);
    if (confirmed) return confirmed;
    if (results[0].meta.changes === 0)
      throw new SiteTaskConflict("任务已在其他页面改变，请刷新后重新编辑");
    throw new SiteTaskUnavailable("网站任务未取得保存回执，请重试");
  } catch (error) {
    available(error);
  }
}

// A user-selected material link is not extraction evidence. It has its own
// idempotency receipt and commits only while the owner, task version, and
// active upload receipt still match the values the user selected.
export async function linkSiteTaskMaterial(
  env: SiteEnv,
  data: Data,
  input: Record<string, unknown>,
  inputScope: SiteTaskScope,
  authorityChecks: readonly ReviewTaskCheck[],
) {
  try {
    if (!authorityChecks.length)
      throw new SiteTaskUnavailable("账号状态无法确认");
    const scope = storeScope(inputScope);
    if (
      scope.source !== "provided" ||
      Object.keys(input).some(
        (k) =>
          ![
            "kind",
            "opId",
            "pageId",
            "baseVersion",
            "materialVersionId",
          ].includes(k),
      ) ||
      input.kind !== "link-material" ||
      !uuid(input.opId) ||
      !identifier(input.pageId) ||
      typeof input.baseVersion !== "string" ||
      !input.baseVersion ||
      input.baseVersion.length > 200 ||
      !uuid(input.materialVersionId)
    )
      throw new SiteTaskInputError("关联资料请求无效");
    const opId = input.opId.toLowerCase(),
      material = input.materialVersionId.toLowerCase(),
      key = pageKey(input.pageId),
      hashValue = await hash({ ...input, opId, materialVersionId: material }),
      receiptId = "site-task-material-op:" + scope.ownerId + ":" + opId;
    const readReceipt = async () => {
      const saved = await row(env, receiptId);
      if (!saved) return null;
      const value = JSON.parse(saved.payload);
      if (
        !object(value) ||
        value.ownerId !== scope.ownerId ||
        value.operationId !== opId ||
        value.saved !== true ||
        typeof value.requestHash !== "string"
      )
        throw new SiteTaskUnavailable("关联回执异常");
      if (value.requestHash !== hashValue)
        throw new SiteTaskConflict("同一操作 ID 的内容不能改变");
      if (value.taskId !== input.pageId || value.materialVersionId !== material)
        throw new SiteTaskUnavailable("关联回执异常");
      return value;
    };
    const replay = await readReceipt();
    if (replay) return replay;
    const hasUnlinks = await manualUnlinkTableAvailable(env.DB);
    const previousUnlink = hasUnlinks
      ? await env.DB.prepare(
          "SELECT operation_id FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=?",
        )
          .bind(scope.ownerId, key, material)
          .first<{ operation_id: string }>()
      : null;
    const { state, payload } = await current(env, data, scope);
    const matches = state.tasks.filter(
      (t) => taskKey(t) === key || t.id === key,
    );
    if (matches.length !== 1)
      throw new SiteTaskInputError("任务不存在或不属于此空间");
    if (matches[0].version !== input.baseVersion)
      throw new SiteTaskConflict("任务已改变，请刷新后重试");
    const hasMaterial = async () =>
      env.DB.prepare(
        `SELECT 1 AS ok FROM material_upload_receipts r JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id AND i.state='committed' JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id WHERE r.owner_id=? AND r.version_id=? AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL LIMIT 1`,
      )
        .bind(scope.ownerId, material)
        .first<{ ok: number }>();
    if (!(await hasMaterial()))
      throw new SiteTaskInputError("资料不存在或不可用");
    const result = {
      version: 1,
      ownerId: scope.ownerId,
      operationId: opId,
      requestHash: hashValue,
      saved: true,
      taskId: input.pageId,
      materialVersionId: material,
    };
    const guard = env.DB.prepare(
      `SELECT CASE WHEN ((${payload === null ? "NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)" : "EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)"}) AND EXISTS(SELECT 1 FROM material_upload_receipts r JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id AND i.state='committed' JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id WHERE r.owner_id=? AND r.version_id=? AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL)) OR EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?) THEN 1 ELSE json('manual-link-conflict') END`,
    ).bind(
      ...(payload === null ? [scope.stateId] : [scope.stateId, payload]),
      scope.ownerId,
      material,
      receiptId,
      JSON.stringify(result),
    );
    try {
      const authority = authorityChecks.map((check) =>
        env.DB.prepare(
          `SELECT CASE WHEN (SELECT * FROM (${check.sql}))=1 THEN 1 ELSE json('manual-link-authority-rejected') END`,
        ).bind(...check.bindings),
      );
      const unlinkGuard = hasUnlinks
        ? [
            env.DB.prepare(
              `SELECT CASE WHEN (${previousUnlink ? "EXISTS(SELECT 1 FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=? AND operation_id=?)" : "NOT EXISTS(SELECT 1 FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=?)"}) OR EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?) THEN 1 ELSE json('manual-link-state-conflict') END`,
            ).bind(
              scope.ownerId,
              key,
              material,
              ...(previousUnlink ? [previousUnlink.operation_id] : []),
              receiptId,
              JSON.stringify(result),
            ),
          ]
        : [];
      const committed = await commitSiteWrites(env.DB, [
        ...authority,
        ...unlinkGuard,
        guard,
        env.DB.prepare(
          "INSERT INTO task_manual_material_links(owner_id,task_id,material_version_id,created_at) SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?) ON CONFLICT(owner_id,task_id,material_version_id) DO NOTHING",
        ).bind(
          scope.ownerId,
          key,
          material,
          new Date().toISOString(),
          receiptId,
        ),
        ...(hasUnlinks
          ? [
              env.DB.prepare(
                "INSERT INTO task_manual_material_unlinks(owner_id,task_id,material_version_id,state,updated_at,operation_id) SELECT ?,?,?,'linked',?,? WHERE NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?) ON CONFLICT(owner_id,task_id,material_version_id) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at,operation_id=excluded.operation_id",
              ).bind(
                scope.ownerId,
                key,
                material,
                new Date().toISOString(),
                opId,
                receiptId,
              ),
            ]
          : []),
        hasUnlinks
          ? env.DB.prepare(
              "INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE EXISTS(SELECT 1 FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=? AND state='linked' AND operation_id=?) ON CONFLICT(id) DO NOTHING",
            ).bind(
              receiptId,
              JSON.stringify(result),
              scope.ownerId,
              key,
              material,
              opId,
            )
          : env.DB.prepare(
              "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
            ).bind(receiptId, JSON.stringify(result)),
        env.DB.prepare(
          `SELECT CASE WHEN EXISTS(SELECT 1 FROM task_manual_material_links WHERE owner_id=? AND task_id=? AND material_version_id=?) AND EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?) THEN 1 ELSE json('manual-link-not-committed') END`,
        ).bind(scope.ownerId, key, material, receiptId, JSON.stringify(result)),
        ...authority,
      ]);
      if (
        committed.length !== 4 + authority.length * 2 + (hasUnlinks ? 2 : 0) ||
        committed.some((item) => item.success !== true)
      )
        throw new SiteTaskUnavailable("关联结果未确认，请重试");
    } catch (error) {
      const existing = await readReceipt();
      if (existing) return existing;
      const fresh = await current(env, data, scope);
      if (fresh.payload !== payload)
        throw new SiteTaskConflict("任务已改变，请刷新后重试");
      if (!(await hasMaterial()))
        throw new SiteTaskInputError("资料不存在或不可用");
      throw error;
    }
    const confirmed = await readReceipt();
    if (!confirmed) throw new SiteTaskUnavailable("关联结果未确认，请重试");
    return confirmed;
  } catch (error) {
    available(error);
  }
}

// Unlink only the selected association. Original links and receipts are retained.
export async function unlinkSiteTaskMaterial(
  env: SiteEnv,
  data: Data,
  input: Record<string, unknown>,
  inputScope: SiteTaskScope,
  authorityChecks: readonly ReviewTaskCheck[],
) {
  try {
    if (!authorityChecks.length)
      throw new SiteTaskUnavailable("账号状态无法确认");
    const scope = storeScope(inputScope);
    if (
      scope.source !== "provided" ||
      Object.keys(input).some(
        (k) =>
          ![
            "kind",
            "opId",
            "pageId",
            "baseVersion",
            "materialVersionId",
          ].includes(k),
      ) ||
      input.kind !== "unlink-material" ||
      !uuid(input.opId) ||
      !identifier(input.pageId) ||
      typeof input.baseVersion !== "string" ||
      !input.baseVersion ||
      input.baseVersion.length > 200 ||
      !uuid(input.materialVersionId)
    )
      throw new SiteTaskInputError("撤销关联请求无效");
    const opId = input.opId.toLowerCase(),
      material = input.materialVersionId.toLowerCase(),
      key = pageKey(input.pageId),
      requestHash = await hash({ ...input, opId, materialVersionId: material }),
      receiptId = `site-task-material-unlink-op:${scope.ownerId}:${opId}`;
    const readReceipt = async () => {
      const saved = await row(env, receiptId);
      if (!saved) return null;
      const value = JSON.parse(saved.payload);
      if (
        !object(value) ||
        value.version !== 1 ||
        value.ownerId !== scope.ownerId ||
        value.operationId !== opId ||
        value.saved !== true ||
        typeof value.requestHash !== "string"
      )
        throw new SiteTaskUnavailable("撤销关联回执异常");
      if (value.requestHash !== requestHash)
        throw new SiteTaskConflict("同一操作 ID 的内容不能改变");
      if (value.taskId !== input.pageId || value.materialVersionId !== material)
        throw new SiteTaskUnavailable("撤销关联回执异常");
      return value;
    };
    const replay = await readReceipt();
    if (replay) return replay;
    if (!(await manualUnlinkTableAvailable(env.DB)))
      throw new SiteTaskUnavailable("撤销关联暂不可用");
    const previousState = await env.DB.prepare(
      "SELECT state,operation_id FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=?",
    )
      .bind(scope.ownerId, key, material)
      .first<{ state: string; operation_id: string }>();
    if (previousState && previousState.state !== "linked")
      throw new SiteTaskConflict("关联状态已变化，请刷新后重试");
    const { state, payload } = await current(env, data, scope);
    const matches = state.tasks.filter(
      (t) => taskKey(t) === key || t.id === key,
    );
    if (matches.length !== 1)
      throw new SiteTaskInputError("任务不存在或不属于此空间");
    if (matches[0].version !== input.baseVersion)
      throw new SiteTaskConflict("任务已改变，请刷新后重试");
    const result = {
      version: 1,
      ownerId: scope.ownerId,
      operationId: opId,
      requestHash,
      saved: true,
      taskId: input.pageId,
      materialVersionId: material,
    };
    const serialized = JSON.stringify(result);
    const authority = authorityChecks.map((check) =>
      env.DB.prepare(
        `SELECT CASE WHEN (SELECT * FROM (${check.sql}))=1 THEN 1 ELSE json('manual-unlink-authority-rejected') END`,
      ).bind(...check.bindings),
    );
    const guard = env.DB.prepare(
      `SELECT CASE WHEN ((${payload === null ? "NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?)" : "EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?)"}) AND EXISTS(SELECT 1 FROM task_manual_material_links WHERE owner_id=? AND task_id=? AND material_version_id=?) AND ${previousState ? "EXISTS(SELECT 1 FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=? AND state='linked' AND operation_id=?)" : "NOT EXISTS(SELECT 1 FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=?)"}) OR EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?) THEN 1 ELSE json('manual-unlink-conflict') END`,
    ).bind(
      ...(payload === null ? [scope.stateId] : [scope.stateId, payload]),
      scope.ownerId,
      key,
      material,
      scope.ownerId,
      key,
      material,
      ...(previousState ? [previousState.operation_id] : []),
      receiptId,
      serialized,
    );
    try {
      const writes = await commitSiteWrites(env.DB, [
        ...authority,
        guard,
        env.DB.prepare(
          "INSERT INTO task_manual_material_unlinks(owner_id,task_id,material_version_id,state,updated_at,operation_id) SELECT ?,?,?,'unlinked',?,? WHERE NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=?) ON CONFLICT(owner_id,task_id,material_version_id) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at,operation_id=excluded.operation_id",
        ).bind(
          scope.ownerId,
          key,
          material,
          new Date().toISOString(),
          opId,
          receiptId,
        ),
        env.DB.prepare(
          "INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE EXISTS(SELECT 1 FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=? AND state='unlinked' AND operation_id=?) ON CONFLICT(id) DO NOTHING",
        ).bind(receiptId, serialized, scope.ownerId, key, material, opId),
        env.DB.prepare(
          "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND payload=?) THEN 1 ELSE json('manual-unlink-not-committed') END",
        ).bind(receiptId, serialized),
        ...authority,
      ]);
      if (
        writes.length !== 4 + authority.length * 2 ||
        writes.some((item) => item.success !== true)
      )
        throw new SiteTaskUnavailable("撤销关联结果未确认，请重试");
    } catch (error) {
      const existing = await readReceipt();
      if (existing) return existing;
      const fresh = await current(env, data, scope);
      const nowUnlinked = await env.DB.prepare(
        "SELECT operation_id FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=?",
      )
        .bind(scope.ownerId, key, material)
        .first();
      if (
        fresh.payload !== payload ||
        (nowUnlinked as { operation_id?: string } | null)?.operation_id !==
          previousState?.operation_id
      )
        throw new SiteTaskConflict("关联状态已变化，请刷新后重试");
      throw error;
    }
    const confirmed = await readReceipt();
    if (!confirmed) throw new SiteTaskUnavailable("撤销关联结果未确认，请重试");
    return confirmed;
  } catch (error) {
    available(error);
  }
}

// Recover a possibly committed review arrangement before re-evaluating its
// original evidence: the basis may have changed after the commit. The caller
// supplies only the original operation, basis and date, not untrusted links.
export async function readReviewTaskReceipt(
  env: SiteEnv,
  inputScope: SiteTaskScope,
  input: {
    operationId: string;
    sessionId: string;
    answerId: string;
    date: string;
  },
): Promise<SaveResult | null> {
  try {
    const scope = storeScope(inputScope);
    const day = new Date(`${input.date}T00:00:00Z`);
    if (
      !uuid(input.operationId) ||
      !uuid(input.sessionId) ||
      !uuid(input.answerId) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
      !Number.isFinite(+day) ||
      day.toISOString().slice(0, 10) !== input.date
    )
      throw new SiteTaskInputError("复习安排回执参数无效");
    const opId = input.operationId.toLowerCase();
    const rowData = await row(env, scope.receiptPrefix + opId);
    if (!rowData) return null;
    const original = JSON.parse(rowData.payload) as Receipt;
    if (
      !object(original) ||
      original.version !== 1 ||
      original.ownerId !== scope.ownerId ||
      original.operationId !== opId ||
      original.saved !== true ||
      typeof original.requestHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(original.requestHash) ||
      !object(original.task) ||
      taskKey(original.task) !== `site_${opId}` ||
      typeof original.task.version !== "string"
    )
      throw new SiteTaskUnavailable("网站任务保存回执异常，已保留原记录");
    const parsed = reviewTaskLinkSchema.safeParse(original.task.reviewLink);
    if (
      !parsed.success ||
      parsed.data.sessionId !== input.sessionId ||
      parsed.data.answerId !== input.answerId ||
      original.task.due !== input.date
    )
      throw new SiteTaskConflict("同一操作 ID 的复习安排内容不能改变");
    const state = await row(env, scope.stateId);
    const latest =
      state &&
      parseState(state.payload, scope).tasks.find(
        (task) => taskKey(task) === taskKey(original.task),
      );
    if (
      !latest ||
      !latest.reviewLink ||
      !sameReviewCycle(latest.reviewLink, parsed.data)
    )
      throw new SiteTaskUnavailable("复习任务与保存回执不一致，请重试");
    return {
      saved: true,
      task: latest,
      operationId: opId,
      committedTask: original.task,
    };
  } catch (error) {
    available(error);
  }
}

// Prepare (but do not commit) the linked task update for the *same* D1 batch
// as a saved don't-know or queued grading attempt. A read-only expected payload
// still fences a concurrent task creation when there is no current link.
export async function prepareReviewTaskCompletion(
  ownerId: string,
  snapshot: { state: SiteState; payload: string | null },
  selection: {
    materialVersionId: string;
    setId: string;
    setRevision: string;
    questionIds: string[];
  },
  basis: { sessionId: string; answerId: string },
  operationId: string,
  now: string,
  legacyProof?: { taskId: string; receiptHash: string; receiptDigest: string },
  legacyReceiptPayload?: string,
): Promise<import("./review-task-link").ReviewTaskCompletion> {
  const scope = storeScope({ ownerId, source: "provided" });
  if (
    !uuid(operationId) ||
    selection.questionIds.length !== 1 ||
    !Number.isFinite(Date.parse(now))
  )
    throw new SiteTaskInputError("复习完成条件无效");
  const link = reviewTaskLinkSchema.parse({
    version: 1,
    materialVersionId: selection.materialVersionId,
    setId: selection.setId,
    setRevision: selection.setRevision,
    questionId: selection.questionIds[0],
    ...basis,
  });
  const state =
    snapshot.payload === null
      ? snapshot.state
      : parseState(snapshot.payload, scope);
  if (state.ownerId !== scope.ownerId)
    throw new SiteTaskUnavailable("复习任务来源无效");
  const matched = state.tasks.filter(
    (task) => task.reviewLink && sameReviewCycle(task.reviewLink, link),
  );
  if (legacyProof) {
    if (
      legacyProof.taskId !== `site_${basis.answerId}` ||
      !/^[0-9a-f]{64}$/.test(legacyProof.receiptHash) ||
      !/^[0-9a-f]{64}$/.test(legacyProof.receiptDigest) ||
      typeof legacyReceiptPayload !== "string"
    )
      throw new SiteTaskInputError("旧复习回执无效");
    const old = state.tasks.find(
      (task) => taskKey(task) === legacyProof.taskId && !task.reviewLink,
    );
    if (old) matched.push(old);
  }
  if (matched.length > 1) throw new SiteTaskUnavailable("复习任务关联重复");
  const task = matched[0];
  if (!task || task.completed || task.archived)
    return {
      expectedPayload: snapshot.payload,
      nextPayload: null,
      receiptPayload: null,
      ...(legacyProof ? { legacyReceiptPayload } : {}),
    };
  if (!snapshot.payload || !taskKey(task) || typeof task.version !== "string")
    throw new SiteTaskUnavailable("复习任务状态无效");
  const opId = operationId.toLowerCase();
  const input = {
    opId,
    kind: "update",
    pageId: taskKey(task)!,
    baseVersion: task.version,
    patch: { completed: true },
  };
  const updated: SiteTask = {
    ...task,
    completed: true,
    desiredCompleted: true,
    version: "site:" + opId,
    savedAt: now,
    operationId: opId,
    syncStatus: "saved",
    legacyPending: false,
  };
  const next: SiteState = {
    ...state,
    updatedAt: now,
    tasks: state.tasks.map((item) => (item === task ? updated : item)),
  };
  const receipt: Receipt = {
    version: 1,
    ownerId: scope.ownerId,
    requestHash: await hash(input),
    saved: true,
    task: updated,
    operationId: opId,
  };
  return {
    expectedPayload: snapshot.payload,
    nextPayload: JSON.stringify(next),
    receiptPayload: JSON.stringify(receipt),
    ...(legacyProof ? { legacyReceiptPayload } : {}),
  };
}
