import { projectSession } from "./learning/retired-projection.mjs";
import { inspectArchiveSchema, archiveReadWarning } from "./archive-schema.mjs";
import { validAnswered } from "./review-ledger.mjs";
// Read-only history queries shared by D1 and local SQLite. Values are always bound.
const modes = ["recall", "drill", "legacy"];
const states = [
  "draft",
  "pending",
  "grading",
  "failed",
  "unimported",
  "imported",
  "no-answer",
];
const text = (v, fallback = "") => (typeof v === "string" ? v : fallback);
export class HistoryInputError extends Error {}
const safePayload =
  "CASE WHEN json_valid(s.payload) THEN s.payload ELSE '{}' END";
const safeItems = `CASE WHEN json_type(${safePayload},'$.items')='array' THEN json_extract(${safePayload},'$.items') ELSE '[]' END`;
function source(cloud, archives = false, trash = false, ownerClause = "") {
  const review = cloud
    ? "CASE WHEN json_valid(r.result) THEN r.result ELSE '{}' END"
    : "'{}'";
  return `WITH stored AS (
  SELECT s.id,s.created_at,s.updated_at,s.status,${safePayload} payload,
   ${cloud ? "r.status" : "NULL"} review_status,${cloud ? "r.imported_at" : "NULL"} imported_at,
   ${review} review_result,
   CASE WHEN json_extract(${safePayload},'$.mode') IN ('mastery','recall') THEN 'recall' WHEN json_extract(${safePayload},'$.mode')='drill' THEN 'drill' ELSE 'legacy' END mode,
   CASE WHEN s.status='draft' THEN 'draft' WHEN NOT EXISTS(SELECT 1 FROM json_each(${safeItems}) ai WHERE ai.type='object' AND json_extract(ai.value,'$.state')='answered' AND trim(COALESCE(json_extract(ai.value,'$.answer'),''))!='') THEN 'no-answer' ${cloud ? "WHEN r.status='graded' THEN CASE WHEN r.imported_at IS NOT NULL THEN 'imported' ELSE 'unimported' END WHEN r.status='grading' THEN 'grading' WHEN r.status='failed' THEN 'failed'" : ""} ELSE 'pending' END state
  FROM ${cloud ? "cloud_sessions" : "sessions"} s ${cloud ? "LEFT JOIN cloud_reviews r ON r.session_id=s.id" : ""}
  ${cloud ? "WHERE " + ownerClause : "WHERE 1=1"} ${archives ? `AND ${trash ? "" : "NOT "}EXISTS(SELECT 1 FROM practice_archives a WHERE a.session_id=s.id AND a.restored_at IS NULL)` : ""}
 ), entries AS (
  SELECT s.*,i.key item_key,i.value item,
   COALESCE(NULLIF(json_extract(i.value,'$.id'),''),'') question_id,
   COALESCE(NULLIF(json_extract(i.value,'$.course'),''),'未标注') course,
   COALESCE(NULLIF(json_extract(i.value,'$.week'),''),'未标注') week,
   COALESCE(json_extract(i.value,'$.question'),'') question,
   COALESCE(json_extract(i.value,'$.originalQuestion'),'') original_question,
   COALESCE((SELECT group_concat(json_extract(CASE WHEN ri.type='object' THEN ri.value ELSE '{}' END,'$.knowledgePoint'),' ')
    FROM json_each(s.review_result,'$.items') ri
    WHERE ri.type='object' AND json_extract(ri.value,'$.id')=json_extract(i.value,'$.id')),'') knowledge
  FROM stored s,json_each(CASE WHEN json_type(s.payload,'$.items')='array' THEN json_extract(s.payload,'$.items') ELSE '[]' END) i
  WHERE i.type='object'
 )`;
}
function dateValue(v) {
  if (!v) return "";
  const d = new Date(v + "T00:00:00Z");
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== v
  )
    throw new HistoryInputError("日期格式无效");
  return v;
}
function parse(params) {
  const get = (k) => params.get(k) || "";
  const course = get("course"),
    week = get("week"),
    mode = get("mode"),
    state = get("status"),
    query = get("q").trim(),
    question = get("question");
  if (
    course.length > 80 ||
    week.length > 80 ||
    query.length > 160 ||
    question.length > 100
  )
    throw new HistoryInputError("筛选内容过长");
  if ((mode && !modes.includes(mode)) || (state && !states.includes(state)))
    throw new HistoryInputError("筛选条件无效");
  const from = dateValue(get("from")),
    to = dateValue(get("to"));
  if (from && to && from > to)
    throw new HistoryInputError("开始日期不能晚于结束日期");
  const clauses = [],
    values = [];
  const add = (sql, v) => {
    clauses.push(sql);
    values.push(v);
  };
  if (course) add("course=?", course);
  if (week) add("week=?", week);
  if (mode) add("mode=?", mode);
  if (state) add("state=?", state);
  if (question) add("question_id=?", question);
  if (from) add("date(updated_at,'+8 hours')>=?", from);
  if (to) add("date(updated_at,'+8 hours')<=?", to);
  // instr treats %, _ and quotes literally rather than as SQL LIKE syntax.
  if (query) {
    clauses.push(
      "(instr(lower(question_id),lower(?))>0 OR instr(lower(question),lower(?))>0 OR instr(lower(original_question),lower(?))>0 OR instr(lower(knowledge),lower(?))>0)",
    );
    values.push(query, query, query, query);
  }
  let cursor = null;
  if (get("cursor")) {
    try {
      if (get("cursor").length > 1200) throw 0;
      cursor = JSON.parse(
        new TextDecoder().decode(
          Uint8Array.from(atob(get("cursor")), (c) => c.charCodeAt(0)),
        ),
      );
      if (
        !cursor ||
        typeof cursor.at !== "string" ||
        typeof cursor.id !== "string" ||
        cursor.at.length > 80 ||
        cursor.id.length > 120
      )
        throw 0;
    } catch {
      throw new HistoryInputError("分页位置无效，请重新查询");
    }
  }
  const pageNumber = get("pageNumber") ? Number(get("pageNumber")) : 1;
  if (
    !Number.isSafeInteger(pageNumber) ||
    pageNumber < 1 ||
    pageNumber > 100000
  )
    throw new HistoryInputError("页码无效");
  return {
    clauses,
    values,
    cursor,
    pageNumber,
    kind: get("kind") === "questions" ? "questions" : "rounds",
  };
}
const cursorFor = (at, id) =>
  btoa(
    String.fromCharCode(
      ...new TextEncoder().encode(JSON.stringify({ at, id })),
    ),
  );
