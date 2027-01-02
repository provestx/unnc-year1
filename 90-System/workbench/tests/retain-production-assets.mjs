import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { Miniflare, kCurrentWorker } from "miniflare";
import {
  createRetainedAssetProxy,
  prepareRetainedAssets,
} from "../scripts/retain-production-assets.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-retain-assets-test-"),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const server = path.join(root, "server");
  const client = path.join(root, "client");
  fs.mkdirSync(path.join(client, "_next/static/chunks"), { recursive: true });
  fs.mkdirSync(server);
  fs.writeFileSync(
    path.join(server, "index.js"),
    "export const RoutineFire = class {}; export default {scheduled(){}, fetch(){}};",
  );
  const files = {
    "_next/static/chunks/page.js": Buffer.from([0, 255, 128, 65]),
    "_next/static/app.css": Buffer.from("body{color:red}"),
    "favicon.svg": Buffer.from("<svg/>"),
    "pdf.worker.min.mjs": Buffer.from("export default 1"),
    "pdfjs-LICENSE.txt": Buffer.from("synthetic license"),
    "private-secret.txt": Buffer.from("must never ship"),
  };
  for (const [name, body] of Object.entries(files))
    fs.writeFileSync(path.join(client, name), body);
  fs.mkdirSync(path.join(client, "__private/files"), { recursive: true });
  fs.writeFileSync(
    path.join(client, "__private/files/study.md"),
    "synthetic private material",
  );
  const config = {
    main: "index.js",
    no_bundle: true,
    rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
    assets: {
      directory: "../client",
      binding: "ASSETS",
      run_worker_first: true,
    },
    d1_databases: [{ binding: "DB", database_id: "synthetic-db" }],
    durable_objects: {
      bindings: [{ name: "ROUTINE_FIRE", class_name: "RoutineFire" }],
    },
    routes: [{ pattern: "example.invalid", custom_domain: true }],
    triggers: { crons: ["30 14 * * *"] },
    keep_vars: true,
    vars: { ACCOUNTS_ENABLED: "true", SYNTHETIC_SECRET: "never-in-summary" },
  };
  const configPath = path.join(server, "wrangler.json");
  fs.writeFileSync(configPath, JSON.stringify(config));
  return { root, server, client, configPath, config, files };
}

test("preparation retains the complete remote assets and includes only byte-exact public frontend modules", (t) => {
  const f = fixture(t);
  const summary = prepareRetainedAssets(f.configPath);
  const prepared = JSON.parse(fs.readFileSync(f.configPath, "utf8"));
  assert.equal(Object.hasOwn(prepared, "assets"), false);
  assert.equal(prepared.unsafe.metadata.keep_assets, true);
  assert.deepEqual(prepared.unsafe.metadata.assets, {
    config: { run_worker_first: true },
  });
  assert.deepEqual(prepared.unsafe.bindings, [
    { name: "ASSETS", type: "assets" },
  ]);
  for (const key of [
    "d1_databases",
    "durable_objects",
    "routes",
    "triggers",
    "keep_vars",
    "vars",
  ])
    assert.deepEqual(prepared[key], f.config[key]);
  assert.equal(summary.publicAssetCount, 5);
  assert.equal(summary.assetsUpload, false);
  assert.equal(summary.noAssetUploadJWT, true);
  assert.deepEqual(summary.retentionRouting, { run_worker_first: true });
  assert.doesNotMatch(
    JSON.stringify(summary),
    /private|must never|never-in-summary|synthetic-db/,
  );
  summary.publicAssets.forEach((asset, index) => {
    assert.deepEqual(
      fs.readFileSync(
        path.join(f.server, ".retained-frontend", `${index}.frontend-data`),
      ),
      f.files[asset.url.slice(1)],
    );
  });
  assert.match(
    fs.readFileSync(path.join(f.server, prepared.main), "utf8"),
    /export \* from "\.\/index\.js"/,
  );
  assert.equal(
    fs.readFileSync(path.join(f.client, "__private/files/study.md"), "utf8"),
    "synthetic private material",
  );
  assert.deepEqual(prepareRetainedAssets(f.configPath), summary);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.configPath, "utf8")), prepared);
});

