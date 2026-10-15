import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { uploadRetainedVersion } from "../scripts/retained-version-upload.mjs";
import { stagedEvidenceDigest } from "../scripts/staged-build-provenance.mjs";

const sourceCommit = "ab".repeat(20),
  expectedVersion = "1.0";
const versionId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const accountId = "b47e61f0f5f8d4c78c85f941a07ffa50";
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/" +
  accountId +
  "/workers/scripts/unncstudy-workbench/versions?bindings_inherit=strict";
const hash = (raw) => createHash("sha256").update(raw).digest("hex");
const additions = [
  {
    name: "MATERIAL_ORIGINALS",
    type: "r2_bucket",
    bucket_name: "unncstudy-private-originals",
  },
  {
    name: "MATERIAL_CLEAN",
    type: "r2_bucket",
    bucket_name: "unncstudy-private-clean",
  },
  { name: "STAGE2_ACCESS_ENABLED", type: "plain_text", text: "true" },
  { name: "STAGE2_MAINTENANCE_ENABLED", type: "plain_text", text: "false" },
];
const baseline = {
  accountId,
  workerName: "unncstudy-workbench",
  activeVersionId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  latestVersionId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  bindings: [
    {
      name: "DB",
      type: "d1",
      database_id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    },
    { name: "ASSETS", type: "assets" },
    { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
    { name: "EXISTING_VAR", type: "plain_text", text: "synthetic-only" },
    { name: "EXISTING_JSON", type: "json", json: { synthetic: true } },
    ...[
      "SESSION_SECRET",
      "LOGIN_PASSWORD_HASH",
      "REGISTRATION_PASSWORD_HASH",
    ].map((name) => ({ name, type: "secret_text" })),
  ].map((binding) =>
    binding.type === "secret_text"
      ? binding
      : { ...binding, fingerprint: stagedEvidenceDigest(binding) },
  ),
};
function fixture(t, options = {}) {
  const previous = process.cwd();
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "unnc-upload-synthetic-")),
  );
  fs.mkdirSync(path.join(root, "dist/server"), { recursive: true });
  const configPath = path.join(root, "dist/server/wrangler.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      name: "unncstudy-workbench",
      account_id: accountId,
      keep_vars: true,
      ...options.config,
    }),
  );
  process.chdir(root);
  t.after(() => {
    process.chdir(previous);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const events = [],
    bytes = Buffer.from(
      "export default {fetch(){return new Response('synthetic')}}",
    );
  let rawUpload, childDirectory;
  const execute = async (command, args, childOptions) => {
    events.push("dry-run");
    assert.equal(command, process.execPath);
    assert.deepEqual(args.slice(0, 4), [
      "node_modules/wrangler/bin/wrangler.js",
      "versions",
      "upload",
      "--dry-run",
    ]);
    assert.equal(args[args.indexOf("--config") + 1], configPath);
    assert.equal(args[args.indexOf("--env-file") + 1], "/dev/null");
    assert(args.includes("--upload-source-maps=false"));
    assert.equal(childOptions.cwd, root);
    assert.equal(childOptions.env.WRANGLER_SEND_METRICS, "false");
    assert.equal(childOptions.env.WRANGLER_SEND_ERROR_REPORTS, "false");
    assert.deepEqual(Object.keys(childOptions.env).sort(), [
      "CI",
      "HOME",
      "PATH",
      "TMPDIR",
      "WRANGLER_HIDE_BANNER",
      "WRANGLER_SEND_ERROR_REPORTS",
      "WRANGLER_SEND_METRICS",
    ]);
    childDirectory = childOptions.env.HOME;
    assert.equal(fs.statSync(childDirectory).mode & 0o777, 0o700);
    if (options.executeError) throw new Error("synthetic child failed");
    const metadata = {
      main_module: "worker.js",
      compatibility_date: "2026-05-15",
      compatibility_flags: ["nodejs_compat"],
      keep_assets: true,
      keep_bindings: ["secret_text", "secret_key", "plain_text", "json"],
      assets: { config: { run_worker_first: true } },
      bindings: [
        { name: "ASSETS", type: "assets" },
        { name: "SESSION_SECRET", type: "inherit" },
        ...structuredClone(additions),
      ],
      annotations: {
        "workers/tag": expectedVersion,
        "workers/message":
          "Approved code-only " + expectedVersion + " " + sourceCommit,
      },
    };
    options.metadata?.(metadata);
    const form = new FormData();
    form.append("metadata", JSON.stringify(metadata));
    form.append(
      "worker.js",
      new File([bytes], "worker.js", { type: "application/javascript+module" }),
    );
    form.append(
      "frontend/0.frontend-data",
      new File([new Uint8Array([0, 1, 2, 255])], "frontend/0.frontend-data", {
        type: "application/octet-stream",
      }),
    );
    options.parts?.(form);
    rawUpload = Buffer.from(await new Response(form).arrayBuffer());
    fs.writeFileSync(args[args.indexOf("--outfile") + 1], rawUpload);
    return { stdout: "--dry-run: exiting now\n", stderr: "", ...options.child };
  };
  const request = async (url, init) => {
    events.push("POST");
    assert.equal(url, endpoint);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert(init.signal instanceof AbortSignal);
    assert(init.body instanceof Blob);
    const form = await new Response(init.body, {
      headers: init.headers,
    }).formData();
    const metadata = JSON.parse(form.get("metadata"));
    assert.equal(metadata.keep_assets, true);
    assert.deepEqual(metadata.keep_bindings, [
      "secret_text",
      "secret_key",
      "plain_text",
      "json",
    ]);
    assert.deepEqual(metadata.bindings, [
      ...baseline.bindings
        .map((item) => item.name)
        .sort()
        .map((name) => ({ name, type: "inherit" })),
      ...additions,
    ]);
    assert.deepEqual(
      Buffer.from(await form.get("worker.js").arrayBuffer()),
      bytes,
    );
    if (options.requestError) throw new Error("synthetic network failed");
    return (
      options.response?.() ??
      Response.json({ success: true, errors: [], result: { id: versionId } })
    );
  };
  return {
    events,
    bytes,
    root,
    configPath,
    cleaned: () =>
      childDirectory !== undefined && !fs.existsSync(childDirectory),
    run: (overrides = {}) =>
      uploadRetainedVersion({
        configPath,
        sourceCommit,
        expectedVersion,
        beforeState: structuredClone(baseline),
        execute,
        request,
        beforeUpload: async () => {
          events.push("fresh-baseline");
          if (options.stale) throw new Error("changed");
        },
        now: () => 1000,
        ...overrides,
      }),
  };
}
test("compiles only by dry run, checks fresh baseline, posts exact bytes once and returns local proof", async (t) => {
  const f = fixture(t),
    result = await f.run();
  assert.deepEqual(f.events, ["dry-run", "fresh-baseline", "POST"]);
  assert.equal(result.versionId, versionId);
  assert.equal(result.artifactManifest.entrypoint, "worker.js");
  assert.deepEqual(
    result.artifactManifest.modules.map((row) => row.name),
    ["frontend/0.frontend-data", "worker.js"],
  );
  const worker = result.modules.find((row) => row.name === "worker.js");
  assert.deepEqual(worker.bytes, f.bytes);
  assert.equal(result.artifactManifest.modules[1].sha256, hash(f.bytes));
  assert.equal(
    result.uploadReceipt.artifactManifestSha256,
    stagedEvidenceDigest(result.artifactManifest),
  );
  assert.equal(result.uploadReceipt.schemaVersion, "unnc-accepted-upload-v1");
  assert.equal(result.uploadReceipt.accepted, true);
  assert.equal(result.uploadReceipt.httpStatus, 200);
  assert.equal(result.uploadReceipt.dryRun.exitCode, 0);
  assert(f.cleaned());
});
for (const [label, options] of [
  ["wrong account", { config: { account_id: "0".repeat(32) } }],
  ["asset sync configured", { config: { assets: { directory: "../client" } } }],
  ["custom child build command", { config: { build: { command: "invalid" } } }],
  ["discarded keep_vars", { config: { keep_vars: false } }],
])
  test("rejects " + label + " before compiling or requesting", async (t) => {
    const f = fixture(t, options);
    await assert.rejects(f.run(), /Retained version upload unavailable/);
    assert.deepEqual(f.events, []);
  });
for (const [label, options] of [
  ["failed dry run", { executeError: true }],
  ["nonzero child status", { child: { status: 1 } }],
  ["killed child", { child: { signal: "SIGKILL" } }],
  [
    "missing retention",
    {
      metadata: (m) => {
        m.keep_assets = false;
      },
    },
  ],
  [
    "asset upload JWT",
    {
      metadata: (m) => {
        m.assets.jwt = "synthetic-not-a-credential";
      },
    },
  ],
  [
    "secret replacement",
    {
      metadata: (m) => {
        m.bindings.push({
          name: "SECRET",
          type: "secret_text",
          text: "synthetic",
        });
      },
    },
  ],
  [
    "specific-version inherit",
    {
      metadata: (m) => {
        m.bindings[1].version_id = versionId;
      },
    },
  ],
  [
    "migration metadata",
    {
      metadata: (m) => {
        m.migrations = {};
      },
    },
  ],
  [
    "wrong commit annotation",
    {
      metadata: (m) => {
        m.annotations["workers/message"] = "different";
      },
    },
  ],
  [
    "extra unapproved binding",
    {
      metadata: (m) => {
        m.bindings.push({
          name: "EXTRA",
          type: "plain_text",
          text: "unapproved",
        });
      },
    },
  ],
  [
    "changed existing variable",
    {
      metadata: (m) => {
        m.bindings.push({
          name: "EXISTING_VAR",
          type: "plain_text",
          text: "changed",
        });
      },
    },
  ],
  [
    "wrong new variable",
    {
      metadata: (m) => {
        m.bindings.find((item) => item.name === "STAGE2_ACCESS_ENABLED").text =
          "false";
      },
    },
  ],
  [
    "wrong new bucket",
    {
      metadata: (m) => {
        m.bindings.find((item) => item.name === "MATERIAL_CLEAN").bucket_name =
          "wrong";
      },
    },
  ],
  [
    "missing new binding",
    {
      metadata: (m) => {
        m.bindings.pop();
      },
    },
  ],
  [
    "duplicate module part",
    {
      parts: (form) => {
        form.append(
          "worker.js",
          new File(["duplicate"], "worker.js", {
            type: "application/javascript+module",
          }),
        );
      },
    },
  ],
  [
    "module path traversal",
    {
      parts: (form) => {
        form.append(
          "../outside.js",
          new File(["bad"], "../outside.js", {
            type: "application/javascript+module",
          }),
        );
      },
    },
  ],
  [
    "missing entrypoint",
    {
      metadata: (m) => {
        m.main_module = "missing.js";
      },
    },
  ],
])
  test("rejects " + label + " with no POST", async (t) => {
    const f = fixture(t, options);
    await assert.rejects(f.run(), /Retained version upload unavailable/);
    assert.deepEqual(f.events, ["dry-run"]);
    assert(f.cleaned());
  });
test("fresh baseline refusal after compilation prevents the upload", async (t) => {
  const f = fixture(t, { stale: true });
  await assert.rejects(f.run(), /Retained version upload unavailable/);
  assert.deepEqual(f.events, ["dry-run", "fresh-baseline"]);
  assert(f.cleaned());
});
for (const [label, options] of [
  ["network failure", { requestError: true }],
  [
    "API failure",
    {
      response: () =>
        Response.json({
          success: false,
          errors: [{ code: 10057 }],
          result: { id: versionId },
        }),
    },
  ],
  [
    "missing accepted UUID",
    {
      response: () => Response.json({ success: true, errors: [], result: {} }),
    },
  ],
  [
    "non-200 response",
    {
      response: () =>
        Response.json(
          { success: true, result: { id: versionId } },
          { status: 202 },
        ),
    },
  ],
  [
    "redirect response",
    { response: () => Response.redirect("https://example.invalid", 307) },
  ],
  ["non-json response", { response: () => new Response("invalid") }],
])
  test(
    "stops on " + label + " without retry or accepted receipt",
    async (t) => {
      const f = fixture(t, options);
      await assert.rejects(f.run(), /Retained version upload unavailable/);
      assert.deepEqual(f.events, ["dry-run", "fresh-baseline", "POST"]);
      assert(f.cleaned());
    },
  );
test("requires explicit injected transport and fresh-baseline capability", async () => {
  await assert.rejects(
    uploadRetainedVersion({ sourceCommit, expectedVersion }),
    /Retained version upload unavailable/,
  );
});
test("installed Wrangler dry run compiles a tiny worker with keep_vars and no network or auth access", async (t) => {
  const installedModules = fs.realpathSync(
    new URL("../node_modules", import.meta.url),
  );
  const f = fixture(t);
  fs.symlinkSync(installedModules, path.join(f.root, "node_modules"), "dir");
  fs.writeFileSync(
    path.join(f.root, "dist/server/worker.js"),
    "export default {fetch(){return new Response('synthetic-dryrun')}};\n",
  );
  fs.writeFileSync(
    f.configPath,
    JSON.stringify({
      name: "unncstudy-workbench",
      account_id: accountId,
      main: "worker.js",
      compatibility_date: "2026-05-15",
      keep_vars: true,
      vars: {
        ACCOUNTS_ENABLED: "true",
        STAGE2_ACCESS_ENABLED: "true",
        STAGE2_MAINTENANCE_ENABLED: "false",
      },
      r2_buckets: additions
        .filter((item) => item.type === "r2_bucket")
        .map((item) => ({ binding: item.name, bucket_name: item.bucket_name })),
      unsafe: {
        bindings: [{ name: "ASSETS", type: "assets" }],
        metadata: {
          keep_assets: true,
          assets: { config: { run_worker_first: true } },
        },
      },
    }),
  );
  const marker = path.join(f.root, "network-attempt"),
    guard = path.join(f.root, "no-network.mjs");
  fs.writeFileSync(
    guard,
    `import fs from 'node:fs'; import net from 'node:net'; import tls from 'node:tls'; import dns from 'node:dns';
const block=()=>{const error=new Error('synthetic dry-run network disabled');fs.writeFileSync(${JSON.stringify(marker)},error.stack);throw error};
globalThis.fetch=block; net.connect=block; net.createConnection=block; net.Socket.prototype.connect=block; tls.connect=block;
for(const name of ['lookup','resolve','resolve4','resolve6']) dns[name]=block;
`,
  );
  let posts = 0;
  const result = await f.run({
    execute: (command, args, options) =>
      promisify(execFile)(command, ["--import", guard, ...args], options),
    request: async (url, init) => {
      posts++;
      assert.equal(url, endpoint);
      const form = await new Response(init.body, {
        headers: init.headers,
      }).formData();
      const metadata = JSON.parse(form.get("metadata"));
      assert.deepEqual([...metadata.keep_bindings].sort(), [
        "json",
        "plain_text",
        "secret_key",
        "secret_text",
      ]);
      assert(
        metadata.bindings.some(
          (item) => item.name === "EXISTING_VAR" && item.type === "inherit",
        ),
      );
      return Response.json({
        success: true,
        errors: [],
        result: { id: versionId },
      });
    },
  });
  assert.equal(posts, 1);
  assert.equal(result.versionId, versionId);
  assert.equal(result.modules.length, 1);
  assert(result.modules[0].bytes.toString().includes("synthetic-dryrun"));
  assert.equal(
    result.artifactManifest.modules[0].sha256,
    hash(result.modules[0].bytes),
  );
  assert.equal(
    fs.existsSync(marker),
    false,
    fs.existsSync(marker)
      ? fs.readFileSync(marker, "utf8")
      : "no network attempt",
  );
});