function summary(row) {
  const stats = JSON.parse(row.all_stats),
    items = JSON.parse(row.items).map((i) => ({
      id: text(i.id),
      course: text(i.course, "未标注"),
      week: text(i.week, "未标注"),
      question: text(i.question),
      knowledgePoint: text(i.knowledgePoint),
      subIndex: i.subIndex || undefined,
    }));
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    label: text(row.label),
    mode: row.mode,
    status: row.state,
    items,
    questionCount: new Set(items.map((i) => i.id || i.question)).size,
    itemCount: items.length,
    totalQuestionCount: Number(stats.totalQuestionCount),
    totalItemCount: Number(stats.totalItemCount),
    courses: stats.courses,
  };
}
function session(row, cloud) {
  const payload = projectSession(JSON.parse(row.payload));
  if (
    !Array.isArray(payload.items) ||
    !payload.items.length ||
    payload.items.some((i) => !i || typeof i !== "object" || Array.isArray(i))
  )
    throw new Error("这条记录格式异常，请交给学习助手检查");
  const items = payload.items.map((i) => ({
    ...i,
    id: text(i.id),
    question: text(i.question),
    course: text(i.course) || "未标注",
    week: text(i.week) || "未标注",
    answer: text(i.answer),
    state: ["answered", "skipped"].includes(i.state) ? i.state : "pending",
  }));
  let review = null;
  if (cloud && row.review_status) {
    let result = {};
    try {
      result = JSON.parse(row.result || "{}");
    } catch {
      /* Keep the original record unchanged. */
    }
    review = {
      status: row.review_status,
      startedAt: row.started_at,
      gradedAt: row.graded_at,
      importedAt: row.imported_at,
      model: row.model,
      error: row.error,
      items: Array.isArray(result.items) ? result.items : [],
    };
  }
  const answeredCount = items.filter(validAnswered).length;
  const historyStatus =
    row.status === "draft"
      ? "draft"
      : !answeredCount
        ? "no-answer"
        : review?.status === "graded"
          ? review.importedAt
            ? "imported"
            : "unimported"
          : review?.status === "grading"
            ? "grading"
            : review?.status === "failed"
              ? "failed"
              : "pending";
  return {
    ...payload,
    label: text(payload.label, "练习记录"),
    items,
    answeredCount,
    hasValidAnswer: answeredCount > 0,
    historyStatus,
    index: Number.isInteger(payload.index) ? payload.index : 0,
    id: row.id,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    review: projectSession({ review }).review,
  };
}
/** @param {{owner:string}|undefined} scope Trusted server-side ownership. */
export async function historyApi(
  db,
  url,
  cloud = false,
  knownCapability = null,
  scope = undefined,
) {
  // Scope is supplied only by the authenticated server boundary, never by URL.
  // Invalid explicit scopes must not fall back to the legacy admin reader.
  if (
    scope !== undefined &&
    (!cloud ||
      !scope ||
      typeof scope !== "object" ||
      Object.keys(scope).length !== 1 ||
      typeof scope.owner !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        scope.owner,
      ))
  )
    throw new Error("历史归属无效");
  const owners = cloud
      ? scope === undefined
        ? ["admin", "personal"]
        : [scope.owner]
      : [],
    ownerClause = cloud
      ? `s.owner IN (${owners.map(() => "?").join(",")})`
      : "";
  const archiveCapability = knownCapability || (await inspectArchiveSchema(db)),
    archives = archiveCapability.state === "ready",
    trash = url.searchParams.get("trash") === "1";
  const readWarnings = archiveReadWarning(archiveCapability);
  const metadata = { archiveCapability, readWarnings };
  // An unavailable archive contract cannot produce a trustworthy trash list.
  // Ordinary history remains readable, with an explicit warning.
  const base = source(cloud, archives, trash, ownerClause);
  if (scope !== undefined && !archives)
    throw new Error("暂时无法确认此账号回收站状态，请稍后重试");
  if (url.pathname.endsWith("/meta")) {
    const params = new URLSearchParams(url.searchParams);
    params.delete("course");
    params.delete("cursor");
    params.delete("pageNumber");
    const filters = parse(params),
      matching = filters.clauses.length
        ? " WHERE " + filters.clauses.join(" AND ")
        : "",
      values = [...owners, ...filters.values];
    const [facets, bad] = await Promise.all([
      db.first(
        `${base}, matched AS MATERIALIZED (
          SELECT id,course,week FROM entries${matching}
        ) SELECT
          (SELECT json_group_array(json_object('course',course,'count',count)) FROM
            (SELECT course,COUNT(DISTINCT id) count FROM matched GROUP BY course ORDER BY course)) courses,
          (SELECT json_group_array(json_object('course',course,'week',week)) FROM
            (SELECT DISTINCT course,week FROM matched ORDER BY week,course)) weeks`,
        values,
      ),
      db.first(
        `SELECT COUNT(*) count FROM ${cloud ? "cloud_sessions" : "sessions"} s WHERE ${cloud ? ownerClause + " AND " : ""}(json_type(${safePayload},'$.items') IS NOT 'array' OR json_array_length(${safeItems})=0 OR EXISTS(SELECT 1 FROM json_each(${safeItems}) i WHERE i.type!='object')) ${archives ? `AND ${trash ? "" : "NOT "}EXISTS(SELECT 1 FROM practice_archives a WHERE a.session_id=s.id AND a.restored_at IS NULL)` : ""}`,
        owners,
      ),
    ]);
    if (
      !facets ||
      typeof facets.courses !== "string" ||
      typeof facets.weeks !== "string"
    )
      throw new Error("历史筛选信息不可用");
    const courses = JSON.parse(facets.courses),
      weeks = JSON.parse(facets.weeks);
    if (!Array.isArray(courses) || !Array.isArray(weeks))
      throw new Error("历史筛选信息不可用");
    return {
      courses: trash && !archives ? [] : courses,
      weeks: trash && !archives ? [] : weeks,
      unreadable: trash && !archives ? 0 : Number(bad?.count || 0),
      ...metadata,
    };
  }
  if (url.pathname.endsWith("/session")) {
    const id = url.searchParams.get("id");
    if (!id || id.length > 120) throw new HistoryInputError("练习 ID 无效");
    const row = await db.first(
      cloud
        ? `SELECT s.*,r.status review_status,r.started_at,r.graded_at,r.imported_at,r.model,r.result,r.error FROM cloud_sessions s LEFT JOIN cloud_reviews r ON r.session_id=s.id WHERE s.id=? AND ${ownerClause}`
        : "SELECT * FROM sessions WHERE id=?",
      [id, ...owners],
    );
    if (!row) return { notFound: true, ...metadata };
    const a = archives
      ? await db.first(
          "SELECT archived_at,restored_at,version FROM practice_archives WHERE session_id=?",
          [id],
        )
      : null;
    return {
      session: {
        ...session(row, cloud),
        archivedAt: a && !a.restored_at ? a.archived_at : null,
        archiveVersion: a?.version || "",
      },
      ...metadata,
    };
  }
  if (trash && !archives)
    return {
      records: [],
      questions: [],
      attempts: [],
      total: 0,
      nextCursor: null,
      pageNumber: 1,
      pageCount: 1,
      ...metadata,
    };
  const f = parse(url.searchParams),
    matching = f.clauses.length ? " WHERE " + f.clauses.join(" AND ") : "";
  f.values = [...owners, ...f.values];
  const matched = base + `, matched AS (SELECT * FROM entries${matching})`;
  const pageSize = 12;
  if (f.kind === "questions") {
    const grouped =
      matched +
      `, ranked AS (SELECT *,row_number() OVER(PARTITION BY question_id ORDER BY updated_at DESC,id DESC,item_key) rn FROM matched WHERE question_id!=''), grouped AS (SELECT question_id,COUNT(DISTINCT id) attempts,MAX(updated_at) last_at FROM matched WHERE question_id!='' GROUP BY question_id)`;
    const values = [...f.values],
      after = f.cursor
        ? " WHERE (g.last_at<? OR (g.last_at=? AND g.question_id<?))"
        : "";
    if (f.cursor) values.push(f.cursor.at, f.cursor.at, f.cursor.id);
    const rows = await db.all(
      grouped +
        `, totals AS (SELECT COUNT(*) total FROM grouped), page AS (
          SELECT g.question_id id,g.attempts,g.last_at lastAt,e.course,e.week,e.original_question originalQuestion,e.question,e.knowledge knowledgePoint
          FROM grouped g JOIN ranked e ON e.question_id=g.question_id AND e.rn=1${after}
          ORDER BY g.last_at DESC,g.question_id DESC LIMIT ? OFFSET
          ${f.cursor ? "0" : `MAX(0, MIN(?, CAST(((SELECT total FROM totals)-1)/${pageSize} AS INTEGER)))*${pageSize}`}
        ) SELECT page.*,totals.total FROM totals LEFT JOIN page ON 1=1
          ORDER BY page.lastAt DESC,page.id DESC`,
      [...values, pageSize + 1, ...(f.cursor ? [] : [f.pageNumber - 1])],
    );
    const total = Number(rows[0]?.total || 0),
      pageCount = Math.max(1, Math.ceil(total / pageSize)),
      pageNumber = Math.min(f.pageNumber, pageCount),
      results = rows.filter((row) => row.id !== null),
      more = results.length > pageSize,
      questions = results.slice(0, pageSize).map((row) => {
        const result = { ...row };
        delete result.total;
        return result;
      }),
      last = questions.at(-1);
    return {
      questions,
      total,
      nextCursor: more && last ? cursorFor(last.lastAt, last.id) : null,
      pageNumber,
      pageCount,
      ...metadata,
    };
  }
  const count = await db.first(
    matched + " SELECT COUNT(DISTINCT id) total FROM matched",
    f.values,
  );
  const pageCount = Math.max(
      1,
      Math.ceil(Number(count?.total || 0) / pageSize),
    ),
    pageNumber = Math.min(f.pageNumber, pageCount);
  const values = [...f.values],
    after = f.cursor
      ? " WHERE (m.updated_at<? OR (m.updated_at=? AND m.id<?))"
      : "";
  if (f.cursor) values.push(f.cursor.at, f.cursor.at, f.cursor.id);
  const rows = await db.all(
    matched +
      ` SELECT m.id,m.created_at,m.updated_at,m.mode,m.state,json_extract(m.payload,'$.label') label,
  (SELECT json_object('totalItemCount',COUNT(*),
    'totalQuestionCount',COUNT(DISTINCT CASE WHEN question_id!='' THEN question_id ELSE question END),
    'courses',json_group_array(DISTINCT course)) FROM entries all_items WHERE all_items.id=m.id) all_stats,
  json_group_array(json_object('id',m.question_id,'course',m.course,'week',m.week,'question',m.question,'knowledgePoint',m.knowledge,'subIndex',json_extract(m.item,'$.subIndex'))) items
  FROM matched m${after} GROUP BY m.id ORDER BY m.updated_at DESC,m.id DESC LIMIT ?${f.cursor ? "" : " OFFSET ?"}`,
    [
      ...values,
      pageSize + 1,
      ...(f.cursor ? [] : [(pageNumber - 1) * pageSize]),
    ],
  );
  const more = rows.length > pageSize,
    records = rows.slice(0, pageSize).map(summary),
    last = records.at(-1);
  // The question timeline loads only the matching parent and its subquestions.
  if (url.pathname.endsWith("/question")) {
    if (!url.searchParams.get("question"))
      throw new HistoryInputError("题目 ID 无效");
    const attempts = [];
    const ids = records.map((record) => record.id);
    const details = ids.length
      ? await db.all(
          `SELECT s.*${cloud ? ",r.status review_status,r.started_at,r.graded_at,r.imported_at,r.model,r.result,r.error" : ""}${archives ? ",a.archived_at,a.restored_at,a.version archive_version" : ""}
           FROM ${cloud ? "cloud_sessions" : "sessions"} s
           ${cloud ? "LEFT JOIN cloud_reviews r ON r.session_id=s.id" : ""}
           ${archives ? "LEFT JOIN practice_archives a ON a.session_id=s.id" : ""}
           WHERE s.id IN (${ids.map(() => "?").join(",")}) ${cloud ? "AND " + ownerClause : ""}`,
          [...ids, ...owners],
        )
      : [];
    const detailsById = new Map(details.map((row) => [row.id, row]));
    for (const r of records) {
      const detail = detailsById.get(r.id);
      if (detail) {
        const s = {
          ...session(detail, cloud),
          archivedAt:
            archives && detail.archived_at && !detail.restored_at
              ? detail.archived_at
              : null,
          archiveVersion: archives ? detail.archive_version || "" : "",
        };
        s.items = s.items.filter(
          (i) =>
            i.id === url.searchParams.get("question") &&
            (!url.searchParams.get("course") ||
              i.course === url.searchParams.get("course")) &&
            (!url.searchParams.get("week") ||
              i.week === url.searchParams.get("week")),
        );
        if (s.review)
          s.review.items = s.review.items.filter(
            (i) => i.id === url.searchParams.get("question"),
          );
        attempts.push(s);
      }
    }
    return {
      attempts,
      total: Number(count?.total || 0),
      nextCursor: more && last ? cursorFor(last.updatedAt, last.id) : null,
      pageNumber,
      pageCount,
      ...metadata,
    };
  }
  return {
    records,
    total: Number(count?.total || 0),
    nextCursor: more && last ? cursorFor(last.updatedAt, last.id) : null,
    pageNumber,
    pageCount,
    ...metadata,
  };
}
