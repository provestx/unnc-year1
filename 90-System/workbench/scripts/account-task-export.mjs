// Read-only connector exports are imported into local legacy-admin cache only.
// This helper has no network, filesystem write, D1 execution or credentials.
import { localDate } from "../lib/tasks.mjs";
const canonical = (value) =>
  typeof value === "string" &&
  /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(
    value,
  )
    ? value.replaceAll("-", "").toLowerCase()
    : "";
const keyFromUrl = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password
      ? canonical(u.pathname.split("/").filter(Boolean).at(-1))
      : "";
  } catch {
    return "";
  }
};
const pageKey = (value) => canonical(value) || keyFromUrl(value);
const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const validTime = (value) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
export function courseReferencesFromIndex(markdown) {
  let headers = [];
  const result = [];
  for (const line of markdown.split("\n")) {
    if (!line.trim().startsWith("|")) {
      headers = [];
      continue;
    }
    const cells = line
      .trim()
      .replace(/^\||\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((value) => value.trim());
    if (cells.every((value) => /^:?-{3,}:?$/.test(value))) continue;
    if (!headers.length) {
      headers = cells;
      continue;
    }
    const id = cells[headers.indexOf("简称")],
      notion =
        cells[headers.indexOf("Notion 课程页")]?.match(
          /https:\/\/[^\s|]+/,
        )?.[0];
    if (/^[A-Z0-9]{1,16}$/.test(id || "") && keyFromUrl(notion))
      result.push({ id, notion });
  }
  return result;
}
export function legacyAdminExportSql(exported, snapshot) {
  if (
    !exported ||
    !Array.isArray(exported.pages) ||
    exported.pages.length < 1 ||
    exported.pages.length > 500 ||
    !snapshot ||
    !Array.isArray(snapshot.tasks) ||
    !validTime(snapshot.readAt)
  )
    throw new Error("Invalid private task export or metadata snapshot");
  const requested = exported.incompleteTaskPageIds;
  if (
    requested !== undefined &&
    (!Array.isArray(requested) ||
      !requested.length ||
      requested.some((id) => !pageKey(id)) ||
      new Set(requested.map(pageKey)).size !== requested.length)
  )
    throw new Error("Invalid incomplete task selection");
  const selection = Array.isArray(requested)
    ? new Set(requested.map(pageKey))
    : null;
  const known = new Map(
      snapshot.tasks.map((task) => [keyFromUrl(task.url), task]),
    ),
    seen = new Set(),
    tasks = [];
  let sql = "";
  const courseReferences = Array.isArray(snapshot.courses)
    ? snapshot.courses
    : [];
  for (const page of exported.pages) {
    if (selection && !selection.has(pageKey(page.page_id ?? page.pageId)))
      continue;
    const key = pageKey(page.page_id ?? page.pageId),
      source = known.get(key),
      url = page.url ?? page.sourceUrl ?? source?.url,
      readAt = page.read_at ?? page.fetchedAt,
      editedAt = page.page_last_edited_at ?? page.pageLastEditedAt ?? null;
    if (
      !key ||
      !source ||
      seen.has(key) ||
      keyFromUrl(url) !== key ||
      !validTime(readAt) ||
      (editedAt !== null && !validTime(editedAt))
    )
      throw new Error(
        "Export must reference one known admin task with valid source and timestamps",
      );
    if (
      [
        "complete",
        "truncated",
        "truncationMetadataReported",
        "completenessConfirmed",
        "hasMore",
        "has_more",
      ].some(
        (name) => page[name] !== undefined && typeof page[name] !== "boolean",
      )
    )
      throw new Error("Export completeness markers must be explicit booleans");
    seen.add(key);
    const blocks = page.blocks ?? page.nativeBlocks,
      hasNative = Array.isArray(blocks),
      markdown = page.markdown;
    if (!hasNative && typeof markdown !== "string")
      throw new Error("Task export requires body blocks or Markdown");
    const counts = [page.unknown_block_count, page.unknownBlockCount],
      idLists = [
        page.unknownBlockIds,
        page.unknown_block_ids,
        page.unsupportedBlocks,
      ];
    if (
      counts.some(
        (value) =>
          value !== undefined &&
          value !== null &&
          (!Number.isInteger(value) || value < 0),
      ) ||
      idLists.some(
        (value) =>
          value !== undefined && value !== null && !Array.isArray(value),
      )
    )
      throw new Error("Invalid unknown-block metadata");
    const unknownCount = Math.max(
      ...counts.map((value) => Number(value) || 0),
      ...idLists.map((value) => (Array.isArray(value) ? value.length : 0)),
    );
    const payload = {
      format: hasNative ? "notion-blocks-v1" : "markdown-v1",
      complete: page.complete !== false && page.truncated !== true,
      completenessConfirmed:
        page.truncationMetadataReported === true ||
        page.completenessConfirmed === true,
      hasMore: page.hasMore === true || page.has_more === true,
      unknownBlockCount: unknownCount,
      ...(hasNative ? { blocks } : { markdown }),
      truncated: page.truncated === true,
    };
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized) > 2 * 1024 * 1024)
      throw new Error("Task export body exceeds local cache bound");
    sql += `\nINSERT INTO account_task_content(owner_id,task_key,read_at,edited_at,payload) VALUES('legacy:admin',${quote(key)},${quote(readAt)},${editedAt === null ? "NULL" : quote(editedAt)},${quote(serialized)}) ON CONFLICT(owner_id,task_key) DO UPDATE SET read_at=excluded.read_at,edited_at=excluded.edited_at,payload=excluded.payload;`;
    const properties =
      page.properties &&
      typeof page.properties === "object" &&
      !Array.isArray(page.properties)
        ? page.properties
        : null;
    const exportedDate = (name) => {
      const value = properties?.["date:" + name + ":start"];
      if (value === undefined || value === null || value === "") return null;
      if (typeof value !== "string")
        throw new Error("Invalid task property date");
      const result =
        properties?.["date:" + name + ":is_datetime"] === 0
          ? value.slice(0, 10)
          : localDate(value);
      if (!result || !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(result))
        throw new Error("Invalid task property date");
      return result;
    };
    const completed =
      typeof page.completed === "boolean"
        ? page.completed
        : properties && ["__YES__", "__NO__"].includes(properties["已完成"])
          ? properties["已完成"] === "__YES__"
          : source.completed === "__YES__";
    const relations = properties?.["课程"];
    if (
      relations !== undefined &&
      relations !== null &&
      (!Array.isArray(relations) || relations.some((value) => !pageKey(value)))
    )
      throw new Error("Invalid task course relation");
    const courseIds = Array.isArray(relations)
        ? [...new Set(relations.map(pageKey))]
        : [],
      courses = courseReferences
        .filter(
          (ref) =>
            /^[A-Z0-9]{1,16}$/.test(ref.id || "") &&
            courseIds.includes(keyFromUrl(ref.notion)),
        )
        .map((ref) => ref.id);
    tasks.push({
      id:
        typeof page.localTaskId === "string" &&
        /^[A-Za-z0-9_-]{1,120}$/.test(page.localTaskId)
          ? page.localTaskId
          : null,
      pageId: key,
      title: typeof page.title === "string" ? page.title : source.title,
      type:
        typeof properties?.["类型"] === "string"
          ? properties["类型"]
          : source.type || "事务",
      due: properties ? exportedDate("截止日期") : localDate(source.due),
      start: properties ? exportedDate("开始日期") : localDate(source.start),
      next: properties
        ? "属性与正文均为本次只读导出，原任务来源仍为正式记录。"
        : "属性来自已有 Notion 任务快照；正文为本次只读导出。",
      notion: url,
      course: courses.length === 1 ? courses[0] : null,
      courses,
      courseIds,
      ...(courseIds.length > courses.length
        ? { courseMapping: "unresolved" }
        : {}),
      optional: properties
        ? properties["参加要求"] === "按需"
        : source.requirement === "按需",
      completed,
      verified: true,
      overdue: false,
      withinWeek: false,
      changed: false,
      ...(properties ? { attributesReadAt: readAt } : {}),
      ...(editedAt ? { editedAt } : {}),
      ...(source.version ? { version: source.version } : {}),
    });
  }
  if (selection && seen.size !== selection.size)
    throw new Error(
      "Incomplete task selection includes a missing or unknown page",
    );
  // Real metadata and body stay in the existing admin space. User snapshots,
  // files, credentials, sessions and external task queues are never touched.
  sql += `\nUPDATE workbench_snapshot SET payload=json_set(payload,'$.tasks',json(${quote(JSON.stringify(tasks))}),'$.privateAdminTaskExport',json('true'),'$.sync.notionReadAt',${quote(snapshot.readAt)},'$.sync.notionTotal',${tasks.length},'$.sync.notionComplete',${snapshot.complete === true ? "json('true')" : "json('false')"}) WHERE id='personal';`;
  // The legacy task overlay resolves relations from the admin course index.
  // Add only selected, explicitly mapped references, with no course files.
  // Preserve existing course entries and all ordinary-user snapshots.
  const needed = new Set(tasks.flatMap((task) => task.courses));
  for (const ref of courseReferences.filter((ref) => needed.has(ref.id))) {
    const course = {
      id: ref.id,
      name: ref.id,
      code: "",
      semester: "1",
      dir: "",
      notion: ref.notion,
      files: [],
      questions: 0,
      due: 0,
      mastery: {},
    };
    sql += `\nUPDATE workbench_snapshot SET payload=json_insert(payload,'$.courses[#]',json(${quote(JSON.stringify(course))})) WHERE id='personal' AND NOT EXISTS(SELECT 1 FROM json_each(payload,'$.courses') WHERE json_extract(value,'$.id')=${quote(ref.id)});`;
  }
  return { sql, count: tasks.length };
}
