import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serializeRetained } from "../scripts/release-retained-upload.mjs";
import {
  captureUploadContext,
  postPreparedUpload,
  serializeUploadOnly,
  validationMessage,
  verifyUploadPromotion,
} from "../scripts/release-upload-validation.mjs";
import { bindingDeclarations } from "../scripts/release-candidate-config.mjs";
const sha = "1".repeat(40);
const structure = [
  "ASSETS",
  "DB",
  "MATERIAL_ORIGINALS",
  "MATERIAL_CLEAN",
  "SESSION_SECRET",
].map((name) => ({ name, type: "synthetic" }));

test("retained version upload refuses container provisioning before touching config or running a child", async (t) => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-container-refusal-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, "wrangler.json");
  for (const change of [
    { containers: [{ class_name: "LargePdfContainer" }] },
    {
      durable_objects: {
        bindings: [
          {
            name: "LARGE_OFFICE_CONTAINER",
            class_name: "LargeOfficeContainer",
          },
        ],
      },
    },
    {
      migrations: [
        { tag: "v4-large-image", new_sqlite_classes: ["LargeImageContainer"] },
      ],
    },
  ]) {
    const original = JSON.stringify({ main: "synthetic.mjs", ...change });
    fs.writeFileSync(configPath, original);
    let invoked = false;
    await assert.rejects(
      serializeRetained({
        active: {
          version: {
            resources: {
              bindings: [
                ...structure,
                { name: "GRADER_API_KEY", type: "secret_text" },
              ],
            },
          },
        },
        sha,
        configPath,
        async run() {
          invoked = true;
        },
      }),
      /separately verified provisioning workflow/,
    );
    assert.equal(invoked, false);
    assert.equal(fs.readFileSync(configPath, "utf8"), original);
  }
});

test("token-bearing upload rechecks the exact promoted main/source/tree before POST", async () => {
  const mainSha = "2".repeat(40),
    tree = "3".repeat(40);
  const verify = async (options) => {
    assert.equal(options.sha, mainSha);
    assert.equal(options.branch, undefined); // default main promotion, no source-only bypass
    return { sha, mainSha, tree };
  };
  assert.equal(
    (await verifyUploadPromotion({ sha, mainSha, tree, verify })).sha,
    sha,
  );
  for (const override of [
    { sha: "4".repeat(40) },
    { mainSha: "4".repeat(40) },
    { tree: "4".repeat(40) },
  ])
    await assert.rejects(
      verifyUploadPromotion({
        sha,
        mainSha,
        tree,
        verify: async () => ({ sha, mainSha, tree, ...override }),
      }),
      /promotion changed/,
    );
});

