// Exercise the B operator orchestration with real parsers, migration ledger,
// retention and metadata guards. All external IO below is synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { loadReviewedMigrationExecution } from "../scripts/reviewed-migration-execution.mjs";
import { migrateStage2Schema } from "../scripts/migrate-cloud.mjs";
import {
  migrationDigest,
  migrationDataSnapshot,
  assertMigrationDataPreserved,
} from "../scripts/production-migration-ledger.mjs";
import { readProductionReleaseState } from "../scripts/production-release-state.mjs";
import { readProductionTaskState } from "../scripts/production-task-preflight.mjs";
import {
  proposeReviewedResourceBindingDelta,
  registerReviewedResourceBindingDelta,
  materialR2Additions,
  stage2VariableAdditions,
} from "../scripts/reviewed-resource-binding-delta.mjs";
import {
  createProductionResourceMetadataReader,
  createProductionBucketInventoryReader,
  readProductionResourceBindingObservation,
} from "../scripts/production-resource-metadata-reader.mjs";
import { patchConfig } from "../scripts/patch-production-config.mjs";
import { verifyPublicRelease } from "../scripts/public-release-verification.mjs";
import { STATIC_FILES } from "../lib/app-routes.mjs";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const { build: bundle } = createRequire(
  require.resolve("wrangler/package.json"),
)("esbuild");
const fixtureUrl = new URL(
  "./stage8-production-migrations.mjs",
  import.meta.url,
);
const fixtureSource =
  fs
    .readFileSync(fixtureUrl, "utf8")
    .replace(
      'import test from "node:test";',
      "const test = Object.assign(() => {}, { beforeEach() {}, afterEach() {} });",
    )
    .replaceAll("import.meta.url", JSON.stringify(fixtureUrl.href))
    .replace(
      /^((?:import [^\n]*|}) from )"([^\"]+)";$/gm,
      (_all, prefix, name) =>
        prefix +
        '"' +
        (name.startsWith(".")
          ? new URL(name, fixtureUrl).href
          : name.startsWith("node:")
            ? name
            : pathToFileURL(require.resolve(name)).href) +
        '";',
    )
    .replace(
      "const assembly = f.assembly(),",
      "f.sqlite.prepare(\"INSERT INTO workbench_snapshot VALUES('personal',?)\").run(JSON.stringify({tasks:[],courses:[],fileAssets:{},previewAssets:{}})); const assembly = f.assembly(),",
    ) +
  "\nexport { executionFixture };\n//# sourceURL=operator-synthetic-migration-fixture.mjs\n";
const { executionFixture } = await import(
  "data:text/javascript;base64," + Buffer.from(fixtureSource).toString("base64")
);
const accountId = "b47e61f0f5f8d4c78c85f941a07ffa50";
const workerName = "unncstudy-workbench";
const databaseId = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const oldId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const newId = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const oldCommit = "c".repeat(40);
const apiRoot = "https://api.cloudflare.com/client/v4/accounts/" + accountId;
const script = "/workers/scripts/" + workerName;
const environment =
  "/workers/services/" + workerName + "/environments/production";

