// Synthetic resources only; real CLI serialization never uses a real POST port.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { uploadRetainedCodeVersion } from "../scripts/upload-retained-code-version.mjs";
import { stagedEvidenceDigest } from "../scripts/staged-build-provenance.mjs";
import { prepareRetainedAssets } from "../scripts/retain-production-assets.mjs";
import { STATIC_FILES } from "../lib/app-routes.mjs";
import {
  materialR2Additions,
  stage2VariableAdditions,
} from "../scripts/reviewed-resource-binding-delta.mjs";

const id = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const candidateId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const expectedCommit = "a".repeat(40);
const expectedVersion = "1.0";
const additions = [...materialR2Additions, ...stage2VariableAdditions];
const endpoint =
  "https://api.cloudflare.com/client/v4/accounts/b47e61f0f5f8d4c78c85f941a07ffa50/workers/scripts/unncstudy-workbench/versions?bindings_inherit=strict";
const closed = /Retained code upload unavailable; release closed/;

function fixture(t, expectedVersion = "1.0") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-upload-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rawBindings = [
    {
      name: "DB",
      type: "d1",
      database_id: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
    },
    { name: "ASSETS", type: "assets" },
    { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
    { name: "OLD_JSON", type: "json", json: { retained: true } },
    { name: "OLD_KV", type: "kv_namespace", namespace_id: "synthetic-old-kv" },
  ];
  const before = {
    accountId: "b47e61f0f5f8d4c78c85f941a07ffa50",
    workerName: "unncstudy-workbench",
    activeVersionId: id,
    latestVersionId: id,
    bindings: [
      ...rawBindings.map((row) => ({
        ...row,
        fingerprint: stagedEvidenceDigest(row),
      })),
      ...[
        "SESSION_SECRET",
        "LOGIN_PASSWORD_HASH",
        "REGISTRATION_PASSWORD_HASH",
      ].map((name) => ({ name, type: "secret_text" })),
    ],
  };
  const configPath = path.join(root, "wrangler.json");
  const config = {
    name: before.workerName,
    account_id: before.accountId,
    keep_vars: true,
  };
  fs.writeFileSync(configPath, JSON.stringify(config));
  const metadata = {
    main_module: "worker.mjs",
    compatibility_date: "2026-05-15",
    keep_assets: true,
    assets: { config: { run_worker_first: true } },
    keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
    annotations: {
      "workers/tag": expectedVersion,
      "workers/message": `Approved code-only ${expectedVersion} ${expectedCommit}`,
    },
    bindings: [...rawBindings, ...structuredClone(additions)],
  };
  const calls = [];
  let temporary;
  const options = {
    configPath,
    before,
    expectedCommit,
    expectedVersion,
    async execute(command, args, childOptions) {
      calls.push("dryrun");
      assert.equal(command, process.execPath);
      assert.deepEqual(args.slice(0, 4), [
        "node_modules/wrangler/bin/wrangler.js",
        "versions",
        "upload",
        "--dry-run",
      ]);
      assert.equal(args[args.indexOf("--env-file") + 1], "/dev/null");
      assert.equal(childOptions.env.CLOUDFLARE_API_TOKEN, undefined);
      assert.equal(childOptions.env.NODE_OPTIONS, undefined);
      assert.equal(childOptions.env.WRANGLER_SEND_METRICS, "false");
      assert.equal(childOptions.env.WRANGLER_WRITE_LOGS, "false");
      const outfile = args[args.indexOf("--outfile") + 1];
      temporary = path.dirname(outfile);
      const form = new FormData();
      form.set("metadata", JSON.stringify(metadata));
      form.set(
        "worker.mjs",
        new File(["export default {fetch(){}}"], "worker.mjs", {
          type: "application/javascript+module",
        }),
      );
      fs.writeFileSync(
        outfile,
        Buffer.from(await new Response(form).arrayBuffer()),
      );
      return { stdout: "synthetic-local-build", stderr: "" };
    },
    async beforeUpload() {
      calls.push("fresh-baseline-and-lease");
    },
    async request(url, init) {
      calls.push("post");
      assert.equal(url, endpoint);
      assert.equal(init.method, "POST");
      assert.equal(init.redirect, "error");
      assert.equal(init.signal instanceof AbortSignal, true);
      assert.equal(init.body instanceof FormData, true);
      const sent = JSON.parse(init.body.get("metadata"));
      assert.deepEqual(sent.bindings, [
        ...before.bindings
          .map((row) => row.name)
          .sort()
          .map((name) => ({ name, type: "inherit" })),
        ...additions,
      ]);
      assert.deepEqual(sent.keep_bindings.sort(), [
        "json",
        "plain_text",
        "secret_key",
        "secret_text",
      ]);
      assert.deepEqual(sent.assets, { config: { run_worker_first: true } });
      assert.equal(sent.keep_assets, true);
      assert.deepEqual(sent.annotations, {
        "workers/tag": expectedVersion,
        "workers/message": `Approved code-only ${expectedVersion} ${expectedCommit}`,
      });
      assert.deepEqual(
        await init.body.get("worker.mjs").text(),
        "export default {fetch(){}}",
      );
      return Response.json({
        success: true,
        result: { id: candidateId },
        errors: [],
      });
    },
  };
  return { options, metadata, config, calls, temporary: () => temporary };
}

