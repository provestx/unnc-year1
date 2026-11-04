import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { STATIC_FILES } from "../lib/app-routes.mjs";

const directoryName = ".retained-frontend";
const entryName = "retained-assets-entry.mjs";
const format = "unnc-retained-public-assets/v1";
const publicStaticFiles = STATIC_FILES;
const contentTypes = {
  ".js": "text/javascript;charset=utf-8",
  ".mjs": "text/javascript;charset=utf-8",
  ".css": "text/css;charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain;charset=utf-8",
  ".json": "application/json;charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
};
const sha256 = (body) => crypto.createHash("sha256").update(body).digest("hex");

function isPublicAssetPath(url) {
  return (
    publicStaticFiles.includes(url) ||
    (/^\/_next\/static\/[A-Za-z0-9_./~-]+$/.test(url) &&
      !url
        .split("/")
        .some((part) => part.startsWith(".") || part === "__private"))
  );
}

// Only files from this exact public build manifest can bypass the application.
// The retained upstream asset namespace may also contain private files.
export function publicFingerprintedAsset(request, entries) {
  const url = new URL(request.url);
  if (
    url.protocol !== "https:" ||
    !["GET", "HEAD"].includes(request.method) ||
    url.search ||
    request.headers.has("Range")
  )
    return null;
  const entry = entries.get(url.pathname);
  if (
    !entry ||
    !/^\/_next\/static\/(?:chunks|css)\/[A-Za-z0-9_./~-]+\.(?:js|css)$/.test(
      url.pathname,
    ) ||
    !(url.pathname.endsWith(".css")
      ? entry.contentType.startsWith("text/css")
      : entry.contentType.startsWith("text/javascript"))
  )
    return null;
  // Only entries proven by the build manifest (or a matching full digest)
  // receive immutable caching; unversioned public files still revalidate.
  const etag = `"sha256-${entry.sha256}"`;
  const validators = (request.headers.get("If-None-Match") ?? "")
    .split(",")
    .map((v) => v.trim().replace(/^W\//, ""));
  const notModified = validators.includes(etag) || validators.includes("*");
  const headers = {
    "Content-Type": entry.contentType,
    "Cache-Control": entry.immutable
      ? "public, max-age=31536000, immutable"
      : "public, no-cache",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    ...(!notModified
      ? { "Content-Length": String(entry.body.byteLength) }
      : {}),
  };
  return new Response(
    notModified || request.method === "HEAD" ? null : entry.body,
    {
      status: notModified ? 304 : 200,
      headers,
    },
  );
}

// This proxy is passed into the original Worker; its authentication and private
// file handlers still run before any ASSETS.fetch call. Unknown/private paths
// are delegated without changing the request or the upstream binding.
export function createRetainedAssetProxy(upstream, entries) {
  return {
    async fetch(input, init) {
      const pathname = new URL(input instanceof Request ? input.url : input)
        .pathname;
      const entry = isPublicAssetPath(pathname) ? entries.get(pathname) : null;
      if (!entry) return upstream.fetch(input, init);
      const method = new Request(input, init).method;
      if (method !== "GET" && method !== "HEAD")
        return new Response(null, {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      return new Response(method === "HEAD" ? null : entry.body, {
        headers: {
          "Content-Type": entry.contentType,
          "Content-Length": String(entry.body.byteLength),
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  };
}

function checkedFile(root, relative, kind = "file") {
  const resolved = path.resolve(root, relative);
  if (!resolved.startsWith(root + path.sep))
    throw new Error("保留资产路径越出构建目录，停止");
  let current = root;
  for (const part of path.relative(root, resolved).split(path.sep)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink())
      throw new Error("保留资产不接受符号链接，停止：" + relative);
  }
  const stat = fs.lstatSync(resolved);
  if (kind === "file" ? !stat.isFile() : !stat.isDirectory())
    throw new Error("保留资产构建路径类型不正确，停止：" + relative);
  return resolved;
}

function publicAssets(clientDirectory) {
  const assets = [];
  const manifestFile = path.join(clientDirectory, ".vite", "manifest.json");
  const fingerprinted = new Set();
  if (fs.existsSync(manifestFile)) {
    const manifest = JSON.parse(
      fs.readFileSync(
        checkedFile(clientDirectory, ".vite/manifest.json"),
        "utf8",
      ),
    );
    for (const entry of Object.values(manifest)) {
      if (!entry || typeof entry !== "object") continue;
      for (const file of [
        entry.file,
        ...(entry.css || []),
        ...(entry.assets || []),
      ])
        if (
          typeof file === "string" &&
          /^_next\/static\/(?:chunks|css)\/[A-Za-z0-9_./~-]+[.-][A-Za-z0-9_-]{8}\.(?:js|css)$/.test(
            file,
          )
        )
          fingerprinted.add("/" + file);
    }
  }
  function add(relative) {
    const url = "/" + relative.split(path.sep).join("/");
    if (!isPublicAssetPath(url))
      throw new Error("保留资产只接受前端公共白名单，停止：" + url);
    const contentType = contentTypes[path.extname(relative).toLowerCase()];
    if (!contentType) throw new Error("未确认公共资源类型，停止：" + url);
    const body = fs.readFileSync(checkedFile(clientDirectory, relative));
    const digest = sha256(body);
    const fullHash = url.match(/[.-]([a-f0-9]{64})\.(?:js|css)$/i)?.[1];
    const immutable =
      fingerprinted.has(url) || fullHash?.toLowerCase() === digest;
    assets.push({
      url,
      body,
      contentType,
      sha256: digest,
      immutable: !!immutable,
    });
  }
  function walk(relative) {
    const dir = checkedFile(clientDirectory, relative, "directory");
    for (const name of fs.readdirSync(dir).sort()) {
      const child = path.join(relative, name);
      const stat = fs.lstatSync(path.join(clientDirectory, child));
      if (stat.isSymbolicLink())
        throw new Error("保留资产不接受符号链接，停止：" + child);
      if (stat.isDirectory()) walk(child);
      else add(child);
    }
  }
  walk(path.join("_next", "static"));
  for (const url of STATIC_FILES) add(url.slice(1));
  if (
    !assets.some(
      (asset) =>
        asset.url.startsWith("/_next/static/") && asset.url.endsWith(".js"),
    )
  )
    throw new Error("新构建缺少前端 JavaScript，停止");
  return assets.sort((a, b) => a.url.localeCompare(b.url, "en"));
}

// Run after the complete cloud build and patchConfig. No study directory,
// snapshot, database, network or credential is read by this preparation.
export function prepareRetainedAssets(configPath) {
  const absoluteConfig = path.resolve(configPath);
  const serverDirectory = path.dirname(absoluteConfig);
  if (
    fs.lstatSync(serverDirectory).isSymbolicLink() ||
    fs.lstatSync(absoluteConfig).isSymbolicLink()
  )
    throw new Error("保留资产不接受配置符号链接，停止");
  const config = JSON.parse(fs.readFileSync(absoluteConfig, "utf8"));
  const metadata = config.unsafe?.metadata || {};
  const retentionRouting = { run_worker_first: true };
  const ownRoutingMetadata =
    config.main === entryName &&
    JSON.stringify(metadata.assets) ===
      JSON.stringify({ config: retentionRouting });
  if (
    ["bindings", "main_module", "body_part"].some((key) =>
      Object.hasOwn(metadata, key),
    ) ||
    (Object.hasOwn(metadata, "assets") && !ownRoutingMetadata)
  )
    throw new Error("已有上传元数据会覆盖资产保护，停止");
  const generatedDirectory = path.join(serverDirectory, directoryName);
  const summaryPath = path.join(generatedDirectory, "verification.json");
  let previous = null;
  if (fs.existsSync(generatedDirectory)) {
    checkedFile(serverDirectory, directoryName, "directory");
    previous = JSON.parse(
      fs.readFileSync(
        checkedFile(
          serverDirectory,
          path.join(directoryName, "verification.json"),
        ),
        "utf8",
      ),
    );
    if (previous.format !== format)
      throw new Error("生成目录不属于本发布工具，停止");
  }
  const wrapped = config.main === entryName;
  if (wrapped && (!previous || metadata.keep_assets !== true || config.assets))
    throw new Error("保留资产包装状态不完整，停止");
  if (
    !wrapped &&
    (config.assets?.binding !== "ASSETS" ||
      config.assets?.run_worker_first !== true)
  )
    throw new Error("原构建必须启用 ASSETS 和 Worker 前置鉴权，停止");
  const originalMain = wrapped ? previous.originalMain : config.main;
  if (typeof originalMain !== "string" || originalMain === entryName)
    throw new Error("原 Worker 入口无效，停止");
  checkedFile(serverDirectory, originalMain);
  const clientRelative = wrapped
    ? previous.clientRelative
    : config.assets.directory;
  if (typeof clientRelative !== "string")
    throw new Error("缺少公共前端构建目录，停止");
  const clientDirectory = path.resolve(serverDirectory, clientRelative);
  if (
    fs.lstatSync(clientDirectory).isSymbolicLink() ||
    !fs.statSync(clientDirectory).isDirectory()
  )
    throw new Error("公共前端构建目录无效，停止");
  const assets = publicAssets(clientDirectory);
  const existingBindings = config.unsafe?.bindings || [];
  if (
    existingBindings.some(
      (binding) =>
        binding.name === "ASSETS" &&
        !["assets", "inherit"].includes(binding.type),
    )
  )
    throw new Error("既有 ASSETS 绑定类型冲突，停止");
  const manifest = assets.map(({ url, body, contentType, sha256: hash }) => ({
    url,
    bytes: body.length,
    contentType,
    sha256: hash,
  }));
  const summary = {
    format,
    originalMain,
    clientRelative: path.relative(serverDirectory, clientDirectory),
    keepAssets: true,
    assetsUpload: false,
    retentionRouting,
    noAssetUploadJWT: true,
    publicAssetCount: assets.length,
    publicBytes: assets.reduce((bytes, asset) => bytes + asset.body.length, 0),
    publicManifestSha256: sha256(JSON.stringify(manifest)),
    publicAssets: manifest,
  };
  const imports = assets
    .map(
      (_asset, index) =>
        `import asset${index} from "./${index}.frontend-data";`,
    )
    .join("\n");
  const entries = assets
    .map(
      ({ url, contentType, sha256: digest, immutable }, index) =>
        `[${JSON.stringify(url)}, {body: asset${index}, contentType: ${JSON.stringify(contentType)}, sha256: ${JSON.stringify(digest)}, immutable: ${immutable}}]`,
    )
    .join(",\n");
  const runtime = `${imports}\nconst publicStaticFiles = ${JSON.stringify(STATIC_FILES)};\n${isPublicAssetPath.toString()}\nexport ${publicFingerprintedAsset.toString()}\nexport const frontendAssets = new Map([${entries}]);\nexport ${createRetainedAssetProxy.toString()}\n`;
  const originalImport =
    "./" +
    path
      .relative(serverDirectory, path.resolve(serverDirectory, originalMain))
      .split(path.sep)
      .join("/");
  const wrapper = `// Retain production ASSETS; serve only this build's public frontend modules.\nimport worker from ${JSON.stringify(originalImport)};\nexport * from ${JSON.stringify(originalImport)};\nimport {createRetainedAssetProxy, publicFingerprintedAsset, frontendAssets} from "./${directoryName}/runtime.mjs";\nexport default {...worker, fetch(request, env, ctx) {\n  return publicFingerprintedAsset(request, frontendAssets) ?? worker.fetch(request, {...env, ASSETS: createRetainedAssetProxy(env.ASSETS, frontendAssets)}, ctx);\n}};\n`;
  // All input checks complete before writing generated build output/config.
  if (previous) fs.rmSync(generatedDirectory, { recursive: true });
  fs.mkdirSync(generatedDirectory);
  assets.forEach(({ body }, index) =>
    fs.writeFileSync(
      path.join(generatedDirectory, `${index}.frontend-data`),
      body,
    ),
  );
  fs.writeFileSync(path.join(generatedDirectory, "runtime.mjs"), runtime);
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n");
  fs.writeFileSync(path.join(serverDirectory, entryName), wrapper);
  delete config.assets;
  config.main = entryName;
  config.rules = [
    {
      type: "Data",
      globs: [`${directoryName}/*.frontend-data`],
      fallthrough: true,
    },
    ...(config.rules || []).filter(
      (rule) =>
        !rule.globs?.some(
          (glob) =>
            glob === `${directoryName}/*.frontend-data` ||
            glob === `${directoryName}/*.bin`,
        ),
    ),
  ];
  config.unsafe = {
    ...config.unsafe,
    bindings: [
      ...existingBindings.filter((binding) => binding.name !== "ASSETS"),
      { name: "ASSETS", type: "assets" },
    ],
    metadata: {
      ...metadata,
      keep_assets: true,
      assets: { config: retentionRouting },
    },
  };
  fs.writeFileSync(absoluteConfig, JSON.stringify(config, null, 2) + "\n");
  return summary;
}