for (const metadataDrift of [false, true])
  test(`B operator applies seven real migrations and ${metadataDrift ? "reports rollback unverified when non-versioned settings remain changed" : "publishes once through real independent binding and state guards"}`, async (t) => {
    const previousEnvironment = process.env,
      previousFetch = globalThis.fetch,
      previousCwd = process.cwd(),
      previousLog = console.log;
    const temporary = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "unnc-operator-combination-")),
    );
    process.env = {
      PATH: "/usr/bin:/bin",
      HOME: temporary,
      TMPDIR: temporary,
      CLOUDFLARE_API_TOKEN: "synthetic-operator-token",
    };
    globalThis.fetch = async () => {
      throw new Error("Unconfigured synthetic HTTP boundary");
    };
    const logs = [];
    console.log = (...values) => logs.push(values.join(" "));
    t.after(() => {
      process.chdir(previousCwd);
      process.env = previousEnvironment;
      globalThis.fetch = previousFetch;
      console.log = previousLog;
      fs.rmSync(temporary, { recursive: true, force: true });
    });
    const f = await executionFixture(t, true),
      expectedCommit = f.git.sourceRevision;
    const baselineBindings = [
      { name: "DB", type: "d1", id: databaseId },
      { name: "ASSETS", type: "assets" },
      { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
      ...[
        "REGISTRATION_PASSWORD_HASH",
        "LOGIN_PASSWORD_HASH",
        "SESSION_SECRET",
      ].map((name) => ({ name, type: "secret_text" })),
    ];
    const additions = [...materialR2Additions, ...stage2VariableAdditions];
    const calls = [],
      events = [];
    let activeId = oldId,
      accepted = false,
      settingsChanged = false,
      postedMetadata;
    const ok = (result) => Response.json({ success: true, result });
    const publicResponse = (url) => {
      const currentVersion = activeId === newId ? "1.0" : "v0.5.13",
        currentCommit = activeId === newId ? expectedCommit : oldCommit;
      const headers = new Headers({
        "X-Workbench-Version": currentVersion,
        "X-Workbench-Commit": currentCommit,
      });
      if (url.pathname === "/api/public/app-version")
        return Response.json(
          { version: currentVersion, commit: currentCommit },
          { headers },
        );
      if (url.pathname === "/auth/login")
        return new Response("synthetic login", { headers });
      if (url.pathname === "/auth/register") {
        headers.set(
          "Set-Cookie",
          "__Host-workbench-csrf=synthetic; Path=/; HttpOnly; Secure; SameSite=Strict",
        );
        return new Response(
          '<input name="registrationPassword" required minlength="8">',
          { headers },
        );
      }
      if (url.pathname === "/api/local/history/capabilities")
        return new Response("unauthorized", { status: 401, headers });
      if (url.pathname === "/auth/reset" && !url.search) {
        for (const [key, value] of Object.entries({
          "Set-Cookie":
            "__Host-workbench-csrf=" +
            "a".repeat(64) +
            "; Path=/; HttpOnly; Secure; SameSite=Strict",
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
          "X-Robots-Tag": "noindex, nofollow",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy":
            "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
        }))
          headers.set(key, value);
        return new Response(
          '<input name="password" type="password" minlength="8" maxlength="128" required><input name="confirmPassword" type="password" minlength="8" maxlength="128" required>',
          { headers },
        );
      }
      if (
        [
          "/auth/reset-accounts",
          "/auth/reset-links",
          "/auth/password-reset",
        ].includes(url.pathname)
      )
        return Response.json(
          { error: "请先登录工作台" },
          { status: 401, headers },
        );
      if (url.pathname === "/auth/reset")
        return new Response("invalid format", { status: 400, headers });
      assert.fail("unexpected public request " + url.pathname);
    };
    const request = async (input, options = {}) => {
      const url = new URL(input),
        method = options.method ?? "GET";
      calls.push({ url: url.href, method });
      if (url.origin === "https://salistudy.com") return publicResponse(url);
      assert.ok(url.href.startsWith(apiRoot + "/"));
      const route = url.href.slice(apiRoot.length);
      if (route === "/d1/database/" + databaseId + "/query") {
        assert.equal(method, "POST");
        const query = JSON.parse(options.body);
        assert.match(
          query.sql,
          /^SELECT /,
          "HTTP DB access is always read-only",
        );
        try {
          return ok([
            {
              success: true,
              results: f.sqlite.prepare(query.sql).all(...query.params),
            },
          ]);
        } catch (error) {
          return Response.json(
            {
              success: false,
              errors: [{ code: 7500, message: error.message }],
            },
            { status: 400 },
          );
        }
      }
      if (route === script + "/versions?bindings_inherit=strict") {
        assert.equal(method, "POST");
        assert.equal(accepted, false);
        assert.equal(
          f.sqlite
            .prepare("SELECT count(*) n FROM workbench_migration_journal")
            .get().n,
          7,
        );
        assert.equal(options.body instanceof FormData, true);
        postedMetadata = JSON.parse(options.body.get("metadata"));
        assert.equal(postedMetadata.keep_assets, true);
        assert.equal(postedMetadata.routes, undefined);
        assert.equal(postedMetadata.triggers, undefined);
        assert.deepEqual(postedMetadata.assets, {
          config: { run_worker_first: true },
        });
        assert.equal(Object.hasOwn(postedMetadata.assets, "jwt"), false);
        assert.deepEqual(
          postedMetadata.bindings.filter((row) => row.type !== "inherit"),
          additions,
        );
        for (const row of baselineBindings)
          assert.ok(
            postedMetadata.bindings.some(
              (entry) => entry.name === row.name && entry.type === "inherit",
            ),
          );
        events.push("upload");
        accepted = true;
        return ok({ id: newId });
      }
      assert.equal(method, "GET", "all other CF requests are metadata reads");
      const activeBindings =
        activeId === newId
          ? [...baselineBindings, ...additions]
          : baselineBindings;
      if (route === script + "/deployments")
        return ok({
          deployments: [
            { versions: [{ version_id: activeId, percentage: 100 }] },
          ],
        });
      if (route === script + "/versions")
        return ok({ items: [{ id: accepted ? newId : oldId }] });
      if (route === script + "/settings")
        return ok({
          bindings: activeBindings,
          assets: { run_worker_first: true },
        });
      if (route === script + "/schedules")
        return ok({
          schedules: [{ cron: settingsChanged ? "0 0 * * *" : "30 14 * * *" }],
        });
      if (route === environment + "/routes?show_zonename=true")
        return ok([{ pattern: "salistudy.com/*", zone_name: "salistudy.com" }]);
      if (
        route ===
        "/workers/domains?service=" + workerName + "&environment=production"
      )
        return ok([]);
      if (route === environment + "/subdomain")
        return ok({ enabled: false, previews_enabled: false });
      if (route === script + "/versions/" + oldId)
        return ok({ id: oldId, resources: { bindings: baselineBindings } });
      if (route === script + "/versions/" + newId)
        return ok({
          id: newId,
          resources: { bindings: [...baselineBindings, ...additions] },
          annotations: postedMetadata.annotations,
        });
      const bucket = route.match(
        /^\/r2\/buckets\/(unncstudy-private-(?:originals|clean))(.*)$/,
      );
      if (bucket) {
        if (bucket[2] === "")
          return ok({ name: bucket[1], storage_class: "Standard" });
        if (bucket[2] === "/domains/managed") return ok({ enabled: false });
        if (bucket[2] === "/domains/custom") return ok({ domains: [] });
      }
      assert.fail("unexpected metadata route " + route);
    };
    globalThis.fetch = request;
    const metadataReader = createProductionResourceMetadataReader({ request });
    const inventoryReader = createProductionBucketInventoryReader({ request });
    const before = {
      ...(await readProductionReleaseState()),
      protectedTaskState: await readProductionTaskState(),
    };
    const observed = await readProductionResourceBindingObservation(
      metadataReader,
      before,
    );
    const proposal = proposeReviewedResourceBindingDelta({
      sourceCommit: expectedCommit,
      baseline: before,
      preservedMetadata: observed.preservedMetadata,
    });
    const inventoryReceiptSha256 = {};
    for (const { bucket_name } of materialR2Additions)
      inventoryReceiptSha256[bucket_name] = migrationDigest(
        await inventoryReader.read(
          { accountId, bucketName: bucket_name },
          { signal: new AbortController().signal },
        ),
      );
    const approvals = Object.fromEntries(
      ["candidate", "applied"].map((phase) => [
        phase,
        {
          schemaVersion: "unnc-reviewed-resource-binding-action-v1",
          action: "add-exact-material-r2-bindings",
          accountId,
          workerName,
          sourceCommit: expectedCommit,
          baselineSha256: proposal.baselineSha256,
          proposalSha256: proposal.proposalSha256,
          phase,
          additions: proposal.additions,
          inventoryReceiptSha256,
          expiresAt: 1000,
        },
      ]),
    );
    const assembly =
      f.records[
        "release-reviews/assembly/" + f.anchor.assemblyApprovalId + ".json"
      ];
    const evidence = {
      method: "verified",
      summary: "SYNTHETIC ONLY: existing B operator actions",
      resourceBindingDelta: { proposal, approvals },
    };
    const evidenceHash = await f.api.releaseDigest(
      f.api.releaseCanonicalJson(evidence),
    );
    f.records[
      "release-reviews/evidence/sourceValidation/" + evidenceHash + ".json"
    ] = {
      binding: {
        approvalId: assembly.approvalId,
        sourceRevision: expectedCommit,
        manifestHash: assembly.manifestHash,
      },
      evidence,
    };
    assembly.evidence.sourceValidation = evidenceHash;
    const assemblyHash = await f.api.releaseDigest(
      f.api.releaseCanonicalJson(assembly),
    );
    for (const [name, record] of Object.entries(f.records))
      if (
        name.startsWith("release-reviews/admission/") ||
        name.startsWith("release-reviews/admission-operations/")
      )
        record.assemblyDigest = assemblyHash;
    const ports = await loadReviewedMigrationExecution({
      ...f.input,
      production: true,
      review: { sourceRevision: expectedCommit },
    });
    const authority = registerReviewedResourceBindingDelta({
      actionApprovalRoot: ports.bindingDeltaRoot,
      inventoryReader,
      now: () => 100,
    });
    const runtimePath = path.join(temporary, "external-boundaries.mjs");
    fs.writeFileSync(
      runtimePath,
      "export const runtime={};export const spawnSync=(...args)=>runtime.spawn(...args);export const compile=(...args)=>runtime.compile(...args);\n",
    );
    const runtimeUrl = pathToFileURL(runtimePath).href;
    const runtime = (await import(runtimeUrl)).runtime;
    runtime.spawn = (command, args) => {
      if (command === "git") {
        assert.deepEqual(args, ["ls-remote", "origin", "refs/heads/main"]);
        events.push("main");
        return { status: 0, stdout: expectedCommit + "\trefs/heads/main\n" };
      }
      assert.equal(command, process.execPath);
      assert.deepEqual(args.slice(0, 3), [
        "node_modules/wrangler/bin/wrangler.js",
        "versions",
        "deploy",
      ]);
      assert.ok([newId + "@100%", oldId + "@100%"].includes(args[3]));
      const selection = JSON.parse(
        fs.readFileSync(args[args.indexOf("--config") + 1], "utf8"),
      );
      assert.equal(selection.name, workerName);
      assert.equal(selection.routes, undefined);
      assert.equal(selection.triggers, undefined);
      if (args[3] === newId + "@100%") {
        events.push("deploy");
        activeId = newId;
        settingsChanged = metadataDrift;
      } else {
        events.push("rollback");
        activeId = oldId;
      }
      return { status: 0, stdout: "synthetic deploy\n" };
    };
    runtime.compile = async (command, args) => {
      assert.equal(command, process.execPath);
      assert.ok(args.includes("--dry-run"));
      events.push("compile");
      const config = JSON.parse(fs.readFileSync("dist/server/wrangler.json"));
      const form = new FormData();
      form.set(
        "metadata",
        JSON.stringify({
          main_module: config.main,
          compatibility_date: "2026-05-15",
          keep_assets: true,
          assets: { config: { run_worker_first: true } },
          keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
          annotations: {
            "workers/tag": "1.0",
            "workers/message": "Approved code-only 1.0 " + expectedCommit,
          },
          bindings: [
            { name: "DB", type: "d1", id: databaseId },
            { name: "ASSETS", type: "assets" },
            ...Object.entries(config.vars).map(([name, text]) => ({
              name,
              type: "plain_text",
              text,
            })),
            ...config.r2_buckets.map(({ binding, bucket_name }) => ({
              name: binding,
              type: "r2_bucket",
              bucket_name,
            })),
          ],
        }),
      );
      for (const name of [
        config.main,
        "index.js",
        ".retained-frontend/runtime.mjs",
      ])
        form.set(
          name,
          new File([fs.readFileSync(path.join("dist/server", name))], name, {
            type: "application/javascript+module",
          }),
        );
      for (const name of fs
        .readdirSync("dist/server/.retained-frontend")
        .filter((name) => name.endsWith(".frontend-data")))
        form.set(
          ".retained-frontend/" + name,
          new File(
            [
              fs.readFileSync(
                path.join("dist/server/.retained-frontend", name),
              ),
            ],
            ".retained-frontend/" + name,
            { type: "application/octet-stream" },
          ),
        );
      fs.writeFileSync(
        args[args.indexOf("--outfile") + 1],
        Buffer.from(await new Response(form).arrayBuffer()),
      );
      return { stdout: "synthetic compile boundary\n", stderr: "" };
    };
    const remotePath = path.join(app, "scripts/remote-code-release.mjs");
    const output = await bundle({
      entryPoints: [remotePath],
      write: false,
      bundle: true,
      platform: "node",
      format: "esm",
      logLevel: "silent",
      plugins: [
        {
          name: "only-external-operator-boundaries",
          setup(build) {
            build.onResolve({ filter: /^file:\/\// }, (args) => ({
              path: args.path,
              external: true,
            }));
            build.onResolve({ filter: /^node:child_process$/ }, (args) =>
              args.importer === remotePath
                ? { path: "child", namespace: "operator-boundary" }
                : undefined,
            );
            build.onResolve(
              { filter: /^\.\/upload-retained-code-version\.mjs$/ },
              () => ({ path: "upload", namespace: "operator-boundary" }),
            );
            build.onLoad(
              { filter: /.*/, namespace: "operator-boundary" },
              ({ path: kind }) => ({
                contents:
                  kind === "child"
                    ? `export {spawnSync} from ${JSON.stringify(runtimeUrl)};`
                    : `import {uploadRetainedCodeVersion as actual} from ${JSON.stringify(pathToFileURL(path.join(app, "scripts/upload-retained-code-version.mjs")).href)};import {compile} from ${JSON.stringify(runtimeUrl)};export const uploadRetainedCodeVersion=options=>actual({...options,execute:compile});`,
              }),
            );
            build.onResolve({ filter: /^\./ }, (args) =>
              args.importer === remotePath
                ? {
                    path: pathToFileURL(
                      path.resolve(path.dirname(remotePath), args.path),
                    ).href,
                    external: true,
                  }
                : undefined,
            );
          },
        },
      ],
    });
    const { publishOperatorRetainedProduction } = await import(
      "data:text/javascript;base64," +
        Buffer.from(output.outputFiles[0].contents).toString("base64")
    );
    const working = path.join(temporary, "app");
    fs.mkdirSync(working);
    process.chdir(working);
    const write = (name, bytes) => {
      fs.mkdirSync(path.dirname(name), { recursive: true });
      fs.writeFileSync(name, bytes);
    };
    write(
      "data/cloud-settings.json",
      JSON.stringify({
        domain: "salistudy.com",
        legacy_domain: "unncstudy.online",
        database_id: databaseId,
      }),
    );
    const initialData = await migrationDataSnapshot(ports.db);
    await ports.lease("acquire", ports.leaseOwner);
    try {
      const publish = () =>
        publishOperatorRetainedProduction({
          expectedCommit,
          expectedVersion: "1.0",
          request,
          bindingDelta: {
            proposal: ports.bindingDeltaProposal,
            authority,
            reader: metadataReader,
          },
          assertLease: async () => {
            events.push("lease");
            await ports.lease("renew", ports.leaseOwner);
            await ports.assertLease();
          },
          build: () => {
            events.push("build");
            write(
              "dist/server/index.js",
              "export default {fetch(){return new Response('synthetic operator')}};\n",
            );
            write(
              "dist/client/_next/static/page.js",
              "export default 'synthetic';\n",
            );
            for (const name of STATIC_FILES)
              write("dist/client" + name, "synthetic public file");
            write(
              "dist/server/wrangler.json",
              JSON.stringify({
                name: workerName,
                account_id: accountId,
                main: "index.js",
                compatibility_date: "2026-05-15",
                assets: {
                  directory: "../client",
                  binding: "ASSETS",
                  run_worker_first: true,
                },
                d1_databases: [
                  {
                    binding: "DB",
                    database_id: databaseId,
                    database_name: "unncstudy-personal",
                  },
                ],
              }),
            );
          },
          patchConfig: () => patchConfig({ approve1_0Bindings: true }),
          migrate: async () => {
            events.push("migrate");
            const result = await migrateStage2Schema(ports);
            assert.equal(result.schema.complete, true);
            assert.equal(result.receipts.length, 7);
          },
          verifyPublicRelease: () =>
            verifyPublicRelease({
              domain: "salistudy.com",
              legacy_domain: "unncstudy.online",
              expectedVersion: "1.0",
              expectedCommit,
              fetchImpl: request,
              log: () => {},
            }),
        });
      if (metadataDrift)
        await assert.rejects(
          publish(),
          (error) => error.code === "RETAINED_ROLLBACK_UNVERIFIED",
        );
      else await publish();
    } finally {
      await ports.lease("release", ports.leaseOwner);
    }
    assert.equal(activeId, metadataDrift ? oldId : newId);
    assert.equal(events.filter((event) => event === "upload").length, 1);
    assert.equal(events.filter((event) => event === "deploy").length, 1);
    assert.equal(
      events.filter((event) => event === "rollback").length,
      metadataDrift ? 1 : 0,
    );
    if (metadataDrift) {
      assert.ok(logs.some((line) => line.includes('"rollback-unverified"')));
      assert.ok(logs.every((line) => !line.includes('"rollback-verified"')));
    }
    assert.ok(events.indexOf("migrate") < events.indexOf("compile"));
    assert.ok(events.indexOf("compile") < events.indexOf("upload"));
    assert.ok(events.indexOf("upload") < events.indexOf("deploy"));
    assert.equal(
      f.sqlite
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .get().n,
      7,
    );
    assert.equal(
      f.sqlite.prepare("SELECT state FROM release_maintenance").get().state,
      "closed",
    );
    assert.equal(
      f.sqlite.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
      0,
    );
    assertMigrationDataPreserved(
      initialData,
      await migrationDataSnapshot(ports.db),
    );
    assert.deepEqual(
      calls.filter(
        ({ method, url }) => method !== "GET" && !url.includes("/d1/database/"),
      ),
      [
        {
          method: "POST",
          url: apiRoot + script + "/versions?bindings_inherit=strict",
        },
      ],
    );
    assert.equal(
      calls.some(({ url }) => url.includes("/content/")),
      false,
      "B operator path does not depend on C content proof",
    );
    assert.equal(
      logs.some((line) => line.includes("synthetic-operator-token")),
      false,
    );
  });
