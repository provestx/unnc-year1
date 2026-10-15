// All account/API names below are protocol fixtures. Only disposable local
// SQLite, a synthetic Git checkout and Wrangler dry-run are exercised.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { stageReviewedProduction } from "../scripts/reviewed-stage-execution.mjs";
import { loadReviewedMigrationExecution } from "../scripts/reviewed-migration-execution.mjs";
import {
  createReviewedPublishReadPorts,
  verifyReviewedStageFiles,
} from "../scripts/reviewed-publish-execution.mjs";
import { patchConfig } from "../scripts/patch-production-config.mjs";
import { STATIC_FILES } from "../lib/app-routes.mjs";

const require = createRequire(import.meta.url);
const fixtureUrl = new URL(
  "./stage8-production-migrations.mjs",
  import.meta.url,
);
let fixtureSource = fs
  .readFileSync(fixtureUrl, "utf8")
  .replace('import test from "node:test";', "const test = () => {};")
  .replaceAll("import.meta.url", JSON.stringify(fixtureUrl.href))
  .replace(
    /^((?:import [^\n]*|}) from )"([^\"]+)";$/gm,
    (_all, prefix, specifier) =>
      prefix +
      '"' +
      (specifier.startsWith(".")
        ? new URL(specifier, fixtureUrl).href
        : specifier.startsWith("node:")
          ? specifier
          : pathToFileURL(require.resolve(specifier)).href) +
      '";',
  )
  .replace(
    "function gitMigrationFixture(t) {",
    "function gitMigrationFixture(t, extraFiles = {}) {",
  )
  .replace(
    "return { root, git, commit, files, sourceRevision: commit(files) };",
    "Object.assign(files, extraFiles); return { root, git, commit, files, sourceRevision: commit(files) };",
  )
  .replace(
    "async function executionFixture(t, production = false) {",
    "async function executionFixture(t, production = false, extraFiles = {}) {",
  )
  .replace(
    "const git = gitMigrationFixture(t),",
    "const git = gitMigrationFixture(t, extraFiles),",
  )
  .replace(
    "const assembly = f.assembly(),",
    "f.sqlite.prepare(\"INSERT INTO workbench_snapshot VALUES('personal',?)\").run(JSON.stringify({tasks:[],courses:[],fileAssets:{},previewAssets:{}})); const assembly = f.assembly(),",
  );
fixtureSource +=
  "\nexport { executionFixture };\n//# sourceURL=stage10-local-migration-fixture.mjs\n";
const { executionFixture } = await import(
  "data:text/javascript;base64," + Buffer.from(fixtureSource).toString("base64")
);

const account = "b47e61f0f5f8d4c78c85f941a07ffa50";
const worker = "unncstudy-workbench";
const database = "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6";
const active = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const candidate = "bbbbbbbb-bbbb-4bbb-abbb-bbbbbbbbbbbb";
const apiRoot = "https://api.cloudflare.com/client/v4/accounts/" + account;
const scriptPath = "/workers/scripts/" + worker;
const environmentPath =
  "/workers/services/" + worker + "/environments/production";
const actualExecute = promisify(execFile);