test("actual child serializer receives no production credentials or candidate build hooks", async (t) => {
  const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "unnc-upload-isolation-"),
    ),
    previous = process.cwd(),
    oldToken = process.env.CLOUDFLARE_API_TOKEN;
  t.after(() => {
    process.chdir(previous);
    if (oldToken === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = oldToken;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  for (const dir of [
    "server",
    "client/_next/static",
    "node_modules/wrangler/bin",
  ])
    fs.mkdirSync(path.join(directory, dir), { recursive: true });
  fs.writeFileSync(
    path.join(directory, "server/index.js"),
    "export default {fetch(){return new Response('synthetic')}}",
  );
  for (const [name, content] of Object.entries({
    "_next/static/app.js": "export default 1",
    "favicon.svg": "<svg/>",
    "pdf.worker.min.mjs": "export default 1",
    "pdfjs-LICENSE.txt": "license",
  }))
    fs.writeFileSync(path.join(directory, "client", name), content);
  const configPath = path.join(directory, "server/wrangler.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      main: "index.js",
      compatibility_date: "2026-05-15",
      assets: { directory: "../client" },
      build: { command: "do-not-run" },
      hooks: { pre: "do-not-run" },
      env: { production: { vars: { DO_NOT_INHERIT: "unsafe" } } },
      vars: { SYNTHETIC_SECRET: "unsafe" },
    }),
  );
  // Disposable candidate-side tool reports its actual child process keys.
  fs.writeFileSync(
    path.join(directory, "node_modules/wrangler/bin/wrangler.js"),
    `const fs=require('node:fs');
const args=process.argv.slice(2), config=JSON.parse(fs.readFileSync(args[args.indexOf('--config')+1],'utf8'));
fs.writeFileSync('child-probe.json',JSON.stringify({environmentKeys:Object.keys(process.env),home:process.env.HOME,configKeys:Object.keys(config)}));
const metadata={main_module:config.main,keep_assets:true,assets:{config:{run_worker_first:true}}};
fs.writeFileSync(args[args.indexOf('--outfile')+1],'--local-boundary\\r\\nContent-Disposition: form-data; name="metadata"\\r\\n\\r\\n'+JSON.stringify(metadata)+'\\r\\n--local-boundary--\\r\\n');`,
  );
  process.chdir(directory);
  process.env.CLOUDFLARE_API_TOKEN = "SYNTHETIC_TOKEN_MUST_NOT_REACH_CHILD";
  const result = await serializeRetained({
    active: { version: { resources: { bindings: structure } } },
    sha,
    configPath,
    validation: true,
    prepareRangeBrowser: true,
  });
  const probe = JSON.parse(fs.readFileSync("child-probe.json", "utf8"));
  assert.ok(
    !probe.environmentKeys.some((key) =>
      /TOKEN|SECRET|API_KEY|NODE_OPTIONS/.test(key),
    ),
  );
  assert.ok(probe.home.startsWith(os.tmpdir()));
  assert.ok(
    !probe.configKeys.some((key) =>
      ["build", "hooks", "env", "vars", "d1_databases", "r2_buckets"].includes(
        key,
      ),
    ),
  );
  const form = await new Response(result.bytes, {
    headers: { "Content-Type": result.contentType },
  }).formData();
  const metadata = JSON.parse(form.get("metadata"));
  assert.deepEqual(
    metadata.bindings.find((row) => row.name === "RANGE_BROWSER"),
    { name: "RANGE_BROWSER", type: "browser" },
  );
  assert.deepEqual(
    metadata.bindings.find((row) => row.name === "LARGE_RANGE_UPLOADS_ENABLED"),
    { name: "LARGE_RANGE_UPLOADS_ENABLED", type: "plain_text", text: "false" },
  );
  assert.deepEqual(
    metadata.bindings.find((row) => row.name === "WORKER_VERSION_METADATA"),
    { name: "WORKER_VERSION_METADATA", type: "version_metadata" },
  );
  assert.equal(metadata.annotations["workers/message"], validationMessage(sha));
  assert.doesNotMatch(
    metadata.annotations["workers/message"],
    /^UNNC Study 1\.1 [a-f0-9]{40}$/,
  );
  await assert.rejects(
    serializeUploadOnly({ context: { sourceCommit: sha }, sha }),
    /must not receive production credentials/,
  );
});

test("trusted context excludes active UUID and binding values, requires latest=active", async () => {
  const options = {
    sha,
    readActive: async () => ({
      id: "SYNTHETIC_ACTIVE_ID",
      version: {
        resources: {
          bindings: [
            {
              name: "SESSION_SECRET",
              type: "secret_text",
              text: "DO_NOT_COPY",
            },
          ],
        },
      },
    }),
    readPublic: async () => ({ version: "1.0", commit: sha }),
    read: async () => ({ items: [{ id: "SYNTHETIC_ACTIVE_ID" }] }),
  };
  const context = await captureUploadContext(options);
  assert.equal(context.activeFingerprint.length, 64);
  assert.doesNotMatch(
    JSON.stringify(context),
    /SYNTHETIC_ACTIVE_ID|DO_NOT_COPY|"text"/,
  );
  await assert.rejects(
    captureUploadContext({
      ...options,
      read: async () => ({ items: [{ id: "OTHER" }] }),
    }),
    /Latest version is not the active/,
  );
});

test("trusted upload validates exact DO-NOT-DEPLOY, retention and binding declarations", async () => {
  for (const wrong of [null, "annotation", "binding", "assetJWT"]) {
    const metadata = {
      annotations: { "workers/message": validationMessage(sha) },
      keep_assets: true,
      assets: { config: { run_worker_first: true } },
      bindings: bindingDeclarations(structure),
    };
    if (wrong === "annotation")
      metadata.annotations["workers/message"] = `UNNC Study 1.1 ${sha}`;
    if (wrong === "binding")
      metadata.bindings.push({
        name: "EXTRA",
        type: "secret_text",
        text: "bad",
      });
    if (wrong === "assetJWT") metadata.assets.jwt = "must-not-upload-assets";
    const form = new FormData();
    form.set("metadata", JSON.stringify(metadata));
    const encoded = new Response(form),
      contentType = encoded.headers.get("Content-Type"),
      bytes = Buffer.from(await encoded.arrayBuffer());
    let posts = 0;
    const operation = postPreparedUpload({
      bytes,
      contentType,
      sha,
      context: { sourceCommit: sha, bindingStructure: structure },
      read: async (route, init) => {
        posts++;
        assert.match(route, /versions\?bindings_inherit=strict$/);
        assert.equal(init.method, "POST");
        return { id: "candidate" };
      },
    });
    if (wrong) {
      await assert.rejects(operation, /safety metadata/);
      assert.equal(posts, 0);
    } else {
      assert.equal(await operation, "candidate");
      assert.equal(posts, 1);
    }
  }
});
