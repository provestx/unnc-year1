import {
  TASK_SOURCE,
  fields,
  notionId,
  fromPage,
  patchValues,
  mergeFields,
  properties,
  equal,
  taskView,
  resolveConflict,
  conflictDetails,
  incrementalAfter,
} from "../lib/tasks.mjs";
import type { Data, Task, TaskSync } from "../lib/workbench-types";
import { taskKey } from "./task-details";
export type TaskEnv = {
  DB: D1Database;
  NOTION_TOKEN?: string;
  NOTION_TASK_SYNC_ENABLED?: string;
};
export class TaskQueueConflict extends Error {}
function activeOperationConstraint(error: unknown) {
  const matches = (value: unknown) =>
    value instanceof Error &&
    /(?:^|:\s*)UNIQUE constraint failed:\s*task_operations\.entity_id(?:\s*$|:\s*SQLITE_CONSTRAINT(?:_UNIQUE)?\s*$)/i.test(
      value.message,
    );
  return matches(error) || (error instanceof Error && matches(error.cause));
}
type Op = {
  op_id: string;
  entity_id: string;
  kind: string;
  base_version: string;
  base: string;
  patch: string;
  status: string;
  attempts: number;
  created_at: string;
  conflict: string | null;
  error: string | null;
  result_page_id: string | null;
  request_hash: string;
  next_attempt_at: string | null;
};
type Metrics = {
  httpRequests: number;
  retries: number;
  cacheHits: number;
  cacheWrites: number;
  operationsAttempted: number;
  modelCalls: number;
};
type SyncState = {
  watermarkVersion?: 1;
  schemaCheckedAt?: string;
  cursor?: string;
  readAt?: string;
  lastReconciledAt?: string | null;
  lastQueueDrainedAt?: string | null;
  lastError?: string | null;
  retryAt?: string | null;
  readComplete?: boolean;
  metrics?: { lastRun: Metrics; cumulative: Metrics };
};
const emptyMetrics = (): Metrics => ({
  httpRequests: 0,
  retries: 0,
  cacheHits: 0,
  cacheWrites: 0,
  operationsAttempted: 0,
  modelCalls: 0,
});
const uuid = (v: unknown) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    v,
  );
const now = () => new Date().toISOString();
const legacyConflict =
  "(status='conflict' AND conflict IS NOT NULL AND json_type(conflict,'$.version') IS NULL)";
const queuedOperation =
  "(status IN ('pending','uncertain') OR (status='failed' AND next_attempt_at IS NOT NULL) OR " +
  legacyConflict +
  ")";
export const taskConnected = (env: TaskEnv) =>
  !!env.NOTION_TOKEN && env.NOTION_TASK_SYNC_ENABLED === "true";