test("one fixed version POST inherits every old binding and accepts only its real UUID", async (t) => {
  const f = fixture(t);
  assert.equal(await uploadRetainedCodeVersion(f.options), candidateId);
  assert.deepEqual(f.calls, ["dryrun", "fresh-baseline-and-lease", "post"]);
  assert.equal(fs.existsSync(f.temporary()), false);
});

test("retained upload accepts 1.1 and historical tags without changing assets or bindings", async (t) => {
  for (const version of ["1.1", "v0.5.13"]) {
    const f = fixture(t, version);
    assert.equal(await uploadRetainedCodeVersion(f.options), candidateId);
    assert.deepEqual(f.calls, ["dryrun", "fresh-baseline-and-lease", "post"]);
    assert.equal(fs.existsSync(f.temporary()), false);
  }
});

test("old serialized values never replace production vars and fixed upload metadata is constructed", async (t) => {
  const f = fixture(t);
  f.metadata.bindings.find((row) => row.name === "ACCOUNTS_ENABLED").text =
    "false";
  f.metadata.annotations = { "workers/tag": "discarded-compiled-tag" };
  f.metadata.keep_bindings = [];
  assert.equal(await uploadRetainedCodeVersion(f.options), candidateId);
  assert.deepEqual(f.calls, ["dryrun", "fresh-baseline-and-lease", "post"]);
});

test("wrong target, missing lease callback and stale latest stop before compilation", async (t) => {
  for (const change of [
    (o) => {
      o.before.accountId = "wrong";
    },
    (o) => {
      o.before.latestVersionId = candidateId;
    },
    (o) => {
      delete o.beforeUpload;
    },
    (o) => {
      delete o.request;
    },
  ]) {
    const f = fixture(t);
    change(f.options);
    await assert.rejects(uploadRetainedCodeVersion(f.options), closed);
    assert.deepEqual(f.calls, []);
  }
});

test("metadata rejects assets JWT, settings/migrations and any binding delta beyond exact four", async (t) => {
  for (const change of [
    (m) => {
      m.assets.jwt = "synthetic-never-sent";
    },
    (m) => {
      m.keep_assets = false;
    },
    (m) => {
      m.migrations = { new_tag: "not-permitted" };
    },
    (m) => {
      m.logpush = false;
    },
    (m) => {
      m.observability = { enabled: true };
    },
    (m) => {
      m.tail_consumers = [];
    },
    (m) => {
      m.bindings.push({ name: "EXTRA", type: "plain_text", text: "no" });
    },
    (m) => {
      m.bindings.find((r) => r.name === "STAGE2_ACCESS_ENABLED").text = "false";
    },
    (m) => {
      m.bindings = m.bindings.filter((r) => r.name !== "MATERIAL_CLEAN");
    },
  ]) {
    const f = fixture(t);
    change(f.metadata);
    await assert.rejects(uploadRetainedCodeVersion(f.options), closed);
    assert.deepEqual(f.calls, ["dryrun"]);
    assert.equal(fs.existsSync(f.temporary()), false);
  }
});

