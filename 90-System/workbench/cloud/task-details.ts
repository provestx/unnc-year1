import type { Task } from "../lib/workbench-types";
import type {
  TaskContentBlock,
  TaskRichText,
  TaskDetailResponse,
} from "../lib/task-detail-types";

// This reader never calls Notion, global task caches, model services or writers.
// A task must first occur in the already owner-scoped snapshot.
export class TaskDetailInputError extends Error {}
export class TaskDetailUnavailable extends Error {}
type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : null;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const timestamp = (value: unknown) =>
  typeof value === "string" &&
  value.length <= 80 &&
  Number.isFinite(Date.parse(value))
    ? value
    : null;
export function safeTaskLink(value: unknown) {
  const link = text(value).trim();
  if (!link || link.length > 2400 || /[\x00-\x1f]/.test(link)) return null;
  try {
    const url = new URL(link);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
const pageId = (value: unknown) => {
  const valueText = text(value);
  return /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(
    valueText,
  )
    ? valueText.replaceAll("-", "").toLowerCase()
    : "";
};
const urlPageId = (value: unknown) => {
  const link = safeTaskLink(value);
  if (!link) return "";
  const last = new URL(link).pathname.split("/").filter(Boolean).at(-1) || "";
  return (
    pageId(last) ||
    last.match(/(?:^|[^a-f0-9])([a-f0-9]{32})$/i)?.[1].toLowerCase() ||
    ""
  );
};
export function taskKey(task: Task) {
  return (
    pageId(task.pageId) ||
    pageId(task.notionPageId) ||
    urlPageId(task.notion) ||
    (/^[A-Za-z0-9_-]{1,120}$/.test(task.id || "") ? task.id! : "")
  );
}
export function findOwnTask(tasks: Task[], id: string) {
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id))
    throw new TaskDetailInputError("任务地址无效");
  const normalized = pageId(id) || id;
  const matches = tasks.filter(
    (task) =>
      taskKey(task) === normalized ||
      pageId(task.pageId) === normalized ||
      pageId(task.notionPageId) === normalized ||
      task.id === id,
  );
  // Ambiguous or malformed identifiers never select the first arbitrary record.
  return matches.length === 1 ? matches[0] : null;
}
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
function normalizeBlocks(input: unknown, warnings: Set<string>) {
  if (!Array.isArray(input))
    throw new TaskDetailUnavailable("任务正文格式异常");
  let count = 0,
    characters = 0;
  const visit = (blocks: unknown[], depth: number): TaskContentBlock[] => {
    if (depth > 8) {
      warnings.add("部分嵌套内容过深，暂未展示。");
      return [];
    }
    const result: TaskContentBlock[] = [];
    for (const raw of blocks) {
      if (++count > 500 || characters > 256000) {
        warnings.add("正文较长，部分内容暂未展示。");
        break;
      }
      const block = object(raw);
      if (!block) throw new TaskDetailUnavailable("任务正文格式异常");
      const kind = text(block.type),
        type = supported.has(kind) ? kind : "unsupported",
        properties = object(block[kind]) || {};
      if (type === "unsupported") {
        warnings.add("部分内容块暂不支持站内展示，请查看来源页面。");
        result.push({
          type,
          richText: [
            {
              text:
                "暂不支持的内容块：" +
                (/^[a-z0-9_]{1,60}$/.test(kind) ? kind : "未知类型"),
            },
          ],
          children: [],
        });
        continue;
      }
      if (!object(block[kind]) && !Array.isArray(block.richText))
        throw new TaskDetailUnavailable("任务正文格式异常");
      if (
        block.has_more === true ||
        block.hasMore === true ||
        block.truncated === true ||
        properties.has_more === true
      )
        warnings.add("部分子内容尚未完整同步，请查看来源页面。");
      const richText: TaskRichText[] = [];
      const pieces = properties.rich_text ?? block.richText ?? [];
      if (!Array.isArray(pieces))
        throw new TaskDetailUnavailable("任务正文格式异常");
      for (const rawPiece of pieces.slice(0, 200)) {
        const piece = object(rawPiece);
        if (!piece) throw new TaskDetailUnavailable("任务正文格式异常");
        const content =
          text(piece.plain_text) ||
          text(object(piece.text)?.content) ||
          text(piece.text);
        if (content.length > 20000) {
          warnings.add("部分段落过长，已限制展示长度。");
        }
        const remaining = 256000 - characters;
        if (remaining <= 0) {
          warnings.add("正文较长，部分内容暂未展示。");
          break;
        }
        const value = content.slice(0, Math.min(20000, remaining));
        if (value.length < content.length)
          warnings.add("部分段落过长，已限制展示长度。");
        characters += value.length;
        const annotation = object(piece.annotations) || {},
          url = piece.href ?? object(object(piece.text)?.link)?.url,
          href = safeTaskLink(url);
        if (url && !href) warnings.add("部分链接无法安全打开，已保留文字。");
        richText.push({
          text: value,
          ...(href ? { href } : {}),
          ...(annotation.bold === true ? { bold: true } : {}),
          ...(annotation.italic === true ? { italic: true } : {}),
          ...(annotation.code === true ? { code: true } : {}),
          ...(annotation.underline === true ? { underline: true } : {}),
          ...(annotation.strikethrough === true ? { strike: true } : {}),
        });
      }
      if (pieces.length > 200) warnings.add("部分段落过长，已限制展示长度。");
      const children = block.children ?? properties.children;
      if (block.has_children === true && !Array.isArray(children))
        warnings.add("部分子内容尚未同步，请查看来源页面。");
      if (children !== undefined && !Array.isArray(children))
        throw new TaskDetailUnavailable("任务正文格式异常");
      result.push({
        type,
        richText,
        children: Array.isArray(children) ? visit(children, depth + 1) : [],
        ...(type === "to_do" ? { checked: properties.checked === true } : {}),
        ...(type === "code"
          ? { language: text(properties.language).slice(0, 60) }
          : {}),
      });
    }
    return result;
  };
  return visit(input, 0);
}
function bodyFromCache(
  payload: string,
  readAt: unknown,
): TaskDetailResponse["body"] {
  if (new TextEncoder().encode(payload).byteLength > 2 * 1024 * 1024)
    throw new TaskDetailUnavailable("任务正文过大，暂无法读取");
  const value = object(JSON.parse(payload));
  if (!value) throw new TaskDetailUnavailable("任务正文格式异常");
  const warnings = new Set<string>();
  if (
    value.complete !== true ||
    value.hasMore === true ||
    value.has_more === true ||
    value.truncated === true
  )
    warnings.add("正文尚未完整同步，请查看来源页面补充。");
  if (
    value.completenessConfirmed !== undefined &&
    value.completenessConfirmed !== true
  )
    warnings.add("来源未提供完整性确认，正文可能有缺漏，请查看来源页面。");
  if (
    ["hasMore", "has_more", "truncated"].some(
      (key) => value[key] !== undefined && typeof value[key] !== "boolean",
    ) ||
    ["unknownBlockCount", "unknown_block_count"].some(
      (key) =>
        value[key] !== undefined &&
        (!Number.isInteger(value[key]) || Number(value[key]) < 0),
    )
  )
    warnings.add("正文完整性标记无法确认，请查看来源页面。");
  if (
    (typeof value.unknownBlockCount === "number" &&
      value.unknownBlockCount > 0) ||
    (typeof value.unknown_block_count === "number" &&
      value.unknown_block_count > 0)
  )
    warnings.add("部分内容块暂不支持站内展示，请查看来源页面。");
  if (
    (Array.isArray(value.unknownBlockIds) && value.unknownBlockIds.length) ||
    (Array.isArray(value.unknown_block_ids) && value.unknown_block_ids.length)
  )
    warnings.add("部分内容块暂不支持站内展示，请查看来源页面。");
  if (!timestamp(readAt)) warnings.add("正文读取时间无法确认。");
  let blocks: TaskContentBlock[] = [],
    markdown: string | undefined;
  if (value.format === "notion-blocks-v1")
    blocks = normalizeBlocks(value.blocks, warnings);
  else if (value.format === "markdown-v1") {
    if (typeof value.markdown !== "string" || value.markdown.length > 256000)
      throw new TaskDetailUnavailable("任务正文格式异常");
    markdown = value.markdown;
    // Enhanced Notion/XML blocks are not silently presented as full Markdown.
    if (/<\/?[A-Za-z][^>]*>/.test(markdown))
      warnings.add("来源含特殊内容块，站内格式可能不完整，请查看原页面。");
    if (/!\[[^\]]*\]\s*[([]/.test(markdown))
      warnings.add("图片暂不支持站内展示，请查看来源页面。");
  } else throw new TaskDetailUnavailable("任务正文格式异常");
  return {
    state: warnings.size ? "partial" : "complete",
    blocks,
    ...(markdown !== undefined ? { markdown } : {}),
    warnings: [...warnings],
  };
}
async function taskMaterials(
  db: D1Database,
  ownerId: string,
  key: string,
): Promise<Pick<TaskDetailResponse["source"], "materials" | "state">> {
  if (ownerId === "legacy:admin") return { materials: [], state: "ready" };
  try {
    const result = await db
      .prepare(
        `SELECT DISTINCT l.material_version_id,l.evidence_json,
      json_extract(v.payload,'$.version.courseId') course_id,
      json_extract(i.payload,'$.filename') filename,r.revoked_at,r.original_id
      FROM material_task_links l
      JOIN material_upload_receipts r ON r.owner_id=l.owner_id AND r.version_id=l.material_version_id AND r.committed_at IS NOT NULL
      JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id AND i.state='committed'
      JOIN material_originals o ON o.original_id=r.original_id AND o.intake_id=r.intake_id AND o.owner_id=r.owner_id
      JOIN material_versions v ON v.version_id=l.material_version_id
      WHERE l.owner_id=? AND l.task_id=? AND r.revoked_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM material_lifecycle m WHERE m.owner_id=l.owner_id
          AND m.version_id=l.material_version_id AND m.state='withdrawn')
      ORDER BY l.material_version_id LIMIT 20`,
      )
      .bind(ownerId, key)
      .all<{
        material_version_id: string;
        evidence_json: string;
        course_id: string;
        filename: string;
        revoked_at: string | null;
        original_id: string;
      }>();
    if (!result.success) throw new Error("SOURCE_READ_FAILED");
    const validId =
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
    const materials: NonNullable<TaskDetailResponse["source"]["materials"]> =
      [];
    for (const row of result.results) {
      if (
        !validId.test(row.material_version_id) ||
        !validId.test(row.course_id) ||
        !validId.test(row.original_id) ||
        typeof row.evidence_json !== "string" ||
        row.evidence_json.length > 64000
      )
        throw new Error("SOURCE_INVALID");
      if (
        materials.some(
          (item) => item.materialVersionId === row.material_version_id,
        )
      )
        continue;
      const evidence = JSON.parse(row.evidence_json);
      if (!object(evidence) || !Array.isArray(evidence.sources))
        throw new Error("SOURCE_INVALID");
      const pages = [
        ...new Set<number>(
          evidence.sources
            .map((source: unknown) => object(source)?.page)
            .filter(
              (page: unknown): page is number =>
                Number.isSafeInteger(page) &&
                (page as number) > 0 &&
                (page as number) <= 100000,
            ),
        ),
      ].slice(0, 30);
      materials.push({
        materialVersionId: row.material_version_id,
        courseId: row.course_id,
        filename: text(row.filename).slice(0, 200) || "关联课件",
        ...(row.revoked_at === null ? { originalId: row.original_id } : {}),
        pages,
        unavailable: row.revoked_at !== null,
      });
    }
    return { materials, state: "ready" };
  } catch (error) {
    // Historical snapshots predate native upload/task links. Other failures
    // remain distinguishable from a confirmed absence of linked sources.
    return {
      materials: [],
      state: /no such table:\s*(?:main\.)?material_task_links\b/i.test(
        String(error),
      )
        ? "ready"
        : "unavailable",
    };
  }
}

async function manualTaskMaterials(
  db: D1Database,
  ownerId: string,
  key: string,
): Promise<Pick<TaskDetailResponse["source"], "materials" | "state">> {
  if (ownerId === "legacy:admin") return { materials: [], state: "ready" };
  try {
    const result = await db
      .prepare(
        `SELECT l.material_version_id, json_extract(v.payload,'$.version.courseId') AS course_id, json_extract(i.payload,'$.filename') AS filename, r.revoked_at, r.original_id FROM task_manual_material_links l JOIN material_upload_receipts r ON r.owner_id=l.owner_id AND r.version_id=l.material_version_id AND r.committed_at IS NOT NULL JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id AND i.state='committed' JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id JOIN material_versions v ON v.version_id=l.material_version_id WHERE l.owner_id=? AND l.task_id=? AND r.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM material_lifecycle m WHERE m.owner_id=l.owner_id AND m.version_id=l.material_version_id AND m.state='withdrawn') ORDER BY l.material_version_id LIMIT 20`,
      )
      .bind(ownerId, key)
      .all<{
        material_version_id: string;
        course_id: string | null;
        filename: string;
        revoked_at: string | null;
        original_id: string;
      }>();
    if (!result.success) throw Error("SOURCE_READ_FAILED");
    const validId =
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
    const materials: NonNullable<TaskDetailResponse["source"]["materials"]> =
      [];
    for (const item of result.results) {
      if (
        !validId.test(item.material_version_id) ||
        !validId.test(item.original_id) ||
        (item.course_id !== null && !validId.test(item.course_id))
      )
        throw Error("SOURCE_INVALID");
      if (
        materials.some((m) => m.materialVersionId === item.material_version_id)
      )
        continue;
      materials.push({
        materialVersionId: item.material_version_id,
        courseId: item.course_id,
        filename: text(item.filename).slice(0, 200) || "关联课件",
        pages: [],
        unavailable: item.revoked_at !== null,
        origin: "selected",
        ...(item.revoked_at === null ? { originalId: item.original_id } : {}),
      });
    }
    return { materials, state: "ready" };
  } catch (error) {
    return {
      materials: [],
      state: /no such table:\s*(?:main\.)?task_manual_material_links\b/i.test(
        String(error),
      )
        ? "ready"
        : "unavailable",
    };
  }
}

// A null due date alone cannot distinguish "no deadline" from "unknown".
// The original intake operation embeds its operation and draft IDs in the task
// ID. Only that exact, still-unmodified revision can reuse the original basis;
// later edits and ambiguous/missing evidence intentionally remain unknown.
async function originalUndatedDeadlineBasis(
  db: D1Database,
  ownerId: string,
  task: Task,
  key: string,
): Promise<"none" | "needs_confirmation" | undefined> {
  if (ownerId === "legacy:admin" || task.due !== null) return undefined;
  const match = key.match(
    /^site_([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})_([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  );
  if (!match || task.version !== `site:${match[1].toLowerCase()}`)
    return undefined;
  try {
    const result = await db
      .prepare(
        "SELECT l.draft_task_id,l.material_version_id,l.evidence_json,r.payload AS receipt FROM material_task_links l JOIN workbench_snapshot r ON r.id=? WHERE l.owner_id=? AND l.task_id=? LIMIT 2",
      )
      .bind(
        `site-task-confirm-op:${ownerId}:${match[1].toLowerCase()}`,
        ownerId,
        key,
      )
      .all<{
        draft_task_id: string;
        material_version_id: string;
        evidence_json: string;
        receipt: string;
      }>();
    if (!result.success || result.results.length !== 1) return undefined;
    const row = result.results[0];
    if (
      row.draft_task_id?.toLowerCase() !== match[2].toLowerCase() ||
      typeof row.evidence_json !== "string" ||
      row.evidence_json.length > 64000 ||
      typeof row.receipt !== "string" ||
      row.receipt.length > 64000
    )
      return undefined;
    const receipt = object(JSON.parse(row.receipt));
    if (
      !receipt ||
      receipt.version !== 1 ||
      receipt.ownerId !== ownerId ||
      receipt.operationId !== match[1].toLowerCase() ||
      receipt.evidenceVersionId !== row.material_version_id ||
      !Array.isArray(receipt.taskIds) ||
      receipt.taskIds.filter((id: unknown) => id === key).length !== 1
    )
      return undefined;
    const deadline = object(object(JSON.parse(row.evidence_json))?.deadline);
    return deadline?.value === null &&
      (deadline.basis === "none" || deadline.basis === "needs_confirmation")
      ? deadline.basis
      : undefined;
  } catch {
    return undefined;
  }
}

export async function readOwnTaskDetail(
  db: D1Database,
  ownerId: string,
  task: Task,
  snapshotReadAt: unknown,
  cacheEnabled = true,
): Promise<TaskDetailResponse> {
  if (
    ownerId !== "legacy:admin" &&
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      ownerId,
    )
  )
    throw new TaskDetailUnavailable("任务归属无法确认");
  const key = taskKey(task);
  if (!key) throw new TaskDetailUnavailable("任务地址无法确认");
  const row = cacheEnabled
    ? await db
        .prepare(
          "SELECT read_at,edited_at,payload FROM account_task_content WHERE owner_id=? AND task_key=?",
        )
        .bind(ownerId, key)
        .first<{ read_at: string; edited_at: string | null; payload: string }>()
    : null;
  const body = row
    ? bodyFromCache(row.payload, row.read_at)
    : {
        state: "unavailable" as const,
        blocks: [],
        warnings: [
          "网站暂未保存正文。以下摘要来自已有任务记录，不能代替完整正文。",
        ],
      };
  const extracted = await taskMaterials(db, ownerId, key);
  const selected = await manualTaskMaterials(db, ownerId, key);
  const undatedDeadlineBasis = await originalUndatedDeadlineBasis(
    db,
    ownerId,
    task,
    key,
  );
  return {
    ownerId,
    task: { ...task, notion: safeTaskLink(task.notion) || "" },
    ...(undatedDeadlineBasis ? { undatedDeadlineBasis } : {}),
    source: {
      url: safeTaskLink(task.notion),
      materials: [
        ...(extracted.materials ?? []),
        ...(selected.materials ?? []),
      ],
      state:
        extracted.state === "unavailable" || selected.state === "unavailable"
          ? "unavailable"
          : "ready",
      snapshotReadAt:
        timestamp(task.attributesReadAt) || timestamp(snapshotReadAt),
      bodyReadAt: row ? timestamp(row.read_at) : null,
      editedAt: row ? timestamp(row.edited_at) : timestamp(task.editedAt),
    },
    body,
    readOnly: true,
  };
}
