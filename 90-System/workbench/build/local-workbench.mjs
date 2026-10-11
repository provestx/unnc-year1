import {
  chinaDate,
  isOverdue,
  taskTiming,
  weekWindow,
} from "../lib/beijing-time.mjs";
export { chinaDate, isOverdue };
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  splitNumberedSubquestions,
  parseRevisionForQuestion,
  canonicalSession,
  validateDrillProgress,
} from "../lib/recall.mjs";
export {
  splitNumberedSubquestions,
  parseRevisionForQuestion,
} from "../lib/recall.mjs";
import { DatabaseSync } from "node:sqlite";
import { relationIds, courseFor, notionId } from "../lib/tasks.mjs";
import { historyApi } from "../lib/history.mjs";
import { answerLedger, sessionSummary } from "../lib/review-ledger.mjs";

const APP = process.cwd();
// 工作台位于学习目录的 90-System/workbench/；STUDY_ROOT 可覆盖。
const ROOT = path.resolve(process.env.STUDY_ROOT || path.join(APP, "../.."));
const STATE = path.resolve(
  process.env.WORKBENCH_STATE || path.join(APP, ".sites-runtime/personal"),
);
fs.mkdirSync(STATE, { recursive: true });
const db = new DatabaseSync(path.join(STATE, "practice.sqlite"));
db.exec(
  `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL);`,
);
db.exec(
  "CREATE INDEX IF NOT EXISTS sessions_history ON sessions(updated_at DESC,id DESC)",
);
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const optional = (p) => {
  try {
    return read(p);
  } catch {
    return "";
  }
};
export const strip = (s) =>
  typeof s === "string" ? s.replace(/\*\*|`/g, "").trim() : "";
function tables(text) {
  const all = [];
  let headers = null;
  for (const line of text.split("\n")) {
    if (!line.trim().startsWith("|")) {
      headers = null;
      continue;
    }
    const cells = line
      .trim()
      .replace(/^\||\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((s) => s.trim());
    if (cells.every((s) => /^:?-{3,}:?$/.test(s))) continue;
    if (!headers) {
      headers = cells;
      continue;
    }
    all.push(Object.fromEntries(headers.map((h, i) => [h, cells[i] || ""])));
  }
  return all;
}
export function localDue(s) {
  if (!s || s === "无") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const normalized = s.replace(" ", "T");
  const d = new Date(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(normalized)
      ? normalized + "+08:00"
      : normalized,
  );
  if (Number.isNaN(d.getTime())) return null;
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
function pageId(url = "") {
  return url.replace(/-/g, "").match(/[a-f0-9]{32}/)?.[0] || url;
}
function snapshot() {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(APP, "data/notion-snapshot.json"), "utf8"),
    );
  } catch {
    return { tasks: [], readAt: null, complete: false };
  }
}
function files(dir) {
  const result = [];
  const base = path.join(ROOT, dir);
  if (!fs.existsSync(base)) return result;
  const walk = (p) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "Archive" || e.isSymbolicLink())
        continue;
      const file = path.join(p, e.name);
      if (e.isDirectory()) walk(file);
      else
        result.push({
          path: path.relative(ROOT, file),
          name: e.name,
          week: file.match(/Week\d+/)?.[0] || "长期资料",
          size: fs.statSync(file).size,
        });
    }
  };
  walk(base);
  return result;
}

export function getData() {
  const now = new Date(),
    { today, end } = weekWindow(now);
  const home = read("00-首页.md");
  const notion = snapshot();
  const courseRows = tables(read("90-System/courses.md")).filter(
    (r) => r["简称"],
  );
  const reviewCoverage = {},
    formalEvents = {};
  const courses = courseRows.map((r) => ({
    id: r["简称"],
    name: r["正式名"],
    code: r["代码"],
    semester: r["学期"],
    dir: strip(r["目录"]).replace(/\/$/, ""),
    notion: r["Notion 课程页"].match(/https:\/\/[^\s|]+/)?.[0] || null,
  }));
  const questions = [];
  for (const c of courses) {
    const rows = tables(optional(c.dir + "/recall-tracker.md"));
    for (const r of rows) {
      if (!r.ID || !r.ID.includes("-RQ")) continue;
      const week = "Week" + r.ID.match(/-W(\d+)/)?.[1];
      const revision = optional(c.dir + "/" + week + "/revision.md");
      const q = {
        id: r.ID,
        course: c.id,
        week,
        short: r["题干（简短）"] || r["题干"] || "",
        mastery: r["掌握度"] || r["题目掌握度"] || "未作答",
        streak: Number(r["连续正确"] || 0),
        last: r["最近复习"],
        next: r["下次复习"],
        active: r["状态"] === "使用中",
      };

      const revInfo = parseRevisionForQuestion(revision, q.id);
      q.originalQuestion = revInfo.originalQuestion || null;
      q.hasReliableOriginal = !!revInfo.originalQuestion;
      q.revisedQuestion = revInfo.latestRevision || null;
      q.revisionBasis = revInfo.revisionBasis || null;
      // 保持旧接口兼容：未指定模式时回退到最新修订题干或原题干
      q.question =
        revInfo.latestRevision || revInfo.originalQuestion || q.short;

      const answers = optional(c.dir + "/" + week + "/recall-answers.md");
      const ledger = answerLedger(answers);
      for (const [sessionId, entry] of Object.entries(ledger.coverage)) {
        const old = reviewCoverage[sessionId];
        reviewCoverage[sessionId] = {
          questionIds: [
            ...new Set([...(old?.questionIds || []), ...entry.questionIds]),
          ],
          recordedAt: [old?.recordedAt || "", entry.recordedAt].sort().at(-1),
        };
      }
      for (const [questionId, at] of Object.entries(ledger.events))
        if (!formalEvents[questionId] || at > formalEvents[questionId])
          formalEvents[questionId] = at;
      const blocks = answers
        .split(/^###\s+/m)
        .filter((b) => new RegExp("^" + q.id + "(?:\\s|$)").test(b));
      const latest =
        blocks
          .filter((block) => /^- 判定[：:]\s*(正确|部分正确|错误)/m.test(block))
          .at(-1) || "";
      const verdict =
        latest.match(/^- 判定[：:]\s*(正确|部分正确|错误)/m)?.[1] || null;
      const gaps =
        latest.match(/^- (?:缺漏[^：:]*|误解)[：:]\s*(.*)/m)?.[1] || "";
      q.drillEvidence = verdict
        ? { verdict, gaps, basis: q.revisionBasis || "" }
        : null;
      const eligible =
        q.active &&
        ["未掌握", "模糊"].includes(q.mastery) &&
        ["部分正确", "错误"].includes(verdict);
      const current =
        !!q.revisedQuestion &&
        !!q.revisionBasis &&
        (!revInfo.revisionDate || !q.last || revInfo.revisionDate >= q.last);
      q.drillQuestions =
        eligible && current ? splitNumberedSubquestions(q.revisedQuestion) : [];
      q.drillReason = !eligible
        ? "没有有效的漏答或答错记录"
        : !current
          ? "缺少与最近判定对应的修订题干"
          : q.drillQuestions.length
            ? ""
            : "题干需要语义拆分；本机未配置拆题服务，请在云端生成";

      q.due = q.active && q.next <= today;
      questions.push(q);
    }
    c.files = files(c.dir);
    c.questions = questions.filter((q) => q.course === c.id && q.active).length;
    c.due = questions.filter((q) => q.course === c.id && q.due).length;
    c.mastery = Object.fromEntries(
      ["未作答", "未掌握", "模糊", "掌握"].map((m) => [
        m,
        questions.filter(
          (q) => q.course === c.id && q.active && q.mastery === m,
        ).length,
      ]),
    );
  }
  const pending = tables(read("90-System/pending-items.md"))
    .filter((r) => /^T-\d+$/.test(r.ID))
    .map((r) => ({
      id: r.ID,
      title: r["事项"],
      type: r["类型"],
      due: r["截止"] === "无" ? null : r["截止"],
      next: r["下一步"],
      notion: r["Notion"],
      details: r["详情"],
      course: null,
      optional: /【(?:可选|按需)】/.test(r["事项"]),
    }));
  const ns = new Map(notion.tasks.map((t) => [pageId(t.url), t]));
  const matched = new Set();
  const tasks = pending.map((t) => {
    const n = ns.get(pageId(t.notion));
    if (n) matched.add(pageId(n.url));
    return {
      ...t,
      pageId: pageId(t.notion),
      title: n?.title || t.title,
      version: n?.version,
      start: n?.start ? localDue(n.start) : null,
      ...(n?.courseIds !== undefined ? { courseIds: relationIds(n) } : {}),
      course: courseFor(relationIds(n || {}), courses)[0] || null,
      due: n ? localDue(n.due) : t.due,
      completed: n ? n.completed === "__YES__" : false,
      verified: !!n,
      type: n?.type || t.type,
      optional: n?.requirement ? n.requirement === "按需" : t.optional,
      changed: !!n && (n.completed === "__YES__" || localDue(n.due) !== t.due),
    };
  });
  for (const n of notion.tasks.filter((n) => !matched.has(pageId(n.url))))
    tasks.push({
      id: null,
      title: n.title,
      due: localDue(n.due),
      completed: n.completed === "__YES__",
      notion: n.url,
      type: n.type,
      optional: n.requirement === "按需",
      verified: true,
      pageId: pageId(n.url),
      version: n.version,
      start: n.start ? localDue(n.start) : null,
      ...(n.courseIds !== undefined ? { courseIds: relationIds(n) } : {}),
      course: courseFor(relationIds(n), courses)[0] || null,
      next:
        n.completed === "__YES__"
          ? "已在 Notion 勾选完成"
          : "来自 Notion，等待学习助手登记本地 ID",
    });
  tasks.forEach((t) => Object.assign(t, taskTiming(t, { today, end }, now)));
  tasks.sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"));
  const feedback = fs
    .readdirSync(path.join(ROOT, "90-System/Notion-Inbox"))
    .filter((f) => /^[A-Z0-9]+-W\d+\.md$/.test(f))
    .map((f) => {
      const text = optional("90-System/Notion-Inbox/" + f);
      const summary = text.replace(/^---[\s\S]*?---\s*/, "").trim();
      return {
        summary: summary.slice(0, 2400),
        summaryTruncated: summary.length > 2400,
        course: f.split("-")[0],
        path: "90-System/Notion-Inbox/" + f,
        status:
          text.match(/sync_status:\s*"?([^"\n]+)/)?.[1]?.trim() || "unknown",
        updatedAt: text.match(/updated_at:\s*"?([^"\n]+)/)?.[1] || null,
      };
    });
  const week =
    tables(read("90-System/academic-calendar.md")).find(
      (r) =>
        r["官方周"] &&
        r["起止日期"]?.slice(0, 10) <= today &&
        r["起止日期"]?.slice(-10) >= today,
    )?.["官方周"] || "未登记";
  const sessions = db
    .prepare(
      "SELECT id, created_at, updated_at, status, payload FROM sessions ORDER BY updated_at DESC LIMIT 100",
    )
    .all()
    .map((r) => sessionSummary(JSON.parse(r.payload), r));
  return {
    reviewCoverage,
    formalEvents,
    today,
    end,
    week,
    readAt: now.toISOString(),
    project: ROOT,
    courses,
    tasks,
    questions,
    feedback,
    sessions,
    sync: {
      notionReadAt: notion.readAt,
      notionComplete: notion.complete,
      notionTotal: notion.tasks.length,
      localAlignedAt:
        home.match(/任务对齐\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/)?.[1] || null,
      recordingsCheckedAt:
        home.match(/录音检查\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/)?.[1] || null,
      liveConfigured: !!process.env.NOTION_TOKEN,
      differences: tasks.filter((t) => t.changed).length,
    },
    recordings:
      (home.match(/录音已导出、待课后处理：([^\n]+)/) || [])[1] || null,
  };
}
function send(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}
function safeFile(relative) {
  if (typeof relative !== "string" || !relative || relative.includes("\0"))
    throw new Error("资料路径无效");
  const candidate = fs.realpathSync(path.resolve(ROOT, relative));
  const rel = path.relative(ROOT, candidate);
  if (
    rel.startsWith("..") ||
    path.isAbsolute(rel) ||
    rel.split(path.sep).some((p) => p.startsWith("."))
  )
    throw new Error("仅可打开项目资料");
  if (
    !/^(10-Semester-1|11-Semester-2|20-Admin)\//.test(rel) &&
    !/^90-System\/Notion-Inbox\/[A-Z0-9]+-W\d+\.md$/.test(rel)
  )
    throw new Error("仅可打开学习资料");
  if (!fs.statSync(candidate).isFile()) throw new Error("资料不存在");
  return candidate;
}
async function body(req) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (Buffer.byteLength(text) > 160000) throw new Error("回答过长");
  }
  return JSON.parse(text);
}

export function validateSession(payload, previous = null) {
  return canonicalSession(payload, getData().questions, previous);
}

async function notionRefresh() {
  if (!process.env.NOTION_TOKEN)
    throw new Error("实时连接尚未配置，可在 Notion 查看最新任务");
  const tasks = [];
  let cursor;
  do {
    const r = await fetch(
      "https://api.notion.com/v1/data_sources/c4ed4765-5ea3-834f-9dc2-8739d683ce21/query",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + process.env.NOTION_TOKEN,
          "Notion-Version": "2025-09-03",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          page_size: 100,
          ...(cursor ? { start_cursor: cursor } : {}),
        }),
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!r.ok) throw new Error("Notion 读取失败，请检查连接权限");
    const d = await r.json();
    for (const row of d.results) {
      const p = row.properties;
      tasks.push({
        url: row.url,
        title: (p["作业名称"]?.title || []).map((t) => t.plain_text).join(""),
        completed: p["已完成"]?.checkbox ? "__YES__" : "__NO__",
        due: p["截止日期"]?.date?.start || null,
        requirement: p["参加要求"]?.select?.name || null,
        type: p["类型"]?.select?.name || null,
        start: p["开始日期"]?.date?.start || null,
        version: row.last_edited_time,
        courseIds: (p["课程"]?.relation || []).map((r) => notionId(r.id)),
      });
    }
    cursor = d.has_more ? d.next_cursor : null;
  } while (cursor);
  const file = path.join(APP, "data/notion-snapshot.json");
  fs.writeFileSync(
    file + ".tmp",
    JSON.stringify({
      readAt: new Date().toISOString(),
      complete: true,
      source: "Notion API",
      tasks,
    }),
  );
  fs.renameSync(file + ".tmp", file);
}

export default function localWorkbench() {
  return {
    name: "local-study-workbench",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/local/")) return next();
        const host = req.headers.host;
        const expected = "http://" + host;
        if (!host || !/^127\.0\.0\.1:\d+$/.test(host)) {
          return send(res, 403, { error: "仅支持本机访问" });
        }
        if (req.headers.origin && req.headers.origin !== expected)
          return send(res, 403, { error: "来源不允许" });
        res.setHeader("X-Content-Type-Options", "nosniff");
        try {
          const u = new URL(req.url, expected);
          if (
            [
              "/api/local/history",
              "/api/local/history/meta",
              "/api/local/history/session",
              "/api/local/history/question",
            ].includes(u.pathname) &&
            req.method === "GET"
          ) {
            const query = {
              all: async (sql, values) => db.prepare(sql).all(...values),
              first: async (sql, values) =>
                db.prepare(sql).get(...values) || null,
            };
            const result = await historyApi(query, u);
            return send(res, result.notFound ? 404 : 200, result);
          }
          if (u.pathname === "/api/local/data" && req.method === "GET") {
            const { reviewCoverage, formalEvents, ...data } = getData();
            void reviewCoverage;
            void formalEvents;
            return send(res, 200, data);
          }
          if (
            u.pathname === "/api/local/notion-refresh" &&
            req.method === "POST"
          ) {
            await notionRefresh();
            return send(res, 200, getData());
          }
          if (u.pathname === "/api/local/file" && req.method === "GET") {
            const file = safeFile(u.searchParams.get("path"));
            const ext = path.extname(file);
            const type =
              {
                ".md": "text/plain; charset=utf-8",
                ".pdf": "application/pdf",
                ".png": "image/png",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
                ".pptx":
                  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
              }[ext] || "application/octet-stream";
            res.setHeader("Content-Type", type);
            res.setHeader("Cache-Control", "no-store");
            if (ext !== ".pdf")
              res.setHeader(
                "Content-Security-Policy",
                "sandbox; default-src 'none'",
              );
            return fs.createReadStream(file).pipe(res);
          }
          if (
            u.pathname === "/api/local/questions/split" &&
            req.method === "POST"
          ) {
            const input = await body(req);
            const qid = typeof input?.id === "string" ? input.id.trim() : "";
            if (!/^[A-Z0-9]+-W\d+-RQ\d+$/.test(qid))
              throw new Error("题目 ID 格式无效");
            const q = getData().questions.find((x) => x.id === qid && x.active);
            if (!q) throw new Error("题目不存在或已停用");
            if (q.mastery !== "未掌握" && q.mastery !== "模糊")
              throw new Error("题目当前无需精细追问");
            if (q.drillQuestions && q.drillQuestions.length > 0) {
              return send(res, 200, {
                id: q.id,
                nextQuestions: q.drillQuestions,
              });
            }
            return send(res, 200, {
              id: q.id,
              nextQuestions: [],
              error: "本地缺少模型配置且题干无明确编号结构，无法可靠语义拆分",
              unresolvable: true,
            });
          }
          if (u.pathname === "/api/local/sessions" && req.method === "POST") {
            const input = await body(req),
              id = input.id || crypto.randomUUID();
            if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("练习 ID 无效");
            const old = db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
            if (input.requestId && !/^[a-f0-9-]{36}$/.test(input.requestId))
              throw new Error("保存请求无效");
            if (
              old &&
              input.requestId &&
              JSON.parse(old.payload).requestId === input.requestId
            )
              return send(res, 200, {
                ...JSON.parse(old.payload),
                id,
                createdAt: old.created_at,
                updatedAt: old.updated_at,
                status: old.status,
              });
            if (old?.status === "awaiting-review")
              throw new Error("已结束的练习保留原文，请开始新一轮");
            if (old && input.updatedAt !== old.updated_at)
              throw new Error("草稿已在其他页面更新，请重新打开");
            const payload = {
              ...validateSession(input, old ? JSON.parse(old.payload) : null),
              ...(input.requestId ? { requestId: input.requestId } : {}),
            };
            validateDrillProgress(
              input,
              payload,
              old ? JSON.parse(old.payload) : null,
            );
            const time = new Date(
              Math.max(
                Date.now(),
                (Date.parse(old?.updated_at || "") || 0) + 1,
              ),
            ).toISOString();
            const status = input.finish ? "awaiting-review" : "draft";
            db.prepare(
              "INSERT INTO sessions(id,created_at,updated_at,status,payload) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,status=excluded.status,payload=excluded.payload",
            ).run(
              id,
              old?.created_at || time,
              time,
              status,
              JSON.stringify(payload),
            );
            return send(res, 200, {
              ...payload,
              id,
              createdAt: old?.created_at || time,
              updatedAt: time,
              status,
            });
          }
          return send(res, 404, { error: "未找到此功能" });
        } catch (e) {
          return send(res, 400, { error: e.message || "读取失败，请重试" });
        }
      });
    },
  };
}