async function hash(value: unknown) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(value)),
      ),
    ),
  )
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}
async function stamp(task: Task) {
  const contentHash = await hash({
    ...Object.fromEntries(fields.map((k) => [k, task[k as keyof Task]])),
    archived: !!task.archived,
  });
  const editedAt = task.editedAt || task.version || "";
  if (!Number.isFinite(Date.parse(editedAt)))
    throw new Error("Notion编辑版本无效，未推进读取游标");
  task.editedAt = editedAt;
  task.version = editedAt + "#" + contentHash;
  return contentHash;
}
async function cache(
  env: TaskEnv,
  task: Task,
  owner: string,
  metrics?: Metrics,
) {
  await lease(env, owner);
  const contentHash = await stamp(task),
    old = await env.DB.prepare(
      "SELECT version,content_hash FROM task_cache WHERE page_id=?",
    )
      .bind(task.pageId)
      .first<{ version: string; content_hash: string }>();
  if (
    old &&
    old.version === task.editedAt &&
    old.content_hash === contentHash
  ) {
    if (metrics) metrics.cacheHits++;
  } else {
    await env.DB.prepare(
      "INSERT INTO task_versions(page_id,version,payload) VALUES(?,?,?) ON CONFLICT(page_id,version) DO NOTHING",
    )
      .bind(task.pageId, task.version, JSON.stringify(task))
      .run();
    await lease(env, owner);
    await env.DB.prepare(
      "INSERT INTO task_cache(page_id,version,observed_at,content_hash,payload) VALUES(?,?,?,?,?) ON CONFLICT(page_id) DO UPDATE SET version=excluded.version,observed_at=excluded.observed_at,content_hash=excluded.content_hash,payload=excluded.payload WHERE excluded.version>=task_cache.version",
    )
      .bind(
        task.pageId,
        task.editedAt,
        now(),
        contentHash,
        JSON.stringify(task),
      )
      .run();
    if (metrics) metrics.cacheWrites++;
  }
  await lease(env, owner);
  // Retire historical positive checks on fresh reads, including Notion reopening.
  await env.DB.prepare(
    "DELETE FROM task_checks WHERE page_id=? AND checked_at<=? AND (synced_at IS NOT NULL OR ?=1)",
  )
    .bind(task.pageId, task.editedAt, task.completed ? 1 : 0)
    .run();
}
async function syncState(env: TaskEnv): Promise<SyncState> {
  const row = await env.DB.prepare(
    "SELECT payload FROM task_sync_state WHERE id='sync'",
  ).first<{ payload: string }>();
  return row ? JSON.parse(row.payload) : {};
}
export async function taskStatus(env: TaskEnv): Promise<TaskSync> {
  try {
    await env.DB.prepare("SELECT version FROM task_versions LIMIT 1").first();
    const counts = await env.DB.prepare(
      "SELECT SUM(status IN ('pending','uncertain')) pending,SUM(status IN ('failed','conflict')) failed,SUM(" +
        queuedOperation +
        ") queueRemaining,SUM(" +
        queuedOperation +
        " AND (next_attempt_at IS NULL OR next_attempt_at<=?)) retryable,MIN(created_at) oldestPendingAt,MIN(next_attempt_at) nextAttemptAt FROM task_operations WHERE status!='confirmed'",
    )
      .bind(now())
      .first<{
        pending: number;
        failed: number;
        queueRemaining: number;
        retryable: number;
        oldestPendingAt: string | null;
        nextAttemptAt: string | null;
      }>();
    const state = await syncState(env),
      total = await env.DB.prepare(
        "SELECT count(*) total FROM task_cache WHERE COALESCE(json_extract(payload,'$.archived'),0)=0",
      ).first<{ total: number }>();
    const difference = await env.DB.prepare(
      "SELECT count(*) total FROM task_operations o JOIN json_each(o.patch) j LEFT JOIN task_cache c ON c.page_id=COALESCE(o.result_page_id,o.entity_id) WHERE o.status!='confirmed' AND json_extract(c.payload,'$.'||j.key) IS NOT j.value",
    ).first<{ total: number }>();
    const legacy = await env.DB.prepare(
      "SELECT count(*) total FROM task_checks WHERE synced_at IS NULL",
    ).first<{ total: number }>();
    const failure = await env.DB.prepare(
      "SELECT error FROM task_operations WHERE status!='confirmed' AND error IS NOT NULL ORDER BY updated_at DESC,op_id DESC LIMIT 1",
    ).first<{ error: string }>();
    return {
      ...state,
      lastError: state.lastError || failure?.error || null,
      configured: taskConnected(env),
      schemaReady: true,
      pending: counts?.pending || 0,
      failed: counts?.failed || 0,
      queueRemaining: counts?.queueRemaining || 0,
      retryable: counts?.retryable || 0,
      oldestPendingAt: counts?.oldestPendingAt || null,
      nextAttemptAt: counts?.nextAttemptAt || null,
      legacyPending: legacy?.total || 0,
      notionTotal: state.readAt ? total?.total || 0 : undefined,
      differences: difference?.total || 0,
    };
  } catch (e) {
    if (!String(e).includes("no such table")) throw e;
    return {
      configured: taskConnected(env),
      schemaReady: false,
      pending: 0,
      failed: 0,
      queueRemaining: 0,
      retryable: 0,
    };
  }
}
export async function overlayTasks(env: TaskEnv, data: Data) {
  try {
    await env.DB.prepare("SELECT version FROM task_versions LIMIT 1").first();
    // The existing partial unique index permits one active operation per entity.
    // Confirmed history is retained for audit/idempotency, never loaded per view.
    const cached = (
        await env.DB.prepare("SELECT payload FROM task_cache").all<{
          payload: string;
        }>()
      ).results,
      ops = (
        await env.DB.prepare(
          "SELECT op_id,entity_id,kind,patch,status,conflict,error,result_page_id FROM task_operations WHERE status!='confirmed'",
        ).all<Op>()
      ).results;
    const sync = await taskStatus(env),
      cacheIds = new Set(cached.map((r) => JSON.parse(r.payload).pageId));
    // Once the first complete live read exists, absent publication-only tasks
    // must not keep appearing alongside the live total. A static snapshot remains
    // the bootstrap source until that first read successfully finishes.
    const tasks = new Map(
      data.tasks
        .filter((t) => !sync.readComplete || cacheIds.has(notionId(t.notion)))
        .map((t) => [notionId(t.notion), t]),
    );
    for (const row of cached) {
      const t = JSON.parse(row.payload),
        old = tasks.get(t.pageId);
      tasks.set(t.pageId, {
        ...old,
        ...t,
        id: old?.id || null,
        webChecked: !t.completed && !!old?.webChecked && !old?.webSyncedAt,
        webCheckedAt: old?.webCheckedAt || null,
        webSyncedAt: null,
      });
    }
    const latest = new Map<string, Op>();
    for (const op of ops) latest.set(op.result_page_id || op.entity_id, op);
    data.tasks = [...tasks.values()]
      .filter(
        (t) =>
          !t.archived ||
          (latest.get(notionId(t.notion))?.status !== "confirmed" &&
            latest.has(notionId(t.notion))),
      )
      .map((t) =>
        taskView(t, latest.get(notionId(t.notion)), data.courses, data.today),
      );
    for (const op of ops.filter(
      (o) =>
        o.kind === "create" && !o.result_page_id && o.status !== "confirmed",
    ))
      data.tasks.push(
        taskView(
          {
            id: null,
            pageId: op.entity_id,
            notion: "",
            title: "新任务",
            completed: false,
            ...JSON.parse(op.patch),
          },
          op,
          data.courses,
          data.today,
        ),
      );
    data.taskSync = sync;
    if (sync.readAt) {
      data.sync.notionReadAt = sync.readAt;
      data.sync.notionTotal = sync.notionTotal ?? 0;
      data.sync.notionComplete = sync.readComplete === true;
    }
    data.sync.differences = sync.differences ?? 0;
    data.sync.liveConfigured = taskConnected(env);
  } catch (e) {
    if (!String(e).includes("no such table")) throw e;
    data.taskSync = {
      configured: false,
      schemaReady: false,
      pending: 0,
      failed: 0,
    };
  }
}
export async function queueTask(
  env: TaskEnv,
  data: Data,
  input: Record<string, unknown>,
) {
  if (!uuid(input.opId)) throw new Error("操作 UUID 无效");
  const requestHash = await hash(input),
    old = await env.DB.prepare("SELECT * FROM task_operations WHERE op_id=?")
      .bind(input.opId)
      .first<Op>();
  if (old) {
    if (old.request_hash !== requestHash)
      throw new Error("同一操作 ID 的内容不能改变");
    return old;
  }
  const create = input.kind === "create",
    entity = create ? "draft:" + input.opId : notionId(input.pageId as string);
  const patch = patchValues(input.patch, data.courses, create) as Record<
      string,
      unknown
    >,
    target = data.tasks.find(
      (t) => t.pageId === entity || notionId(t.notion) === entity,
    );
  if (!create && patch.completed === false) {
    const legacy = await env.DB.prepare(
      "SELECT page_id FROM task_checks WHERE page_id=? AND synced_at IS NULL",
    )
      .bind(entity)
      .first();
    if (legacy)
      throw new Error("仍有旧版完成勾选待同步，请先处理旧队列后重新打开任务");
  }
  let base = target;
  if (!create && target?.version && input.baseVersion !== target.version) {
    const version = await env.DB.prepare(
      "SELECT payload FROM task_versions WHERE page_id=? AND version=?",
    )
      .bind(entity, input.baseVersion)
      .first<{ payload: string }>();
    base = version ? JSON.parse(version.payload) : undefined;
  }
  if (
    !create &&
    (!target || !base?.version || input.baseVersion !== base.version)
  )
    throw new Error("任务版本缺失或无法验证，请读取最新 Notion 后重新编辑");
  const active = await env.DB.prepare(
    "SELECT * FROM task_operations WHERE entity_id=? AND status!='confirmed'",
  )
    .bind(entity)
    .first<Op>();
  if (active) {
    if (active.op_id !== input.opId)
      throw new TaskQueueConflict("该任务还有待同步操作，请先重试或处理冲突");
    if (active.request_hash !== requestHash)
      throw new Error("同一操作 ID 的内容不能改变");
    return active;
  }
  const time = now();
  try {
    await env.DB.prepare(
      "INSERT INTO task_operations(op_id,entity_id,kind,base_version,base,patch,request_hash,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(op_id) DO NOTHING",
    )
      .bind(
        input.opId,
        entity,
        create ? "create" : "update",
        base?.version || null,
        JSON.stringify(base || {}),
        JSON.stringify(patch),
        requestHash,
        "pending",
        time,
        time,
      )
      .run();
  } catch (error) {
    if (!activeOperationConstraint(error)) throw error;
    // SQLite may report the active-entity index before the op_id replay target.
    const replay = await env.DB.prepare(
      "SELECT * FROM task_operations WHERE op_id=?",
    )
      .bind(input.opId)
      .first<Op>();
    if (replay) {
      if (replay.request_hash !== requestHash)
        throw new Error("同一操作 ID 的内容不能改变");
      return replay;
    }
    throw new TaskQueueConflict("该任务还有待同步操作，请先重试或处理冲突");
  }
  const saved = await env.DB.prepare(
    "SELECT * FROM task_operations WHERE op_id=?",
  )
    .bind(input.opId)
    .first<Op>();
  if (saved?.request_hash !== requestHash)
    throw new Error("同一操作 ID 的内容不能改变");
  return saved;
}
export async function retryTask(env: TaskEnv, input: Record<string, unknown>) {
  if (!uuid(input.opId)) throw new Error("操作 UUID 无效");
  const op = await env.DB.prepare("SELECT * FROM task_operations WHERE op_id=?")
    .bind(input.opId)
    .first<Op>();
  if (!op) throw new Error("操作不存在");
  if (op.status === "conflict") {
    const { base, patch, version } = resolveConflict(
      op,
      input.conflictVersion,
      input.choices,
    );
    const updated = await env.DB.prepare(
      "UPDATE task_operations SET entity_id=?,kind='update',base=?,base_version=?,patch=?,status='pending',conflict=NULL,error=NULL,next_attempt_at=NULL,updated_at=? WHERE op_id=? AND status='conflict' AND conflict=?",
    )
      .bind(
        op.result_page_id || op.entity_id,
        JSON.stringify(base),
        version,
        JSON.stringify(patch),
        now(),
        op.op_id,
        op.conflict,
      )
      .run();
    if (!updated.meta.changes) throw new Error("冲突已改变，请重新读取");
  } else
    await env.DB.prepare(
      "UPDATE task_operations SET status=CASE WHEN status='uncertain' THEN 'uncertain' ELSE 'pending' END,error=NULL WHERE op_id=? AND status IN ('failed','pending','uncertain')",
    )
      .bind(op.op_id)
      .run();
}
class NotionError extends Error {
  constructor(
    public status: number,
    public retryAfter: number,
    public path: string,
  ) {
    super(
      status === 429 || status === 529
        ? "Notion限流或暂时过载，稍后重试"
        : `Notion请求失败（${status}）`,
    );
  }
}
const connectionBackoff = (e: unknown) =>
  e instanceof NotionError &&
  (e.status === 429 || e.status === 529 || e.retryAfter > 0);
