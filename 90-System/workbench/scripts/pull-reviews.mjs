import {
  projectSession,
  projectReview,
} from "../lib/learning/retired-projection.mjs";
// 拉取云端已批改、尚未写入学习目录的回忆练习，供学习助手按 UNNC-Year1/AGENTS.md 入账。
//   node scripts/pull-reviews.mjs                         列出待入账轮次，保存到 .sites-runtime/cloud/reviews/
//   node scripts/pull-reviews.mjs --tasks                 列出待写入 Notion 的网页勾选，保存到 .sites-runtime/cloud/tasks/pending.json
//   node scripts/pull-reviews.mjs --mark-task-synced <ID> Notion 勾选后标记已同步（ID 为 32 位十六进制 page_id）
//   node scripts/pull-reviews.mjs --mark-imported <ID>    写入学习目录和 Notion 后标记，网站显示“已写入记录”
//   node scripts/pull-reviews.mjs --apply <更正.json>       复核更正写回网页报告（保留云端原判），文件格式见下方 apply()
//   node scripts/pull-reviews.mjs --sync-done             云端同步全部结束后记录完成时间，网站顶部显示“上次云端同步”
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { correctReview } from "../lib/review-corrections.mjs";
const dir = ".sites-runtime/cloud/reviews";
// 云端新克隆没有构建产物：没有 dist 时用 data/cloud-settings.json 生成只含 D1 绑定的临时配置。
function wranglerConfig() {
  if (fs.existsSync("dist/server/wrangler.json"))
    return "dist/server/wrangler.json";
  const s = JSON.parse(fs.readFileSync("data/cloud-settings.json", "utf8")),
    file = path.join(os.tmpdir(), "unncstudy-d1.wrangler.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      name: "unncstudy-workbench",
      account_id:
        process.env.CLOUDFLARE_ACCOUNT_ID || "b47e61f0f5f8d4c78c85f941a07ffa50",
      compatibility_date: "2026-05-15",
      d1_databases: [
        {
          binding: "DB",
          database_name: "unncstudy-personal",
          database_id: s.database_id,
        },
      ],
    }),
  );
  return file;
}
if (!fs.existsSync("node_modules/wrangler/bin/wrangler.js"))
  throw new Error("缺少 wrangler：先在应用目录运行 npm ci。");
const config = wranglerConfig();
// wrangler 的 --command 不支持参数绑定；拼进 SQL 的只有校验过的 ID 和本机生成的时间。
function d1(sql) {
  const r = spawnSync(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "d1",
      "execute",
      "DB",
      "--remote",
      "--config",
      config,
      "--json",
      "--command",
      sql,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0)
    throw new Error("D1 查询失败：" + (r.stderr || r.stdout).slice(0, 500));
  return JSON.parse(r.stdout)[0].results;
}
// 更正文件：{"id":"<练习ID>","items":{"<题号>":{"verdict":"部分正确","coreError":false,"substantive":false,"recall":"模糊","streak":0,"next":"YYYY-MM-DD","nextStem":"……","correctionNote":"学习助手复核更正：……"}}}
const apply = process.argv.indexOf("--apply");
if (apply > 0) {
  const c = JSON.parse(fs.readFileSync(process.argv[apply + 1] || "", "utf8"));
  if (!/^[a-f0-9-]{36}$/.test(c.id || "")) throw new Error("练习 ID 无效");
  const row = d1(
    `SELECT result FROM cloud_reviews WHERE session_id='${c.id}' AND status='graded'`,
  )[0];
  if (!row) throw new Error("没有找到已批改的轮次");
  const result = JSON.parse(row.result);
  for (const [qid, fix] of Object.entries(c.items || {})) {
    const item = result.items.find((i) => i.id === qid);
    if (!item) throw new Error("本轮没有这道题：" + qid);
    correctReview(item, fix);
  }
  d1(
    `UPDATE cloud_reviews SET result='${JSON.stringify(result).replaceAll("'", "''")}' WHERE session_id='${c.id}'`,
  );
  console.log(`已写回 ${Object.keys(c.items || {}).length} 题更正：${c.id}`);
  process.exit(0);
}
if (process.argv.includes("--sync-done")) {
  const now = new Date().toISOString();
  d1(
    `INSERT INTO cloud_sync(id,fired_at,finished_at) VALUES('routine','${now}','${now}') ON CONFLICT(id) DO UPDATE SET finished_at='${now}'`,
  );
  console.log("已记录云端同步完成：" + now);
  process.exit(0);
}
const mark = process.argv.indexOf("--mark-imported");
if (mark > 0) {
  const id = process.argv[mark + 1] || "";
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("练习 ID 无效");
  d1(
    `UPDATE cloud_reviews SET imported_at='${new Date().toISOString()}' WHERE session_id='${id}' AND status='graded' AND imported_at IS NULL`,
  );
  console.log("已标记写入记录：" + id);
  process.exit(0);
}
const markTask = process.argv.indexOf("--mark-task-synced");
if (markTask > 0) {
  const id = (process.argv[markTask + 1] || "").toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(id))
    throw new Error("page_id 无效：应为 32 位十六进制");
  const row = d1(`SELECT page_id FROM task_checks WHERE page_id='${id}'`)[0];
  if (!row) throw new Error("未找到该任务的勾选记录：" + id);
  const now = new Date().toISOString();
  d1(`UPDATE task_checks SET synced_at='${now}' WHERE page_id='${id}'`);
  console.log("已标记任务同步：" + id);
  process.exit(0);
}
if (process.argv.includes("--tasks")) {
  const rows = d1(
    "SELECT page_id,task_id,title,notion,checked_at FROM task_checks WHERE synced_at IS NULL ORDER BY checked_at",
  );
  const taskDir = ".sites-runtime/cloud/tasks";
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(
    path.join(taskDir, "pending.json"),
    JSON.stringify(rows, null, 2),
  );
  if (!rows.length) {
    console.log("没有待写入 Notion 的网页勾选。");
    process.exit(0);
  }
  console.log(`待写入 Notion 的网页勾选 ${rows.length} 项：`);
  for (const r of rows)
    console.log(
      `- ${r.page_id} [${r.task_id || "Notion"}] ${r.title}（${r.notion}，勾选于 ${r.checked_at}）`,
    );
  process.exit(0);
}
// 只入账 admin 结果；owner=personal 是 S-030 之前唯一 admin 账号产生的历史记录（2026-10-09 核对 D1 全部为此），其他或归属不明的不入账。
const rows = d1(
  "SELECT s.id,s.owner,s.created_at,s.updated_at,s.payload,r.graded_at,r.model,r.result FROM cloud_sessions s JOIN cloud_reviews r ON r.session_id=s.id WHERE s.owner IN ('admin','personal') AND r.status='graded' AND r.imported_at IS NULL ORDER BY r.graded_at",
);
if (!rows.length) {
  console.log("没有待入账的网页批改。");
  process.exit(0);
}
fs.mkdirSync(dir, { recursive: true });
const quote = (t) =>
  (t || "（空）")
    .split("\n")
    .map((l) => "  > " + l)
    .join("\n");
