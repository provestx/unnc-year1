import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  fixtureSchema,
  principal,
  course,
  source,
  draft,
  pdfBytes,
  memoryStorage,
  aliceId,
  bobId,
} from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-intake-d1-"));
const require = createRequire(path.join(app, "package.json"));
const { Miniflare } = require("miniflare");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
for (const [entry, name] of [
  ["cloud/intake/service.ts", "service"],
  ["cloud/intake/repository.ts", "repo"],
  ["lib/intake/validation.ts", "validation"],
])
  await build({
    entryPoints: [path.join(app, entry)],
    outfile: path.join(temp, name + ".mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
  });
const { IntakeService } = await import(
  pathToFileURL(path.join(temp, "service.mjs"))
);
const { IntakeRepository } = await import(
  pathToFileURL(path.join(temp, "repo.mjs"))
);
const { draftValidator } = await import(
  pathToFileURL(path.join(temp, "validation.mjs"))
);
let mf, db, repo, storage, service;
before(async () => {
  mf = new Miniflare({
    modules: true,
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    script:
      "import { createHash } from 'node:crypto'; export default {async fetch(){const h=createHash('sha256');h.update('synthetic');return new Response(h.digest('hex'));}}",
    d1Persist: path.join(temp, "d1"),
  });
  db = await mf.getD1Database("DB");
  await db.batch(
    fixtureSchema
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => db.prepare(s)),
  );
  await db
    .prepare("INSERT INTO course_catalog VALUES(?,?)")
    .bind(course.courseId, JSON.stringify(course))
    .run();
  repo = new IntakeRepository(db);
  storage = memoryStorage();
  const tasks = {
    async prepare(p, operationId, requestHash, inputTasks) {
      const id = "site-tasks:" + p.accountId;
      const current = await db
        .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind(id)
        .first();
      const old = current
        ? JSON.parse(current.payload)
        : { revision: "initial", tasks: [] };
      const nextStateRevision = crypto.randomUUID();
      return {
        ownerId: p.accountId,
        operationId,
        requestHash,
        expectedStateRevision: old.revision,
        nextStateRevision,
        taskIds: inputTasks.map((t) => t.draftTaskId),
        statements: inputTasks.length
          ? [
              {
                sql: "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE json_extract(workbench_snapshot.payload,'$.revision')=?",
                bindings: [
                  id,
                  JSON.stringify({
                    revision: nextStateRevision,
                    tasks: [...old.tasks, ...inputTasks],
                  }),
                  old.revision,
                ],
              },
            ]
          : [],
      };
    },
    async verify(plan) {
      if (!plan.taskIds.length) return;
      const row = await db
        .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind("site-tasks:" + plan.ownerId)
        .first();
      assert.equal(JSON.parse(row.payload).revision, plan.nextStateRevision);
    },
  };
  service = new IntakeService({
    repository: repo,
    storage,
    parser: {
      async parse() {
        return {
          mediaType: "application/pdf",
          pages: [{ page: 1, text: source }],
        };
      },
    },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        return draft();
      },
    },
    validator: draftValidator,
    tasks,
    taskChecks: (p) =>
      p.taskIds.length
        ? [
            {
              sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND json_extract(payload,'$.revision')=?) THEN 1 ELSE json('intake-test-invalid-task-cas') END AS verified",
              bindings: ["site-tasks:" + p.ownerId, p.nextStateRevision],
            },
          ]
        : [],
    now: () => new Date("2026-10-12T12:00:00Z"),
  });
});
after(async () => {
  await mf?.dispose();
  fs.rmSync(temp, { recursive: true, force: true });
});
async function ready(who) {
  let s = await service.upload(who, {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  });
  await service.process({
    intakeId: s.intakeId,
    revision: s.revision,
    attempt: s.attempt,
  });
  s = await service.status(who, s.intakeId);
  return service.draft(who, {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    expectedRevision: s.revision,
    intakeId: s.intakeId,
  });
}
const confirm = (s) => ({
  contractVersion: "unnc-stage2-v1",
  operationId: crypto.randomUUID(),
  intakeId: s.intakeId,
  expectedRevision: s.revision,
  draftRevision: s.draft.revision,
  classification: s.draft.value.classification,
  tasks: s.draft.value.tasks,
});

test("local Workers runtime supports incremental node:crypto hashing without credentials", async () => {
  const response = await mf.dispatchFetch("http://localhost/hash");
  assert.equal(
    await response.text(),
    "b3cc0475bb78a5026098858e9889acf666d31062d513d303314eca31d36e72f2",
  );
});
test("actual local D1 batch rolls back earlier writes when assertion fails after a zero-row CAS", async () => {
  await assert.rejects(
    db.batch([
      db.prepare("INSERT INTO workbench_snapshot VALUES('rollback-only','{}')"),
      db.prepare(
        "UPDATE material_intakes SET revision='zero' WHERE intake_id='missing'",
      ),
      db.prepare(
        "SELECT CASE WHEN EXISTS(SELECT 1 FROM material_intakes WHERE intake_id='missing' AND revision='zero') THEN 1 ELSE json('invalid-guard') END",
      ),
    ]),
  );
  assert.equal(
    await db
      .prepare("SELECT * FROM workbench_snapshot WHERE id='rollback-only'")
      .first(),
    null,
  );
});
test("actual local D1 concurrent same-byte uploads create independent versions and originals", async () => {
  const [a, b] = await Promise.all([
    ready(principal(aliceId)),
    ready(principal(bobId)),
  ]);
  const [ra, rb] = await Promise.all([
    service.confirm(principal(aliceId), confirm(a)),
    service.confirm(principal(bobId), confirm(b)),
  ]);
  assert.notEqual(ra.materialVersionId, rb.materialVersionId);
  assert.equal("contributor" in ra, false);
  assert.equal("contributor" in rb, false);
  assert.equal(
    (await db.prepare("SELECT count(*) n FROM material_versions").first()).n,
    2,
  );
  assert.equal(
    (await db.prepare("SELECT count(*) n FROM material_contributors").first())
      .n,
    0,
  );
  assert.equal(
    (await db.prepare("SELECT count(*) n FROM material_originals").first()).n,
    2,
  );
  assert.equal(
    (await repo.receipt(bobId, rb.materialVersionId)).accountId,
    bobId,
  );
});
test("actual local D1 same-operation concurrent confirmation returns exactly the stored receipt", async () => {
  const s = await ready(principal());
  const input = confirm(s);
  const [a, b] = await Promise.all([
    service.confirm(principal(), input),
    service.confirm(principal(), input),
  ]);
  assert.deepEqual(a, b);
  assert.deepEqual(await service.confirm(principal(), input), a);
});