test("a failed fresh baseline or dry-run cannot reach POST", async (t) => {
  const f = fixture(t);
  f.options.beforeUpload = async () => {
    throw Error("synthetic-lease-lost");
  };
  await assert.rejects(uploadRetainedCodeVersion(f.options), closed);
  assert.deepEqual(f.calls, ["dryrun"]);
  const g = fixture(t);
  g.options.execute = async () => {
    throw Error("synthetic-build-error");
  };
  await assert.rejects(uploadRetainedCodeVersion(g.options), closed);
  assert.deepEqual(g.calls, []);
  for (const returned of [
    () => {
      throw Error("synthetic-final-expiry");
    },
    { syntheticApproval: true },
  ]) {
    const h = fixture(t);
    h.options.beforeUpload = async () => returned;
    await assert.rejects(uploadRetainedCodeVersion(h.options), closed);
    assert.deepEqual(h.calls, ["dryrun"]);
  }
});

test("uncertain POST and rejected acknowledgements never retry or expose response content", async (t) => {
  for (const result of [
    () => {
      throw Error("synthetic-private-error");
    },
    () =>
      Response.json({ success: false, errors: ["synthetic-private-response"] }),
    () => Response.json({ success: true, result: { id: "invalid" } }),
    () =>
      Response.json(
        { success: true, result: { id: candidateId } },
        { status: 201 },
      ),
  ]) {
    const f = fixture(t);
    f.options.request = async () => {
      f.calls.push("post");
      return result();
    };
    await assert.rejects(
      uploadRetainedCodeVersion(f.options),
      (error) =>
        error.message === "Retained code upload unavailable; release closed",
    );
    assert.deepEqual(f.calls, ["dryrun", "fresh-baseline-and-lease", "post"]);
    assert.equal(fs.existsSync(f.temporary()), false);
  }
});