test("proxy serves byte-exact GET and bodyless HEAD and delegates private/missing paths untouched", async () => {
  const body = new Uint8Array([0, 255, 128, 65]);
  const delegated = [];
  const upstream = {
    async fetch(request, init) {
      delegated.push({ request, init, self: this });
      return new Response("upstream", { status: 404 });
    },
  };
  const proxy = createRetainedAssetProxy(
    upstream,
    new Map([
      [
        "/_next/static/page.js",
        { body, contentType: "text/javascript;charset=utf-8" },
      ],
      ["/__private/files/study.pdf", { body, contentType: "application/pdf" }],
    ]),
  );
  const get = await proxy.fetch(
    new Request("https://example.invalid/_next/static/page.js?version=1"),
  );
  assert.equal(get.status, 200);
  assert.deepEqual(new Uint8Array(await get.arrayBuffer()), body);
  assert.equal(
    get.headers.get("Content-Type"),
    "text/javascript;charset=utf-8",
  );
  assert.equal(get.headers.get("Content-Length"), "4");
  const head = await proxy.fetch(
    new Request("https://example.invalid/_next/static/page.js", {
      method: "HEAD",
    }),
  );
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("Content-Length"), "4");
  assert.equal(
    (
      await proxy.fetch(
        new Request("https://example.invalid/_next/static/page.js", {
          method: "POST",
        }),
      )
    ).status,
    405,
  );
  for (const pathname of [
    "/__private/files/study.pdf",
    "/__private/preview/public.pdf",
    "/_next/static/missing.js",
  ]) {
    const request = new Request("https://example.invalid" + pathname);
    const init = { headers: { "X-Synthetic": "yes" } };
    assert.equal((await proxy.fetch(request, init)).status, 404);
    assert.equal(delegated.at(-1).request, request);
    assert.equal(delegated.at(-1).init, init);
    assert.equal(delegated.at(-1).self, upstream);
  }
  assert.equal(delegated.length, 3);
});

test("public symlinks, private-looking paths, missing frontend and metadata overrides stop before changing config", (t) => {
  for (const corrupt of [
    (f) =>
      fs.symlinkSync(
        path.join(f.client, "__private/files/study.md"),
        path.join(f.client, "_next/static/chunks/leak.js"),
      ),
    (f) =>
      fs.symlinkSync(
        path.join(f.client, "__private"),
        path.join(f.client, "_next/static/private"),
      ),
    (f) => {
      fs.mkdirSync(path.join(f.client, "_next/static/__private"));
      fs.writeFileSync(
        path.join(f.client, "_next/static/__private/leak.js"),
        "private",
      );
    },
    (f) => fs.rmSync(path.join(f.client, "_next/static/chunks/page.js")),
    (f) => {
      f.config.unsafe = {
        metadata: { assets: { jwt: "synthetic-disallowed" } },
      };
      fs.writeFileSync(f.configPath, JSON.stringify(f.config));
    },
    (f) => {
      f.config.assets.run_worker_first = false;
      fs.writeFileSync(f.configPath, JSON.stringify(f.config));
    },
  ]) {
    const f = fixture(t);
    corrupt(f);
    const before = fs.readFileSync(f.configPath);
    assert.throws(() => prepareRetainedAssets(f.configPath), /停止/);
    assert.deepEqual(fs.readFileSync(f.configPath), before);
    assert.equal(
      fs.existsSync(path.join(f.server, "retained-assets-entry.mjs")),
      false,
    );
  }
});

test("an already prepared build rejects added upload JWT and routing overrides", (t) => {
  for (const assetsMetadata of [
    { config: { run_worker_first: true }, jwt: "synthetic-token" },
    { config: { run_worker_first: false } },
    {
      config: {
        run_worker_first: true,
        not_found_handling: "single-page-application",
      },
    },
  ]) {
    const f = fixture(t);
    prepareRetainedAssets(f.configPath);
    const config = JSON.parse(fs.readFileSync(f.configPath, "utf8"));
    config.unsafe.metadata.assets = assetsMetadata;
    fs.writeFileSync(f.configPath, JSON.stringify(config));
    const before = fs.readFileSync(f.configPath);
    assert.throws(() => prepareRetainedAssets(f.configPath), /覆盖资产保护/);
    assert.deepEqual(fs.readFileSync(f.configPath), before);
  }
});

