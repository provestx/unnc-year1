// Synthetic local audit against the fixed Stage6 intake source. No model or network.
import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  fixtureSchema,
  sqliteD1,
  principal,
  course,
  source,
  draft,
  pdfBytes,
  memoryStorage,
  taskAdapter,
  aliceId,
} from "../../../tests/stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, "../../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage6-flow-intake-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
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
let d1, repo, storage, service, calls, mf;
beforeEach(async () => {
  if (process.env.STAGE6_FLOW_D1 === "true") {
    const { Miniflare } = require("miniflare");
    mf = new Miniflare({
      modules: true,
      host: "127.0.0.1",
      port: 0,
      compatibilityDate: "2026-05-15",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["DB"],
      d1Persist: false,
      script:
        "export default { fetch() { return new Response('synthetic local audit'); } };",
      outboundService: () => {
        throw new Error("outbound disabled for synthetic audit");
      },
    });
    d1 = await mf.getD1Database("DB");
    await d1.batch(
      fixtureSchema
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => d1.prepare(s)),
    );
    await d1
      .prepare("INSERT INTO course_catalog VALUES(?,?)")
      .bind(course.courseId, JSON.stringify(course))
      .run();
  } else {
    d1 = sqliteD1();
    d1.db.exec(fixtureSchema);
    d1.db
      .prepare("INSERT INTO course_catalog VALUES(?,?)")
      .run(course.courseId, JSON.stringify(course));
  }
  repo = new IntakeRepository(d1);
  storage = memoryStorage();
  calls = 0;
  const tasks = d1.db
    ? taskAdapter(d1.db)
    : {
        async prepare() {
          throw new Error("unused confirmation port");
        },
        checks() {
          return [];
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
        calls++;
        return draft();
      },
    },
    validator: draftValidator,
    tasks,
    taskChecks: (plan) => tasks.checks(plan),
    now: () => new Date("2026-10-13T03:00:00.000Z"),
  });
});
afterEach(async () => {
  if (mf) {
    await mf.dispose();
    mf = null;
  } else d1.db.close();
});
const operation = (status) => ({
  contractVersion: "unnc-stage2-v1",
  operationId: crypto.randomUUID(),
  expectedRevision: status.revision,
  intakeId: status.intakeId,
});
const upload = () =>
  service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  });
async function ready() {
  const s = await upload();
  await service.process({
    intakeId: s.intakeId,
    revision: s.revision,
    attempt: s.attempt,
  });
  return service.status(principal(), s.intakeId);
}
function fulfilled(results) {
  return results.map((r) =>
    r.status === "fulfilled"
      ? { status: r.status, state: r.value.state }
      : { status: r.status, code: r.reason.code },
  );
}
// Force the legal D1 scheduling where both readers have the same pre-CAS row.
// The actual repository, SQL transaction, provider, and services remain in use.
function synchronizeFirstTwoLoads(intakeId) {
  const load = repo.load.bind(repo);
  let readers = 0,
    release;
  const barrier = new Promise((resolve) => {
    release = resolve;
  });
  repo.load = async (id) => {
    const value = await load(id);
    if (id === intakeId && readers < 2) {
      readers++;
      if (readers === 2) release();
      await barrier;
    }
    return value;
  };
}

test("same-operation concurrent draft returns a receipt or pending state for both callers", async () => {
  const s = await ready(),
    op = operation(s);
  synchronizeFirstTwoLoads(s.intakeId);
  const results = await Promise.allSettled([
    service.draft(principal(), op),
    service.draft(principal(), op),
  ]);
  console.log(
    "AUDIT same-draft",
    JSON.stringify({
      results: fulfilled(results),
      calls,
      operationState: (
        await repo.operation(aliceId, "/intake/draft", op.operationId)
      )?.state,
    }),
  );
  assert.equal(
    results.filter((r) => r.status === "rejected").length,
    0,
    "an identical in-flight operation must not be reported as a revision conflict",
  );
  assert.equal(calls, 1);
});

test("same-operation concurrent cancel returns the original cancellation receipt to both callers", async () => {
  const s = await ready(),
    op = operation(s);
  synchronizeFirstTwoLoads(s.intakeId);
  const results = await Promise.allSettled([
    service.cancel(principal(), op),
    service.cancel(principal(), op),
  ]);
  console.log(
    "AUDIT same-cancel",
    JSON.stringify({
      results: fulfilled(results),
      current: (await repo.load(s.intakeId)).status.state,
    }),
  );
  assert.equal(results.filter((r) => r.status === "rejected").length, 0);
  assert.deepEqual(results[0].value, results[1].value);
});

test("same-operation concurrent resume returns the original resume receipt to both callers", async () => {
  const cancelled = await service.cancel(principal(), operation(await ready()));
  const op = operation(cancelled);
  synchronizeFirstTwoLoads(cancelled.intakeId);
  const results = await Promise.allSettled([
    service.resume(principal(), op),
    service.resume(principal(), op),
  ]);
  console.log(
    "AUDIT same-resume",
    JSON.stringify({
      results: fulfilled(results),
      current: (await repo.load(cancelled.intakeId)).status.state,
    }),
  );
  assert.equal(results.filter((r) => r.status === "rejected").length, 0);
  assert.deepEqual(results[0].value, results[1].value);
});

test("resuming a cancelled intake cannot exceed the five-active-intake bound", async () => {
  const cancelled = await service.cancel(principal(), operation(await ready()));
  for (let i = 0; i < 5; i++) await upload();
  const before = await repo.usage(aliceId, "2026-10-13");
  let result, error;
  try {
    result = await service.resume(principal(), operation(cancelled));
  } catch (e) {
    error = e;
  }
  const after = await repo.usage(aliceId, "2026-10-13");
  console.log(
    "AUDIT capacity-resume",
    JSON.stringify({
      before,
      after,
      resultState: result?.state,
      errorCode: error?.code,
    }),
  );
  assert.ok(
    error,
    "the resume that would create a sixth active intake must be rejected atomically",
  );
  assert.equal(after.active, 5);
  assert.equal((await repo.load(cancelled.intakeId)).status.state, "cancelled");
});