function retryDelay(e: unknown, attempts = 0) {
  const exponential = Math.min(3600000, 1000 * 2 ** Math.min(attempts, 10)),
    required = e instanceof NotionError ? e.retryAfter * 1000 : 0;
  return (
    Math.max(required, exponential) +
    Math.floor(Math.random() * Math.min(1000, exponential / 4))
  );
}
type RichText = { plain_text?: string; text?: { content: string } };
type NotionBlock = {
  id: string;
  type: string;
  has_children?: boolean;
  paragraph?: { rich_text: RichText[] };
  [key: string]: unknown;
};
type NotionPage = {
  id: string;
  url: string;
  parent: { data_source_id: string };
  properties: Record<
    string,
    {
      type?: string;
      title?: RichText[];
      relation?: { id: string }[];
      has_more?: boolean;
      date?: { start: string } | null;
      checkbox?: boolean;
      select?: { name: string } | null;
    }
  >;
  last_edited_time: string;
  archived?: boolean;
  in_trash?: boolean;
};
type NotionResponse = NotionPage & {
  results: (NotionPage & NotionBlock)[];
  has_more: boolean;
  next_cursor?: string;
  request_status?: { type: string };
};
class NotionClient {
  last = 0;
  constructor(
    private env: TaskEnv,
    public metrics = emptyMetrics(),
    private readOnly = false,
    private responseByteLimit = 0,
  ) {}
  async call(path: string, method = "GET", body?: unknown) {
    const wait = 350 - (Date.now() - this.last);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = Date.now();
    if (
      this.readOnly &&
      method !== "GET" &&
      !(method === "POST" && path.endsWith("/query"))
    )
      throw new Error("只读拉取不能写入 Notion");
    this.metrics.httpRequests++;
    const response = await fetch("https://api.notion.com/v1/" + path, {
      method,
      headers: {
        Authorization: "Bearer " + this.env.NOTION_TOKEN,
        "Notion-Version": "2025-09-03",
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const retry = Number(response.headers.get("Retry-After") || 0);
      throw new NotionError(
        response.status,
        Number.isFinite(retry) && retry > 0 ? retry : 0,
        path,
      );
    }
    if (!this.responseByteLimit)
      return response.json() as Promise<NotionResponse>;
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Notion正文响应为空");
    const decoder = new TextDecoder();
    let bytes = 0,
      text = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > this.responseByteLimit) {
          await reader.cancel();
          throw new Error("Notion正文响应过大，未写入缓存");
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    return JSON.parse(text) as NotionResponse;
  }
}
async function lease(env: TaskEnv, owner: string, release = false) {
  if (release) {
    await env.DB.prepare(
      "DELETE FROM study_writer_lease WHERE id='study' AND owner=?",
    )
      .bind(owner)
      .run();
    return;
  }
  const held = await env.DB.prepare(
    "SELECT owner,expires_at FROM study_writer_lease WHERE id='study'",
  ).first<{ owner: string; expires_at: number }>();
  if (held?.owner !== owner || held.expires_at <= Date.now())
    throw new Error("共享写入租约失效");
}
async function setOp(
  env: TaskEnv,
  op: Op,
  status: string,
  error: string | null = null,
  conflict: unknown = null,
  resultId: string | null = null,
  delay = 0,
) {
  await env.DB.prepare(
    "UPDATE task_operations SET status=?,error=?,conflict=?,entity_id=COALESCE(?,entity_id),result_page_id=COALESCE(?,result_page_id),updated_at=?,next_attempt_at=?,attempts=attempts+1 WHERE op_id=?",
  )
    .bind(
      status,
      error,
      conflict ? JSON.stringify(conflict) : null,
      resultId,
      resultId,
      now(),
      delay ? new Date(Date.now() + delay).toISOString() : null,
      op.op_id,
    )
    .run();
}
async function remember(
  env: TaskEnv,
  client: NotionClient,
  id: string,
  data: Data,
  owner: string,
) {
  const t = fromPage(await client.call("pages/" + id), data.courses);
  await cache(env, t, owner, client.metrics);
  return t;
}
async function findCreated(client: NotionClient, op: Op, data: Data) {
  let cursor;
  const matches = [];
  do {
    const d = await client.call(
      "data_sources/" + TASK_SOURCE + "/query",
      "POST",
      {
        filter: {
          property: "作业名称",
          title: { equals: JSON.parse(op.patch).title },
        },
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      },
    );
    if (
      d.request_status?.type === "incomplete" ||
      (d.has_more && !d.next_cursor)
    )
      throw new Error("创建回读查询不完整，未确认或重复创建");
    for (const page of d.results) {
      let blockCursor;
      do {
        const blocks = await client.call(
          "blocks/" +
            page.id +
            "/children" +
            (blockCursor ? "?start_cursor=" + blockCursor : ""),
        );
        if (blocks.has_more && !blocks.next_cursor)
          throw new Error("创建标记分页不完整，未确认或重复创建");
        if (
          blocks.results.some(
            (b: NotionBlock) =>
              (b.paragraph?.rich_text || [])
                .map((r: RichText) => r.plain_text ?? r.text?.content)
                .join("") ===
              "工作台操作：" + op.op_id,
          )
        )
          matches.push(fromPage(page, data.courses));
        blockCursor = blocks.has_more ? blocks.next_cursor : null;
      } while (blockCursor);
    }
    cursor = d.has_more ? d.next_cursor : null;
  } while (cursor);
  if (matches.length > 1) throw new Error("操作标记出现多个页面，请人工核对");
  return matches[0];
}
async function refreshLegacyConflict(
  env: TaskEnv,
  client: NotionClient,
  op: Op,
  data: Data,
  owner: string,
) {
  const remote = await remember(
    env,
    client,
    op.result_page_id || op.entity_id,
    data,
    owner,
  );
  if (remote.archived) {
    await setOp(env, op, "failed", "Notion页面已归档，旧冲突未写入");
    return;
  }
  const base = JSON.parse(op.base),
    patch = JSON.parse(op.patch),
    conflict = mergeFields(base, remote, patch).conflict as Record<
      string,
      { base: unknown; remote: unknown; local: unknown }
    >;
  // Even if the values now agree, an unversioned legacy choice is not an
  // acknowledgment. Refresh its displayed values and require explicit choice.
  for (const k of Object.keys(conflictDetails(op).fields || {})) {
    if (fields.includes(k) && Object.hasOwn(patch, k) && !conflict[k])
      conflict[k] = {
        base: base[k] ?? null,
        remote: remote[k as keyof typeof remote] ?? null,
        local: patch[k],
      };
  }
  if (!Object.keys(conflict).length) {
    await setOp(env, op, "failed", "旧冲突字段无法验证，请人工核对");
    return;
  }
  await setOp(
    env,
    op,
    "conflict",
    "旧版冲突已重新读取，请按当前内容逐字段确认",
    { version: remote.version, fields: conflict },
    remote.pageId,
  );
}
async function applyOperation(
  env: TaskEnv,
  client: NotionClient,
  op: Op,
  data: Data,
  owner: string,
) {
  const patch = JSON.parse(op.patch);
  let remote;
  if (op.kind === "create") {
    if (op.status === "uncertain" || op.result_page_id) {
      remote = op.result_page_id
        ? await remember(env, client, op.result_page_id, data, owner)
        : await findCreated(client, op, data);
      if (!remote) {
        await setOp(
          env,
          op,
          "uncertain",
          "创建回包未确认；将继续回读，避免重复创建",
        );
        return;
      }
      if (!op.result_page_id) await cache(env, remote, owner, client.metrics);
    } else {
      await lease(env, owner);
      await setOp(env, op, "uncertain", "正在创建，等待回读");
      const p = await client.call("pages", "POST", {
        parent: { type: "data_source_id", data_source_id: TASK_SOURCE },
        properties: properties({
          completed: false,
          type: "事务",
          optional: false,
          ...patch,
        }),
        children: [
          {
            object: "block",
            type: "paragraph",
            paragraph: {
              rich_text: [
                { type: "text", text: { content: "工作台操作：" + op.op_id } },
              ],
            },
          },
        ],
      });
      await lease(env, owner);
      await setOp(env, op, "uncertain", null, null, notionId(p.id));
      remote = await remember(env, client, p.id, data, owner);
    }
  } else {
    remote = await remember(env, client, op.entity_id, data, owner);
    if (remote.archived) {
      await setOp(env, op, "failed", "Notion页面已归档，未写入");
      return;
    }
    const merged = mergeFields(JSON.parse(op.base), remote, patch);
    if (Object.keys(merged.conflict).length) {
      await setOp(env, op, "conflict", "同一字段在两端改变，请选择保留内容", {
        version: remote.version,
        fields: merged.conflict,
      });
      return;
    }
    if (Object.keys(merged.write).length) {
      // Notion offers no atomic If-Match: narrow the race with a second read, then verify every changed field.
      const check = fromPage(
        await client.call("pages/" + op.entity_id),
        data.courses,
      );
      await stamp(check);
      if (check.version !== remote.version) {
        await cache(env, check, owner, client.metrics);
        await setOp(
          env,
          op,
          "pending",
          "Notion正在修改，下一轮重新比较",
          null,
          null,
          1000,
        );
        return;
      }
      await lease(env, owner);
      await setOp(env, op, "uncertain", "写入处理中，等待回读");
      await client.call("pages/" + op.entity_id, "PATCH", {
        properties: properties(merged.write),
      });
      remote = await remember(env, client, op.entity_id, data, owner);
    }
  }
  await lease(env, owner);
  if (remote.archived) {
    await setOp(env, op, "failed", "Notion页面已归档，未确认创建或修改");
    return;
  }
  if (
    Object.entries(patch).some(
      ([k, v]) => !equal(remote[k as keyof typeof remote], v),
    )
  ) {
    const base = JSON.parse(op.base),
      conflict = Object.fromEntries(
        Object.entries(patch)
          .filter(([k, v]) => !equal(remote[k as keyof typeof remote], v))
          .map(([k, v]) => [
            k,
            {
              base: base[k] ?? null,
              remote: remote[k as keyof typeof remote] ?? null,
              local: v,
            },
          ]),
      );
    await setOp(
      env,
      op,
      "conflict",
      "回读内容与修改不一致，请核对",
      { version: remote.version, fields: conflict },
      remote.pageId,
    );
    return;
  }
  await cache(env, remote, owner, client.metrics);
  await setOp(env, op, "confirmed", null, null, remote.pageId);
}
async function runTasks(
  env: TaskEnv,
  data: Data,
  full: boolean,
  background: boolean,
  writeQueue: boolean,
) {
  if (!taskConnected(env))
    throw new Error("持续Notion连接尚未授权配置；当前只保存待同步队列");
  const before = await syncState(env);
  if (before.retryAt && Date.parse(before.retryAt) > Date.now())
    return {
      ...(await taskStatus(env)),
      backoff: true,
      retryAt: before.retryAt,
    };
  if (
    background &&
    !writeQueue &&
    before.readAt &&
    Date.now() - Date.parse(before.readAt) < 30000
  )
    return { ...(await taskStatus(env)), fresh: true };
  const owner = "task-sync:" + crypto.randomUUID(),
    time = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_writer_lease(id,owner,expires_at) VALUES('study',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE study_writer_lease.expires_at<=?",
  )
    .bind(owner, time + 45 * 60000, time)
    .run();
  const held = await env.DB.prepare(
    "SELECT owner FROM study_writer_lease WHERE id='study'",
  ).first<{ owner: string }>();
  if (held?.owner !== owner) return { busy: true };
  try {
    const metrics = emptyMetrics(),
      client = new NotionClient(env, metrics, !writeQueue),
      state = await syncState(env),
      previousMetrics = state.metrics?.cumulative || emptyMetrics();
    const save = async () => {
      await lease(env, owner);
      const cumulative = Object.fromEntries(
        Object.entries(metrics).map(([k, v]) => [
          k,
          v + (previousMetrics[k as keyof Metrics] || 0),
        ]),
      ) as Metrics;
      state.metrics = { lastRun: metrics, cumulative };
      await env.DB.prepare(
        "INSERT INTO task_sync_state(id,payload) VALUES('sync',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      )
        .bind(JSON.stringify(state))
        .run();
    };
    try {
      // Validate existing schema only; never create or alter a property.
      if (
        full ||
        !state.schemaCheckedAt ||
        Date.now() - Date.parse(state.schemaCheckedAt) > 86400000
      ) {
        const schema = await client.call("data_sources/" + TASK_SOURCE);
        for (const [name, type] of Object.entries({
          作业名称: "title",
          已完成: "checkbox",
          截止日期: "date",
          开始日期: "date",
          课程: "relation",
          类型: "select",
          参加要求: "select",
        }))
          if (schema.properties[name]?.type !== type)
            throw new Error("Notion字段不兼容：" + name);
        state.schemaCheckedAt = now();
      }
      const after = incrementalAfter(
          state.watermarkVersion === 1 ? state.cursor : null,
        ),
        seen = new Set<string>();
      let cursor: string | null | undefined,
        watermark = state.watermarkVersion === 1 ? state.cursor || null : null;
      do {
        const page = await client.call(
          "data_sources/" + TASK_SOURCE + "/query",
          "POST",
          {
            page_size: 100,
            sorts: [{ timestamp: "last_edited_time", direction: "ascending" }],
            ...(!full && after
              ? {
                  filter: {
                    timestamp: "last_edited_time",
                    last_edited_time: { on_or_after: after },
                  },
                }
              : {}),
            ...(cursor ? { start_cursor: cursor } : {}),
          },
        );
        if (page.request_status?.type === "incomplete")
          throw new Error("Notion查询不完整，游标未推进");
        if (page.has_more && !page.next_cursor)
          throw new Error("Notion分页游标缺失，未推进读取水位");
        for (const row of page.results) {
          await lease(env, owner);
          const t: Task = fromPage(row, data.courses);
          seen.add(t.pageId || "");
          await cache(env, t, owner, metrics);
          if (
            t.editedAt &&
            (!watermark || Date.parse(t.editedAt) > Date.parse(watermark))
          )
            watermark = t.editedAt;
        }
        cursor = page.has_more ? page.next_cursor : null;
      } while (cursor);
      if (full) {
        const rows = (
          await env.DB.prepare("SELECT page_id FROM task_cache").all<{
            page_id: string;
          }>()
        ).results;
        for (const row of rows.filter((r) => !seen.has(r.page_id)))
          await remember(env, client, row.page_id, data, owner);
      }
      // Only a complete read advances its remote watermark. Queue failures cannot
      // retroactively turn a successful read into a failed read or finish the queue.
      if (watermark) state.cursor = watermark;
      else delete state.cursor;
      state.watermarkVersion = 1;
      state.readAt = now();
      state.readComplete = true;
      state.lastError = null;
      state.retryAt = null;
      if (full) state.lastReconciledAt = state.readAt;
      if (writeQueue) {
        const operations = (
          await env.DB.prepare(
            "SELECT * FROM task_operations WHERE " +
              queuedOperation +
              " AND (next_attempt_at IS NULL OR next_attempt_at<=?) ORDER BY created_at,op_id LIMIT 8",
          )
            .bind(now())
            .all<Op>()
        ).results;
        for (const op of operations) {
          const legacy = !!op.conflict && !conflictDetails(op).version;
          metrics.operationsAttempted++;
          if (op.attempts > 0) metrics.retries++;
          try {
            if (legacy)
              await refreshLegacyConflict(env, client, op, data, owner);
            else await applyOperation(env, client, op, data, owner);
          } catch (e) {
            await lease(env, owner);
            const current = await env.DB.prepare(
                "SELECT status FROM task_operations WHERE op_id=?",
              )
                .bind(op.op_id)
                .first<{ status: string }>(),
              permanent =
                e instanceof NotionError &&
                [400, 401, 403, 404, 422].includes(e.status),
              delay = permanent ? 0 : retryDelay(e, op.attempts);
            await setOp(
              env,
              op,
              current?.status === "uncertain" &&
                !(op.kind === "create" && permanent)
                ? "uncertain"
                : "failed",
              e instanceof Error ? e.message : "同步失败",
              legacy ? JSON.parse(op.conflict || "{}") : null,
              null,
              delay,
            );
            state.lastError = e instanceof Error ? e.message : "同步失败";
            if (connectionBackoff(e)) {
              state.retryAt = new Date(Date.now() + delay).toISOString();
              break;
            }
            if (e instanceof NotionError && [401, 403].includes(e.status))
              break;
          }
        }
        const remaining = await env.DB.prepare(
          "SELECT op_id FROM task_operations WHERE status!='confirmed' LIMIT 1",
        ).first();
        if (!remaining) state.lastQueueDrainedAt = now();
      }
      await save();
      return await taskStatus(env);
    } catch (e) {
      state.lastError = e instanceof Error ? e.message : "同步失败";
      state.retryAt = new Date(
        Date.now() + Math.max(retryDelay(e), 60000),
      ).toISOString();
      await save();
      throw e;
    }
  } finally {
    await lease(env, owner, true);
  }
}
// Automatic page refresh and first connection verification always use pull.
// Explicit save/synchronize and the already-authorized nightly job use sync.
export const pullTasks = (
  env: TaskEnv,
  data: Data,
  full = false,
  background = false,
) => runTasks(env, data, full, background, false);
export const syncTasks = (
  env: TaskEnv,
  data: Data,
  full = false,
  background = false,
) => runTasks(env, data, full, background, true);
export async function nightlyTasks(
  env: TaskEnv,
  data: Data,
  scheduledTime: number,
) {
  const today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(scheduledTime)),
    windowStart = Date.parse(today + "T22:30:00+08:00");
  let status = await taskStatus(env),
    full =
      !status.lastReconciledAt ||
      Date.parse(status.lastReconciledAt) < windowStart;
  // Bounded batches finish normal backlogs in this invocation. Existing
  // 22:50/23:10 follow-ups resume due retries even after the full read completed.
  // Longer connection backoffs remain queued for the next existing run/manual
  // sync; no new cron or independent automation is added.
  for (let batch = 0; batch < 4; batch++) {
    if (!full && !status.retryable) break;
    const result = await syncTasks(env, data, full);
    if ("busy" in result || "backoff" in result) break;
    status = await taskStatus(env);
    full = false;
  }
  return status;
}
// Called only after the handler resolves one known task for a trusted admin.
// It never refreshes task state, drains operations, or selects a caller's owner.
export async function ensureAdminTaskContent(
  env: TaskEnv & { ACCOUNT_PREVIEW?: string },
  task: Task,
): Promise<"cached" | "unavailable" | "busy" | "stored"> {
  const key = taskKey(task);
  if (!/^[a-f0-9]{32}$/.test(key)) return "unavailable";
  const taskEditedAt = Date.parse(task.editedAt || "");
  const cached = async () => {
    const row = await env.DB.prepare(
      "SELECT edited_at FROM account_task_content WHERE owner_id='legacy:admin' AND task_key=?",
    )
      .bind(key)
      .first<{ edited_at: string | null }>();
    return row &&
      (!Number.isFinite(taskEditedAt) ||
        Date.parse(row.edited_at || "") >= taskEditedAt)
      ? row
      : null;
  };
  if (await cached()) return "cached";
  if (env.ACCOUNT_PREVIEW === "isolated-local" || !taskConnected(env))
    return "unavailable";
  const state = await syncState(env);
  if (state.retryAt && Date.parse(state.retryAt) > Date.now())
    return "unavailable";
  const owner = "task-content:" + crypto.randomUUID(),
    time = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_writer_lease(id,owner,expires_at) VALUES('study',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE study_writer_lease.expires_at<=?",
  )
    .bind(owner, time + 45 * 60000, time)
    .run();
  const held = await env.DB.prepare(
    "SELECT owner FROM study_writer_lease WHERE id='study'",
  ).first<{ owner: string }>();
  if (held?.owner !== owner) return "busy";
  let failed = false;
  try {
    await lease(env, owner);
    if (await cached()) return "cached";
    const client = new NotionClient(env, emptyMetrics(), true, 2 * 1024 * 1024);
    const canonical = (value: unknown) =>
      typeof value === "string" &&
      /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(
        value,
      )
        ? value.replaceAll("-", "").toLowerCase()
        : "";
    const page = async () => {
      await lease(env, owner);
      const raw = await client.call("pages/" + key);
      await lease(env, owner);
      const mapped = fromPage(raw, []);
      if (
        canonical(raw.id) !== key ||
        mapped.archived ||
        !Number.isFinite(Date.parse(raw.last_edited_time))
      )
        throw new Error("任务正文来源或编辑版本无法确认");
      return raw.last_edited_time;
    };
    const editedAt = await page();
    if (Number.isFinite(taskEditedAt) && Date.parse(editedAt) < taskEditedAt)
      throw new Error("正文编辑版本早于已读取的任务，保留原缓存");
    const supported = new Set([
      "paragraph",
      "heading_1",
      "heading_2",
      "heading_3",
      "bulleted_list_item",
      "numbered_list_item",
      "to_do",
      "quote",
      "callout",
      "code",
      "divider",
    ]);
    const seen = new Set<string>([key]),
      encoder = new TextEncoder();
    let count = 0,
      characters = 0,
      bytes = 256,
      complete = true,
      truncated = false,
      unknownBlockCount = 0,
      limited = false;
    const partial = () => {
      complete = false;
      truncated = true;
    };
    const children = async (
      id: string,
      depth: number,
    ): Promise<NotionBlock[]> => {
      const result: NotionBlock[] = [],
        cursors = new Set<string>();
      let cursor: string | null = null;
      do {
        await lease(env, owner);
        const query = new URLSearchParams({ page_size: "100" });
        if (cursor) query.set("start_cursor", cursor);
        const response = await client.call(
          "blocks/" + id + "/children?" + query,
        );
        await lease(env, owner);
        if (
          !Array.isArray(response.results) ||
          response.results.length > 100 ||
          response.request_status?.type === "incomplete"
        )
          throw new Error("Notion正文分页不完整，未写入缓存");
        if (
          response.request_status !== undefined &&
          response.request_status.type !== "complete"
        )
          partial();
        if (
          response.has_more === true &&
          (typeof response.next_cursor !== "string" ||
            !response.next_cursor ||
            response.next_cursor.length > 2000 ||
            /[\x00-\x1f]/.test(response.next_cursor) ||
            cursors.has(response.next_cursor) ||
            !response.results.length)
        )
          throw new Error("Notion正文分页游标无效，未写入缓存");
        if (
          response.has_more === false &&
          response.next_cursor != null &&
          response.next_cursor !== ""
        )
          throw new Error("Notion正文分页状态矛盾，未写入缓存");
        for (const raw of response.results) {
          if (limited || count >= 500) {
            partial();
            limited = true;
            break;
          }
          if (
            !raw ||
            typeof raw !== "object" ||
            !canonical(raw.id) ||
            seen.has(canonical(raw.id)) ||
            typeof raw.type !== "string" ||
            !/^[a-z0-9_]{1,60}$/.test(raw.type)
          )
            throw new Error("Notion正文块无效或重复，未写入缓存");
          const parent = raw.parent,
            expectedParent = depth === 0 ? "page_id" : "block_id";
          if (parent === undefined) partial();
          else if (
            !parent ||
            typeof parent !== "object" ||
            Array.isArray(parent) ||
            canonical((parent as Record<string, unknown>)[expectedParent]) !==
              id ||
            ((parent as Record<string, unknown>).type !== undefined &&
              (parent as Record<string, unknown>).type !== expectedParent)
          )
            throw new Error("Notion正文块不属于当前任务或父块，未写入缓存");
          seen.add(canonical(raw.id));
          count++;
          const node: NotionBlock = {
            id: canonical(raw.id),
            type: raw.type,
            has_children: raw.has_children === true,
            children: [],
          };
          if (typeof raw.has_children !== "boolean") partial();
          if (!supported.has(raw.type)) {
            unknownBlockCount++;
            partial();
            if (raw.has_children) node.truncated = true;
          } else {
            const properties = raw[raw.type];
            if (
              !properties ||
              typeof properties !== "object" ||
              Array.isArray(properties)
            )
              throw new Error("Notion正文块属性无效");
            const source = properties as Record<string, unknown>,
              pieces = source.rich_text ?? (raw.type === "divider" ? [] : null);
            if (!Array.isArray(pieces))
              throw new Error("Notion正文文字格式无效");
            if (
              raw.has_more === true ||
              raw.hasMore === true ||
              raw.truncated === true ||
              source.has_more === true
            ) {
              partial();
              node.truncated = true;
            }
            const rich: Record<string, unknown>[] = [];
            if (pieces.length > 200) {
              partial();
              node.truncated = true;
            }
            for (const piece of pieces.slice(0, 200)) {
              if (!piece || typeof piece !== "object" || Array.isArray(piece))
                throw new Error("Notion正文文字格式无效");
              if (
                typeof piece.plain_text !== "string" &&
                typeof piece.text?.content !== "string"
              )
                throw new Error("Notion正文文字内容无法确认");
              const text =
                (typeof piece.plain_text === "string"
                  ? piece.plain_text
                  : "") ||
                (typeof piece.text?.content === "string"
                  ? piece.text.content
                  : "");
              const remaining = 256000 - characters,
                value = text.slice(0, Math.min(20000, remaining));
              characters += value.length;
              if (value.length < text.length) {
                partial();
                node.truncated = true;
                if (text.length > remaining) limited = true;
              }
              const href = piece.href ?? piece.text?.link?.url,
                annotations =
                  piece.annotations && typeof piece.annotations === "object"
                    ? piece.annotations
                    : {};
              rich.push({
                plain_text: value,
                annotations: Object.fromEntries(
                  ["bold", "italic", "code", "underline", "strikethrough"]
                    .filter((name) => annotations[name] === true)
                    .map((name) => [name, true]),
                ),
                ...(typeof href === "string" && href.length <= 2400
                  ? { href }
                  : {}),
              });
              if (
                href !== undefined &&
                href !== null &&
                (typeof href !== "string" || href.length > 2400)
              ) {
                partial();
                node.truncated = true;
              }
              if (limited) break;
            }
            node[raw.type] = {
              rich_text: rich,
              ...(raw.type === "to_do"
                ? { checked: source.checked === true }
                : {}),
              ...(raw.type === "code"
                ? {
                    language:
                      typeof source.language === "string"
                        ? source.language.slice(0, 60)
                        : "",
                  }
                : {}),
            };
          }
          const size = encoder.encode(JSON.stringify(node)).byteLength + 1;
          if (bytes + size > 2 * 1024 * 1024) {
            partial();
            limited = true;
            break;
          }
          bytes += size;
          result.push(node);
          if (raw.has_children === true && supported.has(raw.type)) {
            if (depth >= 8 || limited || count >= 500) {
              partial();
              node.truncated = true;
            } else node.children = await children(node.id, depth + 1);
          }
        }
        if (typeof response.has_more !== "boolean") {
          partial();
          break;
        }
        if (limited || (count >= 500 && response.has_more)) {
          if (response.has_more) partial();
          break;
        }
        cursor = response.has_more ? response.next_cursor! : null;
        if (cursor) cursors.add(cursor);
      } while (cursor);
      return result;
    };
    const blocks = await children(key, 0);
    if ((await page()) !== editedAt)
      throw new Error("任务正文读取期间发生修改，未写入缓存");
    const payload = JSON.stringify({
      format: "notion-blocks-v1",
      complete,
      completenessConfirmed: complete,
      hasMore: truncated,
      truncated,
      unknownBlockCount,
      blocks,
    });
    if (encoder.encode(payload).byteLength > 2 * 1024 * 1024)
      throw new Error("任务正文过大，未写入缓存");
    await lease(env, owner);
    const writeTime = Date.now();
    const saved = await env.DB.prepare(
      "INSERT INTO account_task_content(owner_id,task_key,read_at,edited_at,payload) SELECT 'legacy:admin',?,?,?,? WHERE EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>?) ON CONFLICT(owner_id,task_key) DO UPDATE SET read_at=excluded.read_at,edited_at=excluded.edited_at,payload=excluded.payload WHERE (julianday(account_task_content.edited_at) IS NULL OR julianday(excluded.edited_at)>=julianday(account_task_content.edited_at)) AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>?)",
    )
      .bind(key, now(), editedAt, payload, owner, writeTime, owner, writeTime)
      .run();
    if (saved.success !== true || saved.meta.changes !== 1)
      throw new Error("正文缓存未写入，请重新读取");
    return "stored";
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await lease(env, owner, true);
    } catch (error) {
      if (!failed) throw error;
    }
  }
}
export async function taskBody(env: TaskEnv, id: string) {
  if (!taskConnected(env) || !notionId(id))
    throw new Error("Notion正文连接未配置");
  const state = await syncState(env);
  if (state.retryAt && Date.parse(state.retryAt) > Date.now())
    throw new Error("Notion连接正在退避，稍后重试读取正文");
  const owner = "task-body:" + crypto.randomUUID(),
    time = Date.now();
  await env.DB.prepare(
    "INSERT INTO study_writer_lease(id,owner,expires_at) VALUES('study',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE study_writer_lease.expires_at<=?",
  )
    .bind(owner, time + 45 * 60000, time)
    .run();
  const held = await env.DB.prepare(
    "SELECT owner FROM study_writer_lease WHERE id='study'",
  ).first<{ owner: string }>();
  if (held?.owner !== owner) throw new Error("正在同步，稍后重试读取正文");
  const client = new NotionClient(env, emptyMetrics(), true);
  try {
    await client.call("pages/" + id).then((p) => fromPage(p, []));
    const blocks = await client.call(
      "blocks/" + id + "/children?page_size=100",
    );
    return {
      blocks: blocks.results.map((b: NotionBlock) => ({
        type: b.type,
        text: ((b[b.type] as { rich_text?: RichText[] })?.rich_text || [])
          .map((r: RichText) => r.plain_text ?? r.text?.content ?? "")
          .join(""),
        hasChildren: !!b.has_children,
      })),
      hasMore: blocks.has_more,
      readOnly: true,
    };
  } catch (e) {
    if (connectionBackoff(e)) {
      state.retryAt = new Date(Date.now() + retryDelay(e)).toISOString();
      state.lastError = e instanceof Error ? e.message : "正文读取失败";
    }
    throw e;
  } finally {
    try {
      await lease(env, owner);
      const previous = state.metrics?.cumulative || emptyMetrics(),
        cumulative = Object.fromEntries(
          Object.entries(client.metrics).map(([k, v]) => [
            k,
            v + (previous[k as keyof Metrics] || 0),
          ]),
        ) as Metrics;
      state.metrics = { lastRun: client.metrics, cumulative };
      await env.DB.prepare(
        "INSERT INTO task_sync_state(id,payload) VALUES('sync',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      )
        .bind(JSON.stringify(state))
        .run();
    } finally {
      await lease(env, owner, true);
    }
  }
}