test("generated Worker keeps authentication, response headers and named exports before delegating original private assets", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(
    path.join(f.server, "index.js"),
    `
    import {WorkerEntrypoint} from "cloudflare:workers";
    export class RoutineFire extends WorkerEntrypoint {
      fetch() { return new Response("original named export"); }
    }
    export default {
      scheduled(_event, env) { return env.PING.fetch("https://example.invalid/scheduled"); },
      async fetch(request, env) {
        if (request.headers.get("Authorization") !== "synthetic-authorized")
          return new Response("unauthorized", {status: 401});
        const pathname = new URL(request.url).pathname;
        if (pathname === "/original-export") return env.PROBE.fetch(request);
        if (pathname.startsWith("/__private/")) return new Response("denied", {status: 404});
        const response = await env.ASSETS.fetch(pathname === "/course-file" ? new Request("https://example.invalid/__private/files/study.md") : request);
        const headers = new Headers(response.headers);
        headers.set("Cache-Control", "private, no-store");
        headers.set("X-Workbench-Version", "synthetic-version");
        return new Response(response.body, {status: response.status, headers});
      }
    };
  `,
  );
  prepareRetainedAssets(f.configPath);
  const delegated = [];
  const runtime = new Miniflare({
    rootPath: f.server,
    modulesRoot: f.server,
    modules: true,
    scriptPath: path.join(f.server, "retained-assets-entry.mjs"),
    modulesRules: [
      { type: "Data", include: ["**/*.frontend-data"] },
      { type: "ESModule", include: ["**/*.js", "**/*.mjs"] },
    ],
    compatibilityDate: "2026-05-15",
    cf: false,
    serviceBindings: {
      ASSETS: async (request) => {
        delegated.push(new URL(request.url).pathname);
        return new Response("retained original material");
      },
      PROBE: { name: kCurrentWorker, entrypoint: "RoutineFire" },
      PING: async () => new Response("scheduled"),
    },
  });
  t.after(() => runtime.dispose());
  const get = (pathname, authorized = true) =>
    runtime.dispatchFetch("https://example.invalid" + pathname, {
      headers: authorized ? { Authorization: "synthetic-authorized" } : {},
    });
  assert.equal((await get("/_next/static/chunks/page.js", false)).status, 200);
  assert.deepEqual(delegated, []);
  const frontend = await get("/_next/static/chunks/page.js");
  assert.equal(frontend.status, 200);
  assert.deepEqual(
    new Uint8Array(await frontend.arrayBuffer()),
    new Uint8Array(f.files["_next/static/chunks/page.js"]),
  );
  assert.equal(frontend.headers.get("Cache-Control"), "public, no-cache");
  assert.equal(
    await (await get("/original-export")).text(),
    "original named export",
  );
  assert.equal((await get("/__private/files/study.md")).status, 404);
  assert.deepEqual(delegated, []);
  assert.equal(
    await (await get("/course-file")).text(),
    "retained original material",
  );
  assert.deepEqual(delegated, ["/__private/files/study.md"]);
});

