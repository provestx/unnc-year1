import path from "node:path";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
const root = path.resolve(import.meta.dirname, ".."),
  req = createRequire(root + "/package.json"),
  { build } = createRequire(req.resolve("wrangler/package.json"))("esbuild");
const dir = fs.mkdtempSync("/tmp/calendar-provenance-review-");
await build({
  stdin: {
    resolveDir: root,
    loader: "ts",
    contents: `export * from './lib/learning/calendar-provenance';export {boundedLearningJson}from'./lib/learning/response-capacity';export {readCalendarProvenance}from'./cloud/learning/calendar-provenance';`,
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: dir + "/projection.mjs",
});
const {
  projectCalendarActivity,
  calendarProvenanceSchema,
  calendarTaskSource,
  boundedLearningJson,
  readCalendarProvenance,
  CALENDAR_RESPONSE_MAX_BYTES,
} = await import(pathToFileURL(dir + "/projection.mjs"));
const owner = randomUUID(),
  m = randomUUID(),
  s = randomUUID(),
  date = "2026-10-30",
  zero = {
    answered: 0,
    dontKnow: 0,
    pending: 0,
    guidedAnswered: 0,
    guidedPending: 0,
  };
const deleted = {
  ownerId: owner,
  materials: [],
  activeSessionIds: [],
  taskSources: [],
};
const legacy = projectCalendarActivity(
  { [date]: { ...zero, answered: 3 } },
  deleted,
);
const linked = projectCalendarActivity(
  {
    [date]: {
      ...zero,
      answered: 3,
      sources: [{ ...zero, answered: 3, materialVersionId: m, sessionId: s }],
    },
  },
  deleted,
);
assert.equal(Object.keys(linked).length, 0);
assert.deepEqual(legacy, {});
const live = {
  ownerId: owner,
  materials: [{ materialVersionId: m, title: "Own material", courseId: null }],
  activeSessionIds: [s],
  taskSources: [{ taskId: "multi", materialVersionIds: [m, randomUUID()] }],
};
assert.deepEqual(calendarTaskSource({ id: "manual", notion: "" }, live), {
  visible: true,
  label: "手动添加 · 无关联资料",
});
assert.deepEqual(calendarTaskSource({ id: "multi" }, live), {
  visible: true,
  label: "来源：Own material",
});
const manuallyShared = {
  ...live,
  taskSources: [{ taskId: "multi", materialVersionIds: [randomUUID()] }],
  taskManualSources: [
    { taskId: "multi", materialVersionIds: [m] },
    { taskId: "manual", materialVersionIds: [randomUUID()] },
    { taskId: "review", materialVersionIds: [m] },
  ],
};
assert.deepEqual(calendarTaskSource({ id: "multi" }, manuallyShared), {
  visible: true,
  label: "来源：Own material",
});
assert.equal(
  calendarTaskSource({ id: "manual" }, manuallyShared).visible,
  true,
);
assert.deepEqual(
  calendarTaskSource(
    { id: "manual" },
    {
      ...manuallyShared,
      taskManualSources: [{ taskId: "manual", materialVersionIds: [m] }],
    },
  ),
  { visible: true, label: "来源：Own material" },
);
assert.deepEqual(calendarTaskSource({ id: "manual" }, manuallyShared), {
  visible: true,
  label: "来源资料已不可用",
});
assert.equal(
  calendarTaskSource(
    {
      id: "review",
      reviewLink: { materialVersionId: randomUUID(), sessionId: s },
    },
    manuallyShared,
  ).visible,
  true,
);
assert.equal(
  calendarTaskSource(
    {
      id: "archived",
      reviewLink: { materialVersionId: m, sessionId: randomUUID() },
    },
    live,
  ).visible,
  false,
);
assert.equal(
  calendarTaskSource(
    {
      id: "removed",
      reviewLink: { materialVersionId: randomUUID(), sessionId: s },
    },
    live,
  ).visible,
  false,
);
const materials = Array.from({ length: 1000 }, () => ({
  materialVersionId: randomUUID(),
  title: "中".repeat(200),
  courseId: null,
}));
const large = calendarProvenanceSchema.parse({
  ownerId: owner,
  materials,
  activeSessionIds: Array.from({ length: 10000 }, () => randomUUID()),
  taskSources: Array.from({ length: 10000 }, () => ({
    taskId: "site_" + randomUUID(),
    materialVersionIds: [m],
  })),
});
const wire = JSON.stringify({
  contractVersion: "unnc-stage2-v1",
  calendar: {
    from: date,
    to: date,
    coverage: "partial",
    activity: {},
    provenance: large,
  },
});
let byteRejected = false;
try {
  await boundedLearningJson(
    new Response(wire, { headers: { "Content-Type": "application/json" } }),
  );
} catch {
  byteRejected = true;
}
const bindings = [];
const db = {
  prepare(sql) {
    return {
      async first() {
        return null;
      },
      bind(ownerId) {
        bindings.push({ sql, ownerId });
        return {
          async all() {
            return {
              success: true,
              results: sql.includes("private_learning_sessions")
                ? [{ session_id: s, material_version_id: m }]
                : [{ task_id: "site_t", material_version_id: m }],
            };
          },
        };
      },
    };
  },
};
const projected = await readCalendarProvenance(db, owner, async (ids) => {
  assert.deepEqual(ids, [m]);
  return [{ materialVersionId: m, filename: "Own material", courseId: null }];
});
assert.equal(projected.ownerId, owner);
assert.ok(bindings.every((b) => b.ownerId === owner));
const inactive = Array.from({ length: 100 }, () => randomUUID());
const manySourcesDb = {
  prepare(sql) {
    return {
      async first() {
        return null;
      },
      bind() {
        return {
          async all() {
            return {
              success: true,
              results:
                sql.includes("private_learning_sessions") ||
                sql.includes("task_manual_material_links")
                  ? []
                  : [...inactive, m].map((id) => ({
                      task_id: "multi",
                      material_version_id: id,
                    })),
            };
          },
        };
      },
    };
  },
};
const bounded = await readCalendarProvenance(manySourcesDb, owner, async () => [
  { materialVersionId: m, filename: "Own material", courseId: null },
]);
assert.equal(bounded.taskSources[0].materialVersionIds.length, 100);
assert.ok(bounded.taskSources[0].materialVersionIds.includes(m));
assert.deepEqual(calendarTaskSource({ id: "multi" }, bounded), {
  visible: true,
  label: "来源：Own material（仅显示部分来源）",
});
await boundedLearningJson(
  new Response(wire, { headers: { "Content-Type": "application/json" } }),
  CALENDAR_RESPONSE_MAX_BYTES,
);
let capacityLoaderCalls = 0;
const capacityDb = {
  prepare(sql) {
    return {
      async first() {
        return null;
      },
      bind() {
        return {
          async all() {
            return {
              success: true,
              results: sql.includes("private_learning_sessions")
                ? Array.from({ length: 10000 }, () => ({
                    session_id: randomUUID(),
                    material_version_id: randomUUID(),
                  }))
                : [
                    {
                      task_id: "site_extra",
                      material_version_id: randomUUID(),
                    },
                  ],
            };
          },
        };
      },
    };
  },
};
await assert.rejects(
  readCalendarProvenance(capacityDb, owner, async () => {
    capacityLoaderCalls++;
    return [];
  }),
  (error) => error.code === "UNAVAILABLE" && error.status === 503,
);
assert.equal(capacityLoaderCalls, 0);
const evidence = {
  capacityUnionRejectedAs503: true,
  calendarSpecific24MiBAccepts: true,
  linkedDeletedSourcesRemoved: true,
  missingSourceCountersKept: legacy[date]?.answered ?? null,
  validSchemaPayloadBytes: Buffer.byteLength(wire),
  default1MiBBoundRejects: byteRejected,
  dbQueriesBoundOwner: bindings.every((b) => b.ownerId === owner),
};
fs.writeFileSync(
  "/tmp/ux-review-calendar-provenance-result.json",
  JSON.stringify(evidence, null, 2),
);
console.log(JSON.stringify(evidence));
