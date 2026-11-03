// Synthetic release configuration only. No network, credentials or user data.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STATIC_FILES } from "../lib/app-routes.mjs";
import { prepareContainerRelease, inheritActiveBindings } from "./prepare-container-release.mjs";

const app = path.resolve(import.meta.dirname, "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-container-release-check-"));
const office = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-office-image-"));
const image = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-image-build-"));
const hash = (value) => createHash("sha256").update(value).digest("hex");
const id = "00000000-0000-0000-0000-000000000001";
const bindings = [
  { name: "ASSETS", type: "assets" },
  { name: "DB", type: "d1" },
  { name: "MATERIAL_ORIGINALS", type: "r2_bucket" },
  { name: "MATERIAL_CLEAN", type: "r2_bucket" },
  { name: "SESSION_SECRET", type: "secret_text", value: "SYNTHETIC_MUST_NOT_COPY" },
  { name: "ACCOUNTS_ENABLED", type: "plain_text", text: "true" },
];
const active = { id, version: { resources: { bindings } } };
let prepared;
try {
  for (const dir of ["dist/server", "dist/client/_next/static", "data"])
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, "dist/server/index.js"), "export default {fetch(){return new Response()}}\n");
  fs.writeFileSync(path.join(root, "dist/client/_next/static/main.js"), "export default 1\n");
  for (const name of STATIC_FILES) {
    const file = path.join(root, "dist/client", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "synthetic");
  }
  fs.writeFileSync(path.join(root, "data/cloud-settings.json"), JSON.stringify({ domain: "example.invalid", database_id: "synthetic" }));
  const file = path.join(root, "dist/server/wrangler.json");
  fs.writeFileSync(file, JSON.stringify({ main: "index.js", assets: { directory: "../client" }, vars: {}, durable_objects: { bindings: [] }, migrations: [], d1_databases: [], r2_buckets: [] }));
  for (const name of ["Dockerfile", "runner.mjs", "server.mjs"]) {
    fs.copyFileSync(path.join(app, "services/large-office", name), path.join(office, name));
    fs.copyFileSync(path.join(app, "services/large-image", name), path.join(image, name));
  }
  fs.writeFileSync(path.join(office, "office-parser.mjs"), "synthetic");
  fs.writeFileSync(path.join(image, "preview.mjs"), "synthetic");
  fs.mkdirSync(path.join(image, "node_modules"));
  const files = ["Dockerfile", "preview.mjs", "runner.mjs", "server.mjs"].map((name) => ({ path: name, sha256: hash(fs.readFileSync(path.join(image, name))) }));
  const syntheticBaseline = { keep_vars: true, vars: { ACCOUNTS_ENABLED: "true" }, durable_objects: { bindings: [] } };
  assert.throws(() => inheritActiveBindings(structuredClone(syntheticBaseline), active, "00000000-0000-0000-0000-000000000002"));
  assert.throws(() => inheritActiveBindings(structuredClone(syntheticBaseline), { id, version: { resources: { bindings: [...bindings, { name: "LARGE_UPLOADS_ENABLED", type: "plain_text", text: "true" }] } } }, id));
  const declaredBaseline = { ...structuredClone(syntheticBaseline),
    d1_databases: [{ binding: "DB", database_id: "synthetic-db" }],
    durable_objects: { bindings: [{ name: "ROUTINE_FIRE", class_name: "RoutineFire" }] } };
  const declaredActive = { id, version: { resources: { bindings: bindings.map((row) => row.name === "DB" ? { ...row, id: "synthetic-db" } : row).concat([{ name: "ROUTINE_FIRE", type: "durable_object_namespace", class_name: "RoutineFire" }]) } } };
  const inherited = inheritActiveBindings(declaredBaseline, declaredActive, id);
  assert(!inherited.unsafe.bindings.some((row) => ["DB", "ROUTINE_FIRE"].includes(row.name)));
  assert.throws(() => inheritActiveBindings({ ...structuredClone(syntheticBaseline), d1_databases: [{ binding: "DB", database_id: "wrong" }] }, declaredActive, id));
  process.chdir(root);
  prepared = await prepareContainerRelease({
    active, latestVersionId: id,
    office: async () => ({ directory: office, parserSha256: hash("synthetic") }),
    image: async () => ({ directory: image, treeSha256: hash(JSON.stringify(files)) }),
  });
  const result = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(result.containers.length, 3);
  assert.equal(result.migrations.length, 3);
  assert.equal(result.unsafe.metadata.keep_assets, true);
  assert.equal(result.unsafe.metadata.assets.config.run_worker_first, true);
  assert.equal(result.routes, undefined);
  assert.equal(result.triggers, undefined);
  assert.equal(result.vars.LARGE_UPLOADS_ENABLED, undefined);
  for (const name of ["DB", "MATERIAL_ORIGINALS", "MATERIAL_CLEAN", "SESSION_SECRET"])
    assert(result.unsafe.bindings.some((row) => row.name === name && row.type === "inherit"));
  assert(!JSON.stringify(result).includes("SYNTHETIC_MUST_NOT_COPY"));
  console.log("Synthetic container configuration and binding retention verified; no production operation performed.");
} finally {
  prepared?.cleanup();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(office, { recursive: true, force: true });
  fs.rmSync(image, { recursive: true, force: true });
}