test("real publish composition stages actual retained dry-run modules through one synthetic version POST and keeps production closed", async (t) => {
  const originalEnvironment = process.env,
    originalCwd = process.cwd();
  const home = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage-composition-home-")),
  );
  process.env = {
    PATH: path.dirname(process.execPath) + ":/usr/bin:/bin",
    HOME: home,
    TMPDIR: home,
  };
  const networkMarker = path.join(home, "network-attempt"),
    networkGuard = path.join(home, "no-network.mjs");
  fs.writeFileSync(
    networkGuard,
    `import fs from 'node:fs'; import net from 'node:net'; import tls from 'node:tls'; import dns from 'node:dns'; const block=()=>{fs.writeFileSync(${JSON.stringify(networkMarker)},'blocked');throw new Error('synthetic dry-run network disabled')}; globalThis.fetch=block;net.connect=block;net.createConnection=block;net.Socket.prototype.connect=block;tls.connect=block;for(const name of ['lookup','resolve','resolve4','resolve6'])dns[name]=block;`,
  );
  t.after(() => {
    process.chdir(originalCwd);
    process.env = originalEnvironment;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const sourceFiles = {
    ".gitignore":
      "restore-config.json\n90-System/workbench/node_modules/\n90-System/workbench/dist/\n90-System/workbench/data/\n90-System/workbench/.sites-runtime/\n",
    "90-System/workbench/.gitignore":
      "node_modules/\ndist/\ndata/\n.sites-runtime/\n",
    "90-System/workbench/package.json": JSON.stringify({
      name: "synthetic-stage-composition",
      type: "module",
      scripts: { build: "node scripts/build.mjs" },
    }),
    "90-System/workbench/vite.config.ts": "export default {};\n",
    "90-System/workbench/scripts/build.mjs":
      "// Build execution is the explicit synthetic external boundary.\n",
    "90-System/workbench/cloud/worker.ts":
      "export default {fetch(){return new Response('synthetic stage')}};\n",
  };
  const packages = {};
  const packageNames = [
    "wrangler",
    "vite",
    "vinext",
    "@cloudflare/vite-plugin",
    "@vitejs/plugin-react",
    "@vitejs/plugin-rsc",
    "typescript",
    "esbuild",
    "workerd",
  ];
  for (const name of packageNames)
    packages["node_modules/" + name] = { version: "1.0.0" };
  sourceFiles["90-System/workbench/package-lock.json"] = JSON.stringify({
    lockfileVersion: 3,
    packages,
  });
  const f = await executionFixture(t, true, sourceFiles);
  const sourceCommit = f.git.sourceRevision;
  const reviewedStage2 = await loadReviewedMigrationExecution({
    ...f.input,
    production: true,
    review: { sourceRevision: sourceCommit },
  });
  f.git.git("checkout", "--detach", sourceCommit);
  const app = fs.realpathSync(path.join(f.git.root, "90-System/workbench"));
  process.chdir(app);
  const write = (name, raw) => {
    const destination = path.join(app, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, raw);
  };
  for (const name of packageNames)
    write(
      "node_modules/" + name + "/package.json",
      JSON.stringify({ name, version: "1.0.0" }),
    );
  for (const name of [
    "@esbuild/linux-x64/bin/esbuild",
    "@cloudflare/workerd-linux-64/bin/workerd",
  ])
    write("node_modules/" + name, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1]));
  const actualWrangler = fs.realpathSync(
    new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url),
  );
  fs.mkdirSync(path.join(app, "node_modules/wrangler/bin"), {
    recursive: true,
  });
  fs.symlinkSync(
    actualWrangler,
    path.join(app, "node_modules/wrangler/bin/wrangler.js"),
  );
  write(
    "data/cloud-settings.json",
    JSON.stringify({
      domain: "synthetic.example.invalid",
      database_id: database,
    }),
  );
  const baselineBindings = [
    { name: "DB", type: "d1", id: database },
    { name: "ASSETS", type: "assets" },
    { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
    ...[
      "REGISTRATION_PASSWORD_HASH",
      "LOGIN_PASSWORD_HASH",
      "SESSION_SECRET",
    ].map((name) => ({ name, type: "secret_text" })),
  ];
  let accepted = false,
    postedMetadata,
    postedModules = [];
  const calls = [];
  const ok = (result) => Response.json({ success: true, result });
  const fetcher = async (url, options = {}) => {
    assert.equal(typeof url, "string");
    const method = options.method ?? "GET";
    calls.push({ url, method });
    if (url === "https://unncstudy.online/api/public/app-version")
      return Response.json({ version: "v0.5.13", commit: "c".repeat(40) });
    assert.ok(
      url.startsWith(apiRoot + "/"),
      "only fixed synthetic CF routes are supported",
    );
    const pathname = url.slice(apiRoot.length);
    if (pathname === "/d1/database/" + database + "/query") {
      assert.equal(method, "POST");
      const query = JSON.parse(options.body);
      assert.match(query.sql, /^SELECT /);
      try {
        return ok([
          {
            success: true,
            results: f.sqlite.prepare(query.sql).all(...query.params),
          },
        ]);
      } catch (error) {
        return Response.json(
          { success: false, errors: [{ code: 7500, message: error.message }] },
          { status: 400 },
        );
      }
    }
    if (pathname === scriptPath + "/versions?bindings_inherit=strict") {
      assert.equal(method, "POST");
      assert.equal(accepted, false, "only one stage upload is allowed");
      const form = await new Response(options.body, {
        headers: {
          "content-type":
            options.headers["Content-Type"] ?? options.headers["content-type"],
        },
      }).formData();
      postedMetadata = JSON.parse(form.get("metadata"));
      postedModules = [...form].filter(([name]) => name !== "metadata");
      assert.equal(postedMetadata.keep_assets, true);
      assert.equal(postedMetadata.assets.config.run_worker_first, true);
      assert.equal(Object.hasOwn(postedMetadata.assets, "jwt"), false);
      for (const binding of baselineBindings)
        assert.ok(
          postedMetadata.bindings.some(
            (item) => item.name === binding.name && item.type === "inherit",
          ),
        );
      accepted = true;
      return ok({ id: candidate });
    }
    assert.equal(method, "GET", "metadata routes never receive mutations");
    if (pathname === scriptPath + "/deployments")
      return ok({
        deployments: [{ versions: [{ version_id: active, percentage: 100 }] }],
      });
    if (pathname === scriptPath + "/versions")
      return ok({ items: [{ id: accepted ? candidate : active }] });
    if (pathname === scriptPath + "/settings")
      return ok({
        bindings: baselineBindings,
        assets: { run_worker_first: true },
      });
    if (pathname === scriptPath + "/schedules")
      return ok({ schedules: [{ cron: "30 14 * * *" }] });
    if (pathname === environmentPath + "/routes?show_zonename=true")
      return ok([
        {
          pattern: "synthetic.example.invalid/*",
          zone_name: "example.invalid",
        },
      ]);
    if (
      pathname ===
      "/workers/domains?service=" + worker + "&environment=production"
    )
      return ok([]);
    if (pathname === environmentPath + "/subdomain")
      return ok({ enabled: false, previews_enabled: false });
    if (pathname === scriptPath + "/versions/" + active)
      return ok({ id: active, resources: { bindings: baselineBindings } });
    if (pathname === scriptPath + "/versions/" + candidate) {
      assert.equal(accepted, true);
      const effective = postedMetadata.bindings.map((binding) =>
        binding.type === "inherit"
          ? baselineBindings.find((item) => item.name === binding.name)
          : binding,
      );
      return ok({
        id: candidate,
        resources: { bindings: effective },
        annotations: postedMetadata.annotations,
      });
    }
    if (pathname === scriptPath + "/content/v2?version=" + candidate) {
      assert.equal(accepted, true);
      const form = new FormData();
      for (const [name, file] of postedModules) form.append(name, file);
      const response = new Response(form);
      response.headers.set("cf-entrypoint", postedMetadata.main_module);
      return response;
    }
    assert.fail("unhandled synthetic API path " + pathname);
  };
  let buildCalls = 0,
    dryRuns = 0;
  const execute = async (command, args, options) => {
    if (command === "npm") {
      assert.deepEqual(args, ["run", "build"]);
      assert.equal(options.env.CLOUDFLARE_DEPLOY, "1");
      buildCalls++;
      write(
        "dist/server/index.js",
        "export default {fetch(){return new Response('synthetic stage')}};\n",
      );
      write(
        "dist/client/_next/static/page.js",
        "export default 'synthetic public';\n",
      );
      for (const name of STATIC_FILES)
        write("dist/client" + name, "synthetic public asset");
      write(
        "dist/server/wrangler.json",
        JSON.stringify({
          name: worker,
          main: "index.js",
          no_bundle: true,
          compatibility_date: "2026-05-15",
          rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
          assets: {
            directory: "../client",
            binding: "ASSETS",
            run_worker_first: true,
          },
          d1_databases: [
            {
              binding: "DB",
              database_name: "unncstudy-personal",
              database_id: database,
            },
          ],
        }),
      );
      return { stdout: "synthetic build boundary\n", stderr: "" };
    }
    if (command === process.execPath) {
      assert.ok(
        args.includes("--dry-run"),
        "Wrangler may only run locally with dry-run",
      );
      dryRuns++;
    } else assert.equal(command, "/usr/bin/git");
    return actualExecute(
      command,
      command === process.execPath ? ["--import", networkGuard, ...args] : args,
      options,
    );
  };
  const result = await stageReviewedProduction({
    sourceCommit,
    expectedVersion: "1.0",
    reviewedStage2,
    patchConfig,
    execute,
    now: () => 100,
    ...createReviewedPublishReadPorts({
      env: { CLOUDFLARE_API_TOKEN: "synthetic-composition-token" },
      fetcher,
    }),
  });
  assert.equal(result.status, "HOLD");
  assert.equal(result.versionId, candidate);
  assert.equal(
    await verifyReviewedStageFiles(
      result.artifactRoot,
      result.stageFilesSha256,
    ),
    result.artifactRoot,
  );
  assert.equal(buildCalls, 1);
  assert.equal(dryRuns, 1);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(result.artifactRoot, "artifact-manifest.json")),
  );
  assert.ok(
    manifest.modules.some(
      (item) =>
        item.name.startsWith(".retained-frontend/") &&
        item.name.endsWith(".frontend-data"),
    ),
    "real Wrangler retains the generated hidden frontend directory",
  );
  assert.ok(manifest.modules.some((item) => item.name.endsWith("runtime.mjs")));
  assert.ok(manifest.modules.some((item) => item.name === "index.js"));
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM study_writer_lease").get().n,
    0,
  );
  const writes = calls.filter(
    ({ method, url }) => method !== "GET" && !url.includes("/d1/database/"),
  );
  assert.deepEqual(writes, [
    {
      method: "POST",
      url: apiRoot + scriptPath + "/versions?bindings_inherit=strict",
    },
  ]);
  assert.equal(
    JSON.parse(
      fs.readFileSync(path.join(result.artifactRoot, "stage-material.json")),
    ).trafficSelected,
    false,
  );
  assert.equal(
    Object.hasOwn(
      JSON.parse(
        fs.readFileSync(
          path.join(result.artifactRoot, "evidence-unapproved.json"),
        ),
      ),
      "approval",
    ),
    false,
  );
  assert.equal(
    fs.existsSync(networkMarker),
    false,
    "real Wrangler dry-run made no network attempt",
  );
});
