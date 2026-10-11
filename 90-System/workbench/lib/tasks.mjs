// Deterministic task mapping and field-level three-way merge; no model calls.
export const TASK_SOURCE = "c4ed4765-5ea3-834f-9dc2-8739d683ce21";
export const fields = [
  "title",
  "due",
  "start",
  "courseIds",
  "completed",
  "type",
  "optional",
];
export const notionId = (v = "") =>
  String(v)
    .replaceAll("-", "")
    .toLowerCase()
    .match(/[a-f0-9]{32}/)?.[0] || "";
export const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function localDate(value) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value.replace(" ", "T"));
  if (isNaN(+d)) return null;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}
export function validDate(value) {
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(value)
  )
    throw new Error("日期须为北京时间日期或日期与时间");
  const iso =
    value.length === 10
      ? value + "T00:00:00+08:00"
      : value.replace(" ", "T") + ":00+08:00";
  if (
    isNaN(Date.parse(iso)) ||
    localDate(iso) !== (value.length === 10 ? value + " 00:00" : value)
  )
    throw new Error("日期无效");
  return value;
}
export const apiDate = (v) =>
  v ? (v.length === 10 ? v : v.replace(" ", "T") + ":00+08:00") : null;
export function relationIds(row) {
  let ids = row.courseIds ?? row.courseRelation ?? row["课程"];
  if (typeof ids === "string") {
    try {
      ids = JSON.parse(ids);
    } catch {
      ids = [];
    }
  }
  return Array.isArray(ids)
    ? ids
        .map((v) => notionId(typeof v === "object" ? v.id : v))
        .filter(Boolean)
        .sort()
    : [];
}
export function courseFor(ids, courses) {
  return courses
    .filter((c) => ids.includes(notionId(c.notion || "")))
    .map((c) => c.id);
}
export function fromPage(page, courses) {
  if (notionId(page.parent?.data_source_id) !== notionId(TASK_SOURCE))
    throw new Error("页面不属于正式作业库");
  const p = page.properties,
    ids = (p["课程"]?.relation || []).map((r) => notionId(r.id)).sort();
  if (p["课程"]?.has_more) throw new Error("课程关联过多，需完整读取后同步");
  const course = courseFor(ids, courses);
  return {
    id: null,
    pageId: notionId(page.id),
    notion: page.url,
    title: (p["作业名称"]?.title || [])
      .map((t) => t.plain_text ?? t.text?.content ?? "")
      .join(""),
    due: localDate(p["截止日期"]?.date?.start),
    start: localDate(p["开始日期"]?.date?.start),
    courseIds: ids,
    course: course.length === 1 ? course[0] : null,
    courses: course,
    completed: !!p["已完成"]?.checkbox,
    type: p["类型"]?.select?.name || "事务",
    optional: p["参加要求"]?.select?.name === "按需",
    version: page.last_edited_time,
    archived: !!(page.archived || page.in_trash),
    verified: true,
    next: "来自 Notion",
    changed: false,
    overdue: false,
    withinWeek: false,
  };
}
export function patchValues(patch, courses, create = false) {
  if (
    !patch ||
    typeof patch !== "object" ||
    Array.isArray(patch) ||
    Object.keys(patch).some((k) => !fields.includes(k))
  )
    throw new Error("任务字段无效");
  const result = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === "title") {
      if (typeof v !== "string" || !v.trim() || v.length > 200)
        throw new Error("请填写任务名称（最多200字）");
      result[k] = v.trim();
    } else if (k === "due" || k === "start") result[k] = validDate(v);
    else if (k === "completed" || k === "optional") {
      if (typeof v !== "boolean") throw new Error("状态无效");
      result[k] = v;
    } else if (k === "type") {
      if (!["作业", "考试", "事务", "活动"].includes(v))
        throw new Error("类型无效");
      result[k] = v;
    } else if (k === "courseIds") {
      if (
        !Array.isArray(v) ||
        v.length > 8 ||
        v.some(
          (id) =>
            !courses.some((c) => notionId(c.notion) === notionId(id)) ||
            !notionId(id),
        )
      )
        throw new Error("请选择已关联 Notion 的课程");
      result[k] = [...new Set(v.map(notionId))].sort();
    }
  }
  if (create && (!result.title || !("due" in result)))
    throw new Error("新任务须填写名称与截止；确无截止请选择无");
  if (!Object.keys(result).length) throw new Error("没有任务改动");
  return result;
}
export function mergeFields(base, remote, patch) {
  const conflict = {},
    write = {};
  for (const [k, v] of Object.entries(patch)) {
    if (equal(remote[k], v)) continue;
    if (!equal(remote[k], base[k]))
      conflict[k] = {
        base: base[k] ?? null,
        remote: remote[k] ?? null,
        local: v,
      };
    else write[k] = v;
  }
  return { conflict, write };
}
// A choice acknowledges only the exact fields/values displayed to the user.
// A background refresh must never replace the baseline of an unchosen field.
export function conflictDetails(operation) {
  if (!operation?.conflict) return { version: null, fields: null };
  const saved = JSON.parse(operation.conflict);
  return saved.fields && saved.version
    ? { version: saved.version, fields: saved.fields }
    : { version: null, fields: saved };
}
export function resolveConflict(operation, version, choices) {
  const shown = conflictDetails(operation),
    keys = Object.keys(shown.fields || {});
  if (!shown.version || version !== shown.version)
    throw new Error("冲突版本已改变或缺失，请重新读取冲突内容");
  if (
    !keys.length ||
    !choices ||
    typeof choices !== "object" ||
    Array.isArray(choices) ||
    Object.keys(choices).length !== keys.length ||
    keys.some((k) => !["local", "remote"].includes(choices[k]))
  )
    throw new Error("请为每个冲突字段选择保留哪一端");
  const base = JSON.parse(operation.base),
    patch = JSON.parse(operation.patch);
  for (const k of keys) {
    if (choices[k] === "remote") delete patch[k];
    else base[k] = shown.fields[k].remote;
  }
  return { base, patch, version: shown.version };
}
// The watermark comes from remote edits, not the Worker's clock. Replay the
// whole minute plus a propagation buffer; hashes deduplicate repeated results.
// Notion does not promise a maximum propagation delay, so full reconciliation
// remains necessary even when incremental reads are successful.
export function incrementalAfter(watermark) {
  const time = Date.parse(watermark || "");
  return Number.isFinite(time)
    ? new Date(Math.floor(time / 60000) * 60000 - 5 * 60000).toISOString()
    : null;
}
export function properties(patch) {
  const p = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === "title") p["作业名称"] = { title: [{ text: { content: v } }] };
    if (k === "due" || k === "start")
      p[k === "due" ? "截止日期" : "开始日期"] = {
        date: v ? { start: apiDate(v) } : null,
      };
    if (k === "courseIds") p["课程"] = { relation: v.map((id) => ({ id })) };
    if (k === "completed") p["已完成"] = { checkbox: v };
    if (k === "type") p["类型"] = { select: { name: v } };
    if (k === "optional")
      p["参加要求"] = { select: { name: v ? "按需" : "必须" } };
  }
  return p;
}
export function taskView(task, operation, courses, today, now = Date.now()) {
  const activeOperation =
    operation && operation.status !== "confirmed" ? operation : null;
  const desired = activeOperation
    ? { ...task, ...JSON.parse(activeOperation.patch) }
    : task;
  const ids = desired.courseIds || [],
    cs = courseFor(ids, courses),
    due = desired.due;
  const conflict = conflictDetails(operation);
  return {
    ...desired,
    pageId: task.pageId || notionId(task.notion),
    courses: cs,
    course: cs.length === 1 ? cs[0] : null,
    courseMapping:
      task.courseIds === undefined
        ? "missing"
        : cs.length === ids.length
          ? "relation"
          : "unmapped",
    completed: task.completed,
    desiredCompleted: desired.completed,
    syncStatus:
      activeOperation?.status ||
      (task.webChecked ? "pending" : task.version ? "confirmed" : "snapshot"),
    operationId: activeOperation?.op_id,
    syncError: activeOperation?.error || null,
    conflict: conflict.fields,
    conflictVersion: conflict.version,
    webChecked: activeOperation
      ? desired.completed !== task.completed && desired.completed
      : task.webChecked,
    overdue:
      !task.completed &&
      !!due &&
      (due.length === 10 ? due < today : Date.parse(apiDate(due)) < now),
    withinWeek:
      !task.completed &&
      !!due &&
      due.slice(0, 10) >= today &&
      due.slice(0, 10) <=
        new Date(Date.parse(today + "T12:00:00+08:00") + 6 * 86400000)
          .toISOString()
          .slice(0, 10),
  };
}
