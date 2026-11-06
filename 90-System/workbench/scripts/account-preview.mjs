// Isolated, restartable local Worker + D1. No remote APIs, deployments or Secrets.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  legacyAdminExportSql,
  courseReferencesFromIndex,
} from "./account-task-export.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  state = process.env.ACCOUNT_PREVIEW_STATE
    ? path.resolve(process.env.ACCOUNT_PREVIEW_STATE)
    : path.join(app, ".sites-runtime/account-preview");
if (
  process.env.ACCOUNT_PREVIEW_STATE &&
  !state.startsWith(path.join(os.tmpdir(), "unnc-account-preview-"))
)
  throw new Error(
    "Test state must use a dedicated /tmp/unnc-account-preview-* directory",
  );
const args = process.argv.slice(2),
  port = Number(
    args.includes("--port") ? args[args.indexOf("--port") + 1] : 5173,
  );
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Use --port 1024..65535");
fs.mkdirSync(state, { recursive: true, mode: 0o700 });
fs.chmodSync(state, 0o700);
const credentialPath = path.join(state, "credentials.json"),
  pidPath = path.join(state, "pid.json");
if (args.includes("--credentials")) {
  if (!fs.existsSync(credentialPath))
    throw new Error("Start the isolated preview first");
  const saved = JSON.parse(fs.readFileSync(credentialPath, "utf8"));
  console.log(
    JSON.stringify(
      Object.fromEntries(
        ["alice_demo", "bob_demo", "admin", "preview"].map((name) => [
          name,
          saved[name],
        ]),
      ),
      null,
      2,
    ),
  );
  process.exit(0);
}
if (args.includes("--stop")) {
  if (fs.existsSync(pidPath)) {
    const { pid } = JSON.parse(fs.readFileSync(pidPath, "utf8"));
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    fs.rmSync(pidPath);
  }
  console.log("Isolated account preview stopped. Synthetic D1 is retained.");
  process.exit(0);
}
if (fs.existsSync(pidPath)) {
  const { pid } = JSON.parse(fs.readFileSync(pidPath, "utf8"));
  try {
    process.kill(pid, 0);
    throw new Error("Preview is already running; use --stop first");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  fs.rmSync(pidPath);
}
const env = { ...process.env };
for (const name of Object.keys(env))
  if (/TOKEN|SECRET|PASSWORD|API_KEY|CLOUDFLARE_ACCOUNT/i.test(name))
    delete env[name];
Object.assign(env, {
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_WRITE_LOGS: "false",
  CLOUDFLARE_CF_FETCH_ENABLED: "false",
  WRANGLER_LOG_PATH: path.join(state, "logs"),
  XDG_CONFIG_HOME: path.join(state, "tool-config"),
  WRANGLER_REGISTRY_PATH: path.join(state, "registry"),
  MINIFLARE_REGISTRY_PATH: path.join(state, "miniflare"),
});
const studyRoot = path.join(state, "empty-study-root");
fs.mkdirSync(studyRoot, { recursive: true });
if (
  args.includes("--build") ||
  !fs.existsSync(path.join(app, "dist/server/index.js"))
) {
  const build = spawnSync("npm", ["run", "build"], {
    cwd: app,
    env: { ...env, STUDY_ROOT: studyRoot, CLOUDFLARE_DEPLOY: "1" },
    stdio: "inherit",
  });
  if (build.status !== 0) process.exit(build.status || 1);
}
const credentials = fs.existsSync(credentialPath)
  ? JSON.parse(fs.readFileSync(credentialPath, "utf8"))
  : {
      alice_demo: crypto.randomBytes(18).toString("base64url"),
      bob_demo: crypto.randomBytes(18).toString("base64url"),
      admin: crypto.randomBytes(18).toString("base64url"),
      preview: crypto.randomBytes(18).toString("base64url"),
      legacySessionKey: crypto.randomBytes(32).toString("hex"),
    };
credentials.registrationPassword ??= crypto
  .randomBytes(18)
  .toString("base64url");
fs.writeFileSync(credentialPath, JSON.stringify(credentials, null, 2) + "\n", {
  mode: 0o600,
});
fs.chmodSync(credentialPath, 0o600);
const assets = path.join(state, "assets");
fs.rmSync(assets, { recursive: true, force: true });
fs.cpSync(path.join(app, "dist/client"), assets, {
  recursive: true,
  filter: (source) => !source.includes(path.sep + "__private"),
});
const serverRoot = path.join(state, "worker");
fs.rmSync(serverRoot, { recursive: true, force: true });
fs.cpSync(path.join(app, "dist/server"), serverRoot, { recursive: true });
const config = JSON.parse(
  fs.readFileSync(path.join(app, "dist/server/wrangler.json"), "utf8"),
);
// This older account preview intentionally retains read-only business routes.
// Verify its synthetic native accounts through the built Worker's real auth
// before adapting the newer frontend's identity check; never grant capabilities
// or assemble the production Stage 2 runtime here.
const previewEntry = path.join(serverRoot, "account-preview-entry.mjs");
const emailTest = process.env.ACCOUNT_PREVIEW_EMAIL_TEST === "1";
if (emailTest) {
  if (!process.env.ACCOUNT_PREVIEW_STATE)
    throw new Error("Synthetic mail requires a dedicated isolated test state");
  const require = createRequire(import.meta.url);
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  await build({
    stdin: {
      contents: `import { cloudRequest } from './cloud/handler.ts';
import { installLocalEmailMock } from './cloud/local-email-mock.ts';
const mail=[]; installLocalEmailMock(async message => { mail.push(message); });
export async function fixtureAuth(request, env, ctx) {
  const url = new URL(request.url);
  if (url.hostname !== 'localhost' || env.ACCOUNT_PREVIEW !== 'isolated-local') return null;
  if (url.pathname === '/__synthetic_mail' && request.method === 'GET') return Response.json(mail, {headers:{'Cache-Control':'no-store'}});
  if (!['/auth/register', '/auth/registration-verification'].includes(url.pathname)) return null;
  return cloudRequest(request, env, p => ctx.waitUntil(p));
}`,
      resolveDir: app,
      sourcefile: "preview-auth-test.mjs",
    },
    outfile: path.join(serverRoot, "preview-auth-test.mjs"),
    bundle: true,
    platform: "neutral",
    format: "esm",
    mainFields: ["module", "main"],
    external: ["cloudflare:workers", "node:*"],
    logLevel: "silent",
  });
}
fs.writeFileSync(
  previewEntry,
  `import builtWorker from ${JSON.stringify("./" + path.basename(config.main || "index.js"))};
${emailTest ? 'import { fixtureAuth } from "./preview-auth-test.mjs";' : ""}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export default {
  ...builtWorker,
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const builtEnv = ${emailTest ? "{...env, EMAIL_VERIFICATION_PREVIEW: undefined, EMAIL_CODE_SECRET: undefined}" : "env"};
    ${emailTest ? "const authResponse = await fixtureAuth(request, env, ctx); if (authResponse) { authResponse.headers.set('X-Workbench-Version', 'synthetic-preview'); return authResponse; }" : ""}
    if (env.ACCOUNT_PREVIEW === "isolated-local" &&
        url.origin === env.ACCOUNT_PREVIEW_HTTP_ORIGIN &&
        request.method === "GET" && url.pathname === "/api/local/v2/me") {
      const response = await builtWorker.fetch(new Request(new URL("/auth/me", url), request), builtEnv, ctx);
      if (!response.ok) return response;
      const {account} = await response.json();
      const headers = new Headers(response.headers);
      headers.set("Content-Type", "application/json;charset=utf-8");
      headers.set("Cache-Control", "private, no-store");
      headers.set("Vary", "Cookie");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Stage2-Model-Mode", "disabled");
      if (account?.role !== "user" || typeof account.id !== "string" ||
          !uuid.test(account.id) || typeof account.username !== "string" ||
          !account.username || account.username.length > 32) {
        return new Response(JSON.stringify({error:{code:"FORBIDDEN",retryable:false}}), {status:403,headers});
      }
      return new Response(JSON.stringify({
        contractVersion:"unnc-stage2-v1",kind:"account",accountId:account.id,
        dataOwner:account.id,username:account.username,role:"user",capabilities:[],
        grantRevision:"isolated-local-readonly-v1"
      }), {headers});
    }
    return builtWorker.fetch(request, builtEnv, ctx);
  }
};
`,
);
for (const key of ["account_id", "routes", "triggers", "keep_vars", "services"])
  delete config[key];
Object.assign(config, {
  name: "unnc-accounts-isolated-local",
  main: previewEntry,
  workers_dev: false,
  preview_urls: false,
  assets: { binding: "ASSETS", run_worker_first: true, directory: assets },
  d1_databases: [
    {
      binding: "DB",
      database_name: "synthetic-account-preview",
      database_id: "00000000-0000-4000-8000-000000000099",
    },
  ],
  vars: {
    REGISTRATION_PASSWORD_HASH: crypto
      .createHash("sha256")
      .update(credentials.registrationPassword)
      .digest("hex"),
    ACCOUNT_PREVIEW: "isolated-local",
    ACCOUNT_PREVIEW_HTTP_ORIGIN: "http://localhost:" + port,
    ...(emailTest
      ? {
          EMAIL_VERIFICATION_PREVIEW: "isolated-local",
          EMAIL_CODE_SECRET: "synthetic-preview-mail-test-key-not-production",
        }
      : {}),
    LOGIN_PASSWORD_HASH: crypto
      .createHash("sha256")
      .update(credentials.admin)
      .digest("hex"),
    PREVIEW_PASSWORD_HASH: crypto
      .createHash("sha256")
      .update(credentials.preview)
      .digest("hex"),
    SESSION_SECRET: credentials.legacySessionKey,
  },
});
const configPath = path.join(state, "wrangler.json"),
  persist = path.join(state, "state");
fs.writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
fs.chmodSync(configPath, 0o600);
const quote = (s) => "'" + s.replaceAll("'", "''") + "'";
const empty = {
  today: "",
  end: "",
  week: "未登记",
  readAt: "",
  project: "合成账号空间",
  storageMode: "cloud",
  courses: [],
  questions: [],
  tasks: [],
  sessions: [],
  feedback: [],
  recordings: null,
  cloudSync: null,
  sync: {
    notionReadAt: null,
    notionComplete: true,
    notionTotal: 0,
    localAlignedAt: null,
    recordingsCheckedAt: null,
    liveConfigured: false,
    differences: 0,
  },
};
let sql =
  fs.readFileSync(path.join(app, "cloud/schema.sql"), "utf8") +
  "\n" +
  fs.readFileSync(
    path.join(app, "cloud/migrations/0002-isolated-account-preview.sql"),
    "utf8",
  ) +
  "\n" +
  fs.readFileSync(
    path.join(app, "cloud/migrations/0003-owner-task-content.sql"),
    "utf8",
  ) +
  "\n" +
  fs.readFileSync(
    path.join(app, "cloud/migrations/0004-student-email.sql"),
    "utf8",
  ) +
  "\n" +
  fs.readFileSync(
    path.join(app, "cloud/migrations/0005-password-reset.sql"),
    "utf8",
  ) +
  "\nCREATE TABLE IF NOT EXISTS verified_account_emails (user_id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE UNIQUE, revision TEXT NOT NULL UNIQUE, verified_at INTEGER NOT NULL);\n";
if (emailTest) {
  const emailTables = fs
    .readFileSync(
      path.join(app, "cloud/migrations/0016-email-verification.sql"),
      "utf8",
    )
    .split("CREATE TRIGGER ")[0]
    .replace(
      "CREATE TABLE verified_account_emails",
      "CREATE TABLE IF NOT EXISTS verified_account_emails",
    );
  sql +=
    "\n" +
    emailTables +
    "\n" +
    fs.readFileSync(
      path.join(
        app,
        "cloud/migrations/0019-registration-email-verification.sql",
      ),
      "utf8",
    );
}
const ownerIds = {
  alice_demo: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  bob_demo: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
const specs = [
  {
    username: "alice_demo",
    id: "MATH",
    name: "演示数学",
    topic: "函数与变化率",
    marker: "ALICE_ONLY_SYNTHETIC",
    number: 1,
  },
  {
    username: "bob_demo",
    id: "ECON",
    name: "演示经济学",
    topic: "机会成本与选择",
    marker: "BOB_ONLY_SYNTHETIC",
    number: 2,
  },
];
const taskIds = [
    "33333333333343338333333333333331",
    "33333333333343338333333333333332",
    "33333333333343338333333333333333",
  ],
  taskReadAt = new Date().toISOString(),
  dayInBeijing = (date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
function syntheticTasks(marker, course) {
  return taskIds.map((pageId, index) => ({
    id: "DEMO-T" + (index + 1),
    pageId,
    title: marker + " · " + ["完整任务", "部分任务", "未同步任务"][index],
    type: "合成预览",
    due: dayInBeijing(new Date(Date.now() + (index + 1) * 86400000)) + " 18:00",
    next: marker + " · 任务快照摘要；不能代替完整正文。",
    notion: "https://www.notion.so/" + pageId,
    course,
    courses: [course],
    optional: false,
    completed: false,
    verified: true,
    overdue: false,
    withinWeek: true,
    changed: false,
    editedAt: taskReadAt,
  }));
}
const rich = (content) => [
  { type: "text", text: { content }, plain_text: content, annotations: {} },
];
function syntheticBodies(owner, marker) {
  const complete = {
    format: "notion-blocks-v1",
    complete: true,
    hasMore: false,
    unknownBlockCount: 0,
    blocks: [
      {
        type: "heading_1",
        heading_1: { rich_text: rich(marker + " · 合成任务正文") },
      },
      {
        type: "paragraph",
        paragraph: {
          rich_text: [
            {
              type: "text",
              text: { content: "完整正文只属于 " + marker },
              annotations: { bold: true },
            },
            ...rich("。这是合成测试内容，不来自真实 Notion。"),
          ],
        },
      },
      {
        type: "bulleted_list_item",
        has_children: true,
        bulleted_list_item: { rich_text: rich("准备阅读材料") },
        children: [
          {
            type: "numbered_list_item",
            numbered_list_item: { rich_text: rich("记录一个问题") },
          },
        ],
      },
      {
        type: "to_do",
        to_do: { checked: true, rich_text: rich("只读勾选项") },
      },
      {
        type: "quote",
        quote: { rich_text: rich("在同一页面阅读、确认来源和返回。") },
      },
      { type: "callout", callout: { rich_text: rich("来源为隔离合成示例。") } },
      {
        type: "code",
        code: {
          language: "javascript",
          rich_text: rich("<script>window.syntheticOnly = true</script>"),
        },
      },
      { type: "divider", divider: {} },
      {
        type: "paragraph",
        paragraph: {
          rich_text: [
            {
              type: "text",
              text: {
                content: "安全来源链接",
                link: { url: "https://www.notion.so/" + taskIds[0] },
              },
              annotations: { italic: true },
            },
          ],
        },
      },
    ],
  };
  const partial = {
    format: "notion-blocks-v1",
    complete: false,
    hasMore: true,
    unknownBlockCount: 1,
    blocks: [
      {
        type: "paragraph",
        paragraph: { rich_text: rich(marker + " · 部分正文仍能阅读。") },
      },
      {
        type: "paragraph",
        has_children: true,
        paragraph: { rich_text: rich("子内容尚未同步。") },
      },
      {
        type: "image",
        image: {
          type: "external",
          external: { url: "https://example.invalid/private-image" },
        },
      },
    ],
  };
  for (const [index, payload] of [
    [0, complete],
    [1, partial],
  ])
    sql += `\nINSERT INTO account_task_content(owner_id,task_key,read_at,edited_at,payload) VALUES(${quote(owner)},${quote(taskIds[index])},${quote(taskReadAt)},${quote(taskReadAt)},${quote(JSON.stringify(payload))}) ON CONFLICT(owner_id,task_key) DO NOTHING;`;
}
function makePdf(label) {
  const text = `BT /F1 18 Tf 36 120 Td (${label}) Tj ET`,
    objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
      `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((o, n) => {
    offsets.push(pdf.length);
    pdf += `${n + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n`;
  offsets
    .slice(1)
    .forEach((o) => (pdf += `${String(o).padStart(10, "0")} 00000 n \n`));
  return Buffer.from(
    pdf + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`,
  );
}
for (const spec of specs) {
  const userId = ownerIds[spec.username],
    salt = crypto.randomBytes(16),
    hash =
      "$scrypt$32768$8$3$" +
      salt.toString("hex") +
      "$" +
      bytesToHex(
        await scryptAsync(credentials[spec.username], salt, {
          N: 32768,
          r: 8,
          p: 3,
          dkLen: 32,
          maxmem: 40 * 1024 * 1024,
        }),
      );
  const dir = "synthetic/" + spec.id,
    md = Buffer.from(
      `# ${spec.name} · ${spec.topic}\n\n这是一份合成预览资料，不来自任何真实用户的课程。\n\n- 仅属于 ${spec.username} 的课程空间。\n- 内容标记：${spec.marker}\n- 本次未开放练习提交与外部同步。\n`,
    ),
    pdf = makePdf(spec.marker);
  const files = [
    {
      path: dir + "/Week01/revision.md",
      name: "revision.md",
      week: "Week01",
      size: md.length,
    },
    {
      path: dir + "/Week01/week01-lecture-01-demo.pdf",
      name: "week01-lecture-01-demo.pdf",
      week: "Week01",
      size: pdf.length,
    },
  ];
  const tasks = syntheticTasks(spec.marker, spec.id),
    data = {
      ...empty,
      today: dayInBeijing(new Date()),
      end: dayInBeijing(new Date(Date.now() + 7 * 86400000)),
      readAt: taskReadAt,
      tasks,
      courses: [
        {
          id: spec.id,
          name: spec.name,
          code: "DEMO",
          semester: "1",
          dir,
          notion: null,
          files,
          questions: 1,
          due: 0,
        },
      ],
      questions: [
        {
          id: spec.id + "-W01-RQ01",
          course: spec.id,
          week: "Week01",
          short: spec.topic,
          question: "合成题目：解释 " + spec.topic,
          streak: 0,
          last: "",
          next: "2099-01-01",
          active: true,
          due: false,
        },
      ],
    };
  const syntheticEmail = spec.username + "@example.invalid";
  sql += `\nINSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(${quote(userId)},${quote(spec.username)},${quote(hash)},'user',${Date.now()},${quote(syntheticEmail)}) ON CONFLICT(id) DO UPDATE SET student_email=excluded.student_email;\nINSERT INTO verified_account_emails(user_id,email,revision,verified_at) VALUES(${quote(userId)},${quote(syntheticEmail)},${quote("synthetic-email-" + spec.username)},${Date.now()}) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email;\nINSERT INTO user_workbench_snapshots(user_id,payload) VALUES(${quote(userId)},${quote(JSON.stringify(data))}) ON CONFLICT(user_id) DO NOTHING;`;
  for (let i = 0; i < files.length; i++)
    sql += `\nINSERT INTO user_files(user_id,path,content_base64,content_type) VALUES(${quote(userId)},${quote(files[i].path)},${quote((i ? pdf : md).toString("base64"))},${quote(i ? "application/pdf" : "text/markdown;charset=utf-8")}) ON CONFLICT(user_id,path) DO NOTHING;`;
  // Only the two fixed synthetic demo spaces gain demonstration tasks on restart.
  // Newly registered accounts never receive this seed or another user's metadata.
  sql += `\nUPDATE user_workbench_snapshots SET payload=json_set(payload,'$.tasks',json(${quote(JSON.stringify(tasks))}),'$.today',${quote(data.today)},'$.end',${quote(data.end)},'$.readAt',${quote(taskReadAt)}) WHERE user_id=${quote(userId)};`;
  syntheticBodies(userId, spec.marker);
}
// Existing exercises are synthetic read-only examples, with identical question
// IDs across owners and cross-course rounds to exercise every history reader.
const historyAt = "2026-10-10T12:00:00.000Z";
for (const [username, prefix, course, other, marker] of [
  ["alice_demo", "1", "MATH", "ECON", "ALICE_ONLY_SYNTHETIC"],
  ["bob_demo", "2", "ECON", "MATH", "BOB_ONLY_SYNTHETIC"],
]) {
  for (let n = 1; n <= 3; n++) {
    const id = `${prefix}0000000-0000-4000-8000-00000000000${n}`,
      mode = n === 2 ? "drill" : "recall",
      at = n === 2 ? "2026-10-09T12:00:00.000Z" : historyAt;
    const first = {
      id: "SHARED-RQ01",
      course,
      week: n === 2 ? "Week02" : "Week01",
      question: marker + " · 合成历史题",
      originalQuestion: "合成原题",
      answer: marker + " · 私有原始回答",
      state: "answered",
    };
    const items =
      n === 2
        ? [
            { ...first, subIndex: 1, subTotal: 2 },
            {
              ...first,
              subIndex: 2,
              subTotal: 2,
              answer: marker + " · 第二小问回答",
            },
          ]
        : n === 1
          ? [
              first,
              {
                ...first,
                id: "CROSS-RQ02",
                course: other,
                question: marker + " · 跨课程题",
                answer: marker + " · 跨课程私有回答",
              },
            ]
          : [first];
    const payload = {
      label: marker + " · " + (n === 3 ? "已归档" : "练习 " + n),
      mode,
      index: items.length,
      items,
    };
    sql += `\nINSERT INTO cloud_sessions(id,owner,created_at,updated_at,status,payload) VALUES(${quote(id)},${quote(ownerIds[username])},${quote(at)},${quote(at)},'awaiting-review',${quote(JSON.stringify(payload))}) ON CONFLICT(id) DO NOTHING;`;
    if (n === 1)
      sql += `\nINSERT INTO cloud_reviews(session_id,status,graded_at,result) VALUES(${quote(id)},'graded',${quote(at)},${quote(JSON.stringify({ items: items.map((item) => ({ id: item.id, verdict: "正确", answer: item.answer, knowledgePoint: marker + " · 合成知识点", keyPoints: ["这是合成反馈"], next: "2099-01-01" })) }))}) ON CONFLICT(session_id) DO NOTHING;`;
    if (n === 3)
      sql += `\nINSERT INTO practice_archives(session_id,archived_at,version,op_id) VALUES(${quote(id)},${quote(at)},${quote(at)},${quote(id)}) ON CONFLICT(session_id) DO NOTHING;`;
  }
}
// A distinct synthetic admin snapshot exercises legacy compatibility only.
const adminTasks = syntheticTasks("ADMIN_ONLY_SYNTHETIC", "ADMIN"),
  adminData = {
    ...empty,
    today: dayInBeijing(new Date()),
    end: dayInBeijing(new Date(Date.now() + 7 * 86400000)),
    readAt: taskReadAt,
    tasks: adminTasks,
    courses: [
      {
        id: "ADMIN",
        name: "旧 admin 合成课程",
        code: "DEMO",
        semester: "1",
        dir: "synthetic/admin",
        notion: null,
        files: [],
        questions: 0,
        due: 0,
      },
    ],
    fileAssets: {},
    previewAssets: {},
  };
sql += `\nINSERT INTO workbench_snapshot(id,payload) VALUES('personal',${quote(JSON.stringify(adminData))}) ON CONFLICT(id) DO NOTHING;`;
sql += `\nUPDATE workbench_snapshot SET payload=json_set(payload,'$.tasks',json(${quote(JSON.stringify(adminTasks))}),'$.today',${quote(adminData.today)},'$.end',${quote(adminData.end)},'$.readAt',${quote(taskReadAt)}) WHERE id='personal' AND json_extract(payload,'$.courses[0].id')='ADMIN' AND COALESCE(json_extract(payload,'$.privateAdminTaskExport'),0)=0;`;
syntheticBodies("legacy:admin", "ADMIN_ONLY_SYNTHETIC");
if (args.includes("--admin-export")) {
  const input = args[args.indexOf("--admin-export") + 1];
  if (!input) throw new Error("Provide a private local export file");
  const exportPath = fs.realpathSync(input),
    repoRoot = path.resolve(app, "../..");
  if (
    (exportPath.startsWith(repoRoot + path.sep) &&
      !exportPath.startsWith(state + path.sep)) ||
    fs.statSync(exportPath).size > 8 * 1024 * 1024
  )
    throw new Error(
      "Private body exports must remain outside tracked repository paths and below 8 MiB",
    );
  const metadata = {
    ...JSON.parse(
      fs.readFileSync(path.join(app, "data/notion-snapshot.json"), "utf8"),
    ),
    courses: courseReferencesFromIndex(
      fs.readFileSync(path.join(repoRoot, "90-System/courses.md"), "utf8"),
    ),
  };
  const imported = legacyAdminExportSql(
    JSON.parse(fs.readFileSync(exportPath, "utf8")),
    metadata,
  );
  sql += imported.sql;
  console.log(
    "Private local legacy-admin body export: " +
      imported.count +
      " pages. Other accounts remain synthetic or empty.",
  );
}
const seedPath = path.join(state, "seed.sql");
fs.writeFileSync(seedPath, sql, { mode: 0o600 });
const seed = spawnSync(
  process.execPath,
  [
    path.join(app, "node_modules/wrangler/bin/wrangler.js"),
    "d1",
    "execute",
    "DB",
    "--local",
    "--config",
    configPath,
    "--persist-to",
    persist,
    "--file",
    seedPath,
  ],
  { cwd: state, env, encoding: "utf8" },
);
fs.rmSync(seedPath);
if (seed.status !== 0)
  throw new Error("Isolated local D1 initialization failed: " + seed.stderr);
console.log(
  "Only isolated synthetic Worker/D1; no Cloudflare Secrets, remote D1 or deployment.",
);
console.log("Preview: http://localhost:" + port + "/auth/login");
console.log(
  "Synthetic accounts: alice_demo (数学), bob_demo (经济学). Fresh registrations are empty.",
);
console.log(
  "Local-only credentials: npm run preview:accounts -- --credentials",
);
const log = fs.openSync(path.join(state, "worker.log"), "a", 0o600);
const child = spawn(
  process.execPath,
  [
    path.join(app, "tests/browser/worker-runtime.mjs"),
    configPath,
    persist,
    String(port),
  ],
  { cwd: state, env, stdio: ["ignore", log, log] },
);
fs.writeFileSync(pidPath, JSON.stringify({ pid: child.pid, port }), {
  mode: 0o600,
});
const stop = () => child.kill("SIGTERM");
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
child.on("exit", (code) => {
  fs.closeSync(log);
  try {
    if (JSON.parse(fs.readFileSync(pidPath, "utf8")).pid === child.pid)
      fs.rmSync(pidPath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  process.exit(code || 0);
});
const deadline = Date.now() + 30000;
let ready = false;
while (Date.now() < deadline) {
  if (child.exitCode !== null) break;
  try {
    const r = await fetch("http://localhost:" + port + "/auth/login", {
        signal: AbortSignal.timeout(1500),
      }),
      html = await r.text();
    if (
      r.status === 200 &&
      r.headers.get("X-Workbench-Version") &&
      html.includes("未发布的隔离预览")
    ) {
      ready = true;
      console.log("ISOLATED_ACCOUNT_PREVIEW_READY");
      break;
    }
  } catch {}
  await new Promise((r) => setTimeout(r, 250));
}
if (!ready) {
  child.kill("SIGTERM");
  throw new Error(
    "Isolated preview failed readiness; inspect " +
      path.join(state, "worker.log"),
  );
}
