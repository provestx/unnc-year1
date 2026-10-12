import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { assertLocalStudyWebsiteImportAllowed } from "./local-study-website-policy.mjs";
import { collectPreviewMaterials } from "../build/preview-materials.mjs";
import { snapshotSeed } from "../build/snapshot-seed.mjs";
if (process.argv[1] === fileURLToPath(import.meta.url))
  assertLocalStudyWebsiteImportAllowed();
const { getData } = await import("../build/local-workbench.mjs");
const app = process.cwd(),
  root = path.resolve(process.env.STUDY_ROOT || path.join(app, "../..")),
  state = path.join(app, ".sites-runtime/cloud");
const types = {
  ".md": "text/plain;charset=utf-8",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
// Reads the study directory into the cloud payload; nothing is written here.
export function collect() {
  const data = getData(),
    fileAssets = {},
    contents = {},
    files = data.courses.flatMap((c) => c.files);
  let bytes = 0;
  for (const file of files) {
    const source = fs.realpathSync(path.join(root, file.path));
    if (
      !source.startsWith(root + "/") ||
      !/^(10-Semester-1|11-Semester-2)\//.test(file.path)
    )
      throw new Error("资料路径无效");
    if (file.size > 25 * 1024 * 1024)
      throw new Error("资料超过云端单文件限制：" + file.name);
    const content = fs.readFileSync(source),
      id = crypto.createHash("sha256").update(content).digest("hex"),
      ext = path.extname(file.name).toLowerCase(),
      url = "/__private/files/" + id + ext;
    fileAssets[file.path] = {
      url,
      type: types[ext] || "application/octet-stream",
    };
    contents[url] = content;
    bytes += content.length;
  }
  const weekRanges = [
    ...fs
      .readFileSync(path.join(root, "90-System/academic-calendar.md"), "utf8")
      .matchAll(
        /^\| (Week \d+) \| (\d{4}-\d{2}-\d{2}) – (\d{4}-\d{2}-\d{2}) \|/gm,
      ),
  ].map((m) => ({ week: m[1], start: m[2], end: m[3] }));
  data.sessions = [];
  data.project = "云端资料库";
  data.storageMode = "cloud";
  data.importedAt = new Date().toISOString();
  const manifest = JSON.parse(
    fs.readFileSync(path.join(app, "data/preview-materials.json"), "utf8"),
  );
  const previewAssets = collectPreviewMaterials({
    app,
    files,
    fileAssets,
    contents,
    manifest,
  });
  return {
    data,
    files,
    fileAssets,
    previewAssets,
    contents,
    bytes,
    weekRanges,
  };
}
// Points the built wrangler.json at the personal Worker, D1 and domain.
export function patchConfig() {
  const config = JSON.parse(
    fs.readFileSync("dist/server/wrangler.json", "utf8"),
  );
  config.account_id = "b47e61f0f5f8d4c78c85f941a07ffa50";
  config.name = "unncstudy-workbench";
  config.assets = {
    ...config.assets,
    binding: "ASSETS",
    run_worker_first: true,
  };
  config.workers_dev = false;
  config.preview_urls = false;
  config.keep_vars = true;
  config.vars = { ...config.vars, ACCOUNTS_ENABLED: "true" };
  delete config.vars.ACCOUNT_PREVIEW;
  delete config.vars.ACCOUNT_PREVIEW_HTTP_ORIGIN;
  const settings = fs.existsSync("data/cloud-settings.json")
    ? JSON.parse(fs.readFileSync("data/cloud-settings.json", "utf8"))
    : {};
  if (!settings.domain || !settings.database_id)
    throw new Error(
      "缺少 data/cloud-settings.json 中的 domain 或 database_id，已停止，避免发布后丢失自定义域名或数据库绑定。",
    );
  config.routes = [{ pattern: settings.domain, custom_domain: true }];
  // Deterministic 22:30 Beijing reconciliation, with 22:50/23:10 lease-contention retries; returns without API calls until the approved Notion connection is enabled.
  config.triggers = {
    ...config.triggers,
    crons: [
      ...new Set([
        ...(config.triggers?.crons || []),
        "30,50 14 * * *",
        "10 15 * * *",
      ]),
    ],
  };
  fs.writeFileSync(
    "dist/server/wrangler.json",
    JSON.stringify(config, null, 2),
  );
}
export function prepare() {
  assertLocalStudyWebsiteImportAllowed();
  fs.mkdirSync(state, { recursive: true });
  const {
    data,
    files,
    fileAssets,
    previewAssets,
    contents,
    bytes,
    weekRanges,
  } = collect();
  for (const [url, content] of Object.entries(contents)) {
    const target = path.join(app, "dist/client", url);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  const payload = JSON.stringify({
    ...data,
    fileAssets,
    previewAssets,
    weekRanges,
  });
  const sql = snapshotSeed(
    payload,
    fs.readFileSync("cloud/schema.sql", "utf8"),
  );
  fs.writeFileSync(path.join(state, "seed.sql"), sql);
  fs.writeFileSync(path.join(state, "snapshot.json"), payload);
  fs.writeFileSync(
    path.join(state, "upload-review.md"),
    `# 云端发布内容\n\n目标：用户自己的 Cloudflare 账户与 unncstudy.online。\n\n${files.length} 份课程资料，${(bytes / 1024 / 1024).toFixed(1)} MB；课程、任务、回忆题及反馈状态快照。\n\n资料通过个人密码登录读取；不上传 .env、凭据、原项目系统日志或系统规则，不导入功能测试回答。\n\n${files.map((f) => "- " + f.path).join("\n")}\n`,
  );
  patchConfig();
  console.log(
    `云端发布包已准备：${files.length} 份资料，${(bytes / 1024 / 1024).toFixed(1)} MB；仅保存在本机，尚未上传。`,
  );
}
if (process.argv[1] === fileURLToPath(import.meta.url)) prepare();