for (const row of rows) {
  if (row.owner !== "admin" && row.owner !== "personal") continue;
  const owner =
    row.owner === "personal"
      ? "admin（S-030 前的历史 personal 记录）"
      : "admin";
  const session = projectSession(JSON.parse(row.payload)),
    { items } = projectReview(JSON.parse(row.result));
  const body = items
    .map((i) =>
      i.verdict
        ? [
            `## ${i.id} · ${i.verdict}`,
            `- 模式：${session.mode === "drill" ? "精细追问" : session.mode === "recall" ? "回忆练习" : "旧版练习"}`,
            ...(i.originalQuestion
              ? [`- 对应原题：${i.originalQuestion}`]
              : []),
            `- 所用题干：${i.question}`,
            `- 原始回答：\n${quote(i.answer)}`,
            `- 缺漏：${i.gaps || "无"}；误解：${i.misconceptions || "无"}`,
            `- 正确要点：${i.keyPoints.join("；")}`,
            `- 知识点：${i.knowledgePoint}；实质性错误：${i.substantive ? "是" : "否"}；核心错误：${i.coreError ? "是" : "否"}`,
            i.guidedPractice
              ? "- 引导补练：仅追加原答与补答，不更新 tracker、修订题干、复习日期或错误次数。"
              : `- 下次题干（写入 revision 修订行）：${i.nextStem || "（未生成，按规则自行修订）"}`,
            `- 依据：${i.basis || "—"}${i.uncertain ? `；待核实：${i.uncertain}` : ""}`,
          ].join("\n")
        : `## ${i.id} · ${i.state === "skipped" ? "跳过" : "未回答"}\n- 保持原状态和到期日。`,
    )
    .join("\n\n");
  const md = `# 网页批改待入账 · ${session.label}\n\n练习 ID：${row.id}\n账号归属：${owner}\n作答完成：${row.updated_at}；批改：${row.graded_at}（${row.model}）\n${session.drillFlow === "guided-v1" ? "本轮为引导补练，只追加补练原文和诊断；不更新 tracker、题干、复习日期或错误次数。\n" : ""}入账完成后运行：node scripts/pull-reviews.mjs --mark-imported ${row.id}\n\n${body}\n`;
  fs.writeFileSync(
    path.join(dir, row.id + ".json"),
    JSON.stringify(
      {
        id: row.id,
        owner: row.owner,
        label: session.label,
        createdAt: row.created_at,
        answeredAt: row.updated_at,
        gradedAt: row.graded_at,
        model: row.model,
        mode: session.mode,
        stemVersion: session.stemVersion,
        drillFlow: session.drillFlow,
        items,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(dir, row.id + ".md"), md);
  console.log(md);
}
console.log(`共 ${rows.length} 轮待入账，已保存到 ${dir}/。`);