test(
  "real Wrangler 4.92 dry-run multipart reaches exactly one fake POST",
  { timeout: 60000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-real-dryrun-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const server = path.join(root, "server");
    const client = path.join(root, "client");
    fs.mkdirSync(server);
    fs.mkdirSync(path.join(client, "_next/static/chunks"), { recursive: true });
    fs.writeFileSync(
      path.join(server, "worker.mjs"),
      "export class RoutineFire {fetch(){return new Response('synthetic DO')}}; export default {fetch(){return new Response('synthetic')}};",
    );
    fs.writeFileSync(
      path.join(client, "_next/static/chunks/page.js"),
      "export default 'synthetic frontend';",
    );
    for (const name of STATIC_FILES)
      fs.writeFileSync(
        path.join(client, name.slice(1)),
        "synthetic public fixture",
      );
    const configPath = path.join(server, "wrangler.json");
    const config = {
      name: "unncstudy-workbench",
      account_id: "b47e61f0f5f8d4c78c85f941a07ffa50",
      main: "worker.mjs",
      no_bundle: true,
      find_additional_modules: true,
      rules: [{ type: "ESModule", globs: ["**/*.mjs"], fallthrough: true }],
      durable_objects: {
        bindings: [{ name: "ROUTINE_FIRE", class_name: "RoutineFire" }],
      },
      migrations: [
        { tag: "v1-routine-fire", new_sqlite_classes: ["RoutineFire"] },
      ],
      compatibility_date: "2026-05-15",
      assets: {
        directory: "../client",
        binding: "ASSETS",
        run_worker_first: true,
      },
      d1_databases: [
        {
          binding: "DB",
          database_name: "synthetic-only",
          database_id: "cccccccc-cccc-4ccc-accc-cccccccccccc",
        },
      ],
      r2_buckets: materialR2Additions.map((row) => ({
        binding: row.name,
        bucket_name: row.bucket_name,
      })),
      keep_vars: true,
      vars: {
        ACCOUNTS_ENABLED: "true",
        ...Object.fromEntries(
          stage2VariableAdditions.map((row) => [row.name, row.text]),
        ),
      },
    };
    fs.writeFileSync(configPath, JSON.stringify(config));
    const frontend = prepareRetainedAssets(configPath);
    assert.equal(frontend.publicAssetCount, STATIC_FILES.length + 1);
    const before = {
      accountId: config.account_id,
      workerName: config.name,
      activeVersionId: id,
      latestVersionId: id,
      bindings: [
        {
          name: "DB",
          type: "d1",
          database_id: config.d1_databases[0].database_id,
        },
        { name: "ASSETS", type: "assets" },
        { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
        {
          name: "ROUTINE_FIRE",
          type: "durable_object_namespace",
          class_name: "RoutineFire",
          namespace_id: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        },
        ...[
          "SESSION_SECRET",
          "LOGIN_PASSWORD_HASH",
          "REGISTRATION_PASSWORD_HASH",
        ].map((name) => ({ name, type: "secret_text" })),
      ],
    };
    const originalFetch = globalThis.fetch;
    let unexpectedFetch = 0,
      posts = 0,
      currentChecks = 0,
      moduleCount = 0;
    globalThis.fetch = () => {
      unexpectedFetch++;
      throw Error("real-network-forbidden");
    };
    t.after(() => {
      globalThis.fetch = originalFetch;
    });
    const result = await uploadRetainedCodeVersion({
      configPath,
      before,
      expectedCommit,
      expectedVersion,
      async beforeUpload() {
        currentChecks++;
      },
      async request(url, init) {
        posts++;
        assert.equal(url, endpoint);
        assert.equal(init.method, "POST");
        assert.equal(init.redirect, "error");
        const form = init.body;
        assert.equal(form instanceof FormData, true);
        const metadata = JSON.parse(form.get("metadata"));
        assert.equal(metadata.keep_assets, true);
        assert.equal(Object.hasOwn(metadata, "migrations"), false);
        assert.deepEqual(
          metadata.bindings.find((row) => row.name === "ROUTINE_FIRE"),
          { name: "ROUTINE_FIRE", type: "inherit" },
        );
        assert.deepEqual(metadata.assets, {
          config: { run_worker_first: true },
        });
        assert.deepEqual(metadata.bindings, [
          ...before.bindings
            .map((row) => row.name)
            .sort()
            .map((name) => ({ name, type: "inherit" })),
          ...additions,
        ]);
        assert.deepEqual(metadata.keep_bindings.sort(), [
          "json",
          "plain_text",
          "secret_key",
          "secret_text",
        ]);
        assert.deepEqual(metadata.annotations, {
          "workers/tag": expectedVersion,
          "workers/message": `Approved code-only ${expectedVersion} ${expectedCommit}`,
        });
        assert.equal(form.get(metadata.main_module) instanceof File, true);
        assert.equal(
          form.get(metadata.main_module).type,
          "application/javascript+module",
        );
        moduleCount = [...form.keys()].filter(
          (name) => name !== "metadata",
        ).length;
        assert.ok(moduleCount >= 1);
        return Response.json({
          success: true,
          result: { id: candidateId },
          errors: [],
        });
      },
    });
    assert.equal(result, candidateId);
    assert.equal(posts, 1);
    assert.equal(currentChecks, 1);
    assert.equal(unexpectedFetch, 0);
    t.diagnostic(
      JSON.stringify({
        realWranglerDryRuns: 1,
        fakePosts: posts,
        currentChecks,
        moduleCount,
        unexpectedControllerFetches: unexpectedFetch,
        existingDurableObjectInherited: true,
        migrationMetadataUploaded: false,
      }),
    );
  },
);