test("only exact public JS and CSS build entries bypass authentication and revalidate bytes", async (t) => {
  const f = fixture(t);
  const content = "public synthetic bundle";
  const chunk = "_next/static/chunks/home-Bd8x3X7z.js";
  const css = "_next/static/css/page.Qw7v8zF2.css";
  fs.mkdirSync(path.join(f.client, ".vite"));
  fs.mkdirSync(path.join(f.client, "_next/static/css"));
  fs.writeFileSync(
    path.join(f.client, ".vite/manifest.json"),
    JSON.stringify({
      home: { file: chunk },
      styles: { file: css },
      unversioned: { file: "_next/static/chunks/page.js" },
    }),
  );
  for (const file of [chunk, css, "_next/static/chunks/unlisted-Bd8x3X7z.js"])
    fs.writeFileSync(path.join(f.client, file), content);
  const digest = crypto.createHash("sha256").update(content).digest("hex");
  const asset = `/_next/static/chunks/page-${digest}.js`;
  fs.writeFileSync(
    path.join(f.client, "_next/static/chunks/page-overview.js"),
    "not fingerprinted",
  );
  fs.writeFileSync(
    path.join(f.client, `_next/static/chunks/wrong-${digest}.js`),
    "different bytes",
  );
  fs.writeFileSync(path.join(f.client, asset.slice(1)), content);
  fs.writeFileSync(
    path.join(f.server, "index.js"),
    `export default {
    async fetch(request, env) {
      if (!request.headers.has("Authorization")) return new Response("denied", {status: 401, headers: {"Cache-Control": "private, no-store"}});
      return env.ASSETS.fetch(request);
    }
  };`,
  );
  prepareRetainedAssets(f.configPath);
  const runtime = new Miniflare({
    rootPath: f.server,
    modulesRoot: f.server,
    modules: true,
    scriptPath: path.join(f.server, "retained-assets-entry.mjs"),
    modulesRules: [
      { type: "Data", include: ["**/*.frontend-data"] },
      { type: "ESModule", include: ["**/*.js", "**/*.mjs"] },
    ],
    compatibilityDate: "2026-05-15",
    cf: false,
    serviceBindings: {
      ASSETS: async () => new Response("synthetic private upstream"),
    },
  });
  t.after(() => runtime.dispose());
  const get = (p, init) =>
    runtime.dispatchFetch("https://example.invalid" + p, init);
  for (const file of [chunk, css]) {
    const value = await get("/" + file);
    assert.equal(
      value.headers.get("Cache-Control"),
      "public, max-age=31536000, immutable",
    );
    assert.equal(await value.text(), content);
  }
  for (const file of ["page.js", "unlisted-Bd8x3X7z.js"])
    assert.equal(
      (await get("/_next/static/chunks/" + file)).headers.get("Cache-Control"),
      "public, no-cache",
    );
  const response = await get(asset);
  assert.equal(await response.text(), content);
  assert.equal(response.headers.get("Cache-Control"), "public, no-cache");
  const etag = response.headers.get("ETag");
  assert.equal(etag, `"sha256-${digest}"`);
  const unchanged = await get(asset, { headers: { "If-None-Match": etag } });
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), "");
  const changed = await get(asset, { headers: { "If-None-Match": '"old"' } });
  assert.equal(changed.status, 200);
  assert.equal(await changed.text(), content);
  const ordinary = await get("/_next/static/chunks/page-overview.js");
  assert.equal(ordinary.status, 200);
  assert.equal(ordinary.headers.get("Cache-Control"), "public, no-cache");
  const wrong = await get(`/_next/static/chunks/wrong-${digest}.js`);
  assert.notEqual(wrong.headers.get("ETag"), etag);
  const head = await get(asset, { method: "HEAD" });
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("Content-Length"), String(content.length));
  for (const [p, init] of [
    [asset + "?x=1", {}],
    [asset, { method: "POST" }],
    [asset, { headers: { Range: "bytes=0-1" } }],
    ["/_next/static/chunks/unknown-AbCd1234.js", {}],
    ["/__private/files/study.md", {}],
    ["/api/local/file", {}],
    ["/auth/login", {}],
  ]) {
    const denied = await get(p, init);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get("Cache-Control"), "private, no-store");
  }
});

test("login asset hints only reference the current public entry graph", (t) => {
  const f = fixture(t);
  const entry = "_next/static/chunks/page-AB21cdEf.js";
  const css = "_next/static/css/page.cdEfAB21.css";
  fs.mkdirSync(path.join(f.client, "_next/static/css"), { recursive: true });
  fs.writeFileSync(path.join(f.client, css), "body{}");
  const unrelated = "_next/static/chunks/other-AB21cdEf.js";
  for (const file of [entry, unrelated])
    fs.writeFileSync(path.join(f.client, file), "export default true;");
  fs.mkdirSync(path.join(f.client, ".vite"));
  fs.writeFileSync(
    path.join(f.client, ".vite/manifest.json"),
    JSON.stringify({
      "app/page.tsx": {
        file: entry,
        css: [css, "__private/files/study.md"],
        dynamicImports: ["other"],
      },
      other: { file: unrelated },
    }),
  );
  prepareRetainedAssets(f.configPath);
  const wrapper = fs.readFileSync(
    path.join(f.server, "retained-assets-entry.mjs"),
    "utf8",
  );
  assert.ok(
    wrapper.includes(
      "LOGIN_PUBLIC_ASSETS: " + JSON.stringify(["/" + entry, "/" + css]),
    ),
  );
  assert.ok(!wrapper.includes(unrelated));
  assert.ok(!wrapper.includes("__private"));
});
