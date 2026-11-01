// Local SQLite and Miniflare D1; no production accounts or AI calls.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: manual task material is owner scoped, version checked, durable and replayable`, async (t) => {
    const api = await stage2Api(t, {
      additionalExports:
        'export {readOwnTaskDetail} from "./cloud/task-details.ts"; export {linkSiteTaskMaterial} from "./cloud/site-tasks.ts";',
    });
    const f = await runtimeFixture(t, { api, runtime });
    const migration = fs
      .readFileSync(
        new URL(
          "../cloud/migrations/0015-task-manual-material.sql",
          import.meta.url,
        ),
        "utf8",
      )
      .replace(/--[^\n]*/g, "")
      .trim();
    await f.run(migration);
    const ready = await f.upload(ALICE);
    const confirmed = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(ready),
    });
    assert.equal(confirmed.status, 200, await confirmed.clone().text());
    const material = (await confirmed.json()).materialVersionId;
    const create = {
      opId: crypto.randomUUID(),
      kind: "create",
      patch: {
        title: "Practice: chosen source",
        type: "事务",
        due: null,
        start: null,
        optional: false,
      },
    };
    const created = await f.call(ALICE, "/tasks/save", {
      method: "POST",
      input: create,
    });
    assert.equal(created.status, 200, await created.clone().text());
    const task = (await created.json()).task;
    const input = {
      kind: "link-material",
      opId: crypto.randomUUID(),
      pageId: task.id,
      baseVersion: task.version,
      materialVersionId: material,
    };
    const send = (actor, value = input) =>
      f.call(actor, "/tasks/save", { method: "POST", input: value });
    await assert.rejects(
      api.linkSiteTaskMaterial(
        { DB: f.DB },
        { tasks: [], courses: [] },
        input,
        { ownerId: ALICE, source: "provided" },
        [{ sql: "SELECT 0", bindings: [] }],
      ),
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM task_manual_material_links",
        ).first()
      ).n,
      0,
    );
    assert.equal(
      (await send(ALICE, { ...input, baseVersion: "stale" })).status,
      409,
    );
    assert.equal((await send(BOB)).status, 422);
    const bobCreated = await f.call(BOB, "/tasks/save", {
      method: "POST",
      input: { ...create, opId: crypto.randomUUID() },
    });
    assert.equal(bobCreated.status, 200);
    const bobTask = (await bobCreated.json()).task;
    assert.equal(
      (
        await send(BOB, {
          ...input,
          opId: crypto.randomUUID(),
          pageId: bobTask.id,
          baseVersion: bobTask.version,
        })
      ).status,
      422,
    );
    await f.run(
      "CREATE TRIGGER ignore_manual_link BEFORE INSERT ON task_manual_material_links BEGIN SELECT RAISE(IGNORE); END",
    );
    assert.equal((await send(ALICE)).status, 503);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) AS n FROM workbench_snapshot WHERE id=?",
        )
          .bind(`site-task-material-op:${ALICE}:${input.opId}`)
          .first()
      ).n,
      0,
    );
    await f.run("DROP TRIGGER ignore_manual_link");
    const [linked, concurrent] = await Promise.all([send(ALICE), send(ALICE)]);
    assert.equal(linked.status, 200, await linked.clone().text());
    assert.equal(concurrent.status, 200, await concurrent.clone().text());
    assert.equal((await linked.json()).materialVersionId, material);
    const replay = await send(ALICE);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).operationId, input.opId);
    assert.equal(
      (await send(ALICE, { ...input, materialVersionId: crypto.randomUUID() }))
        .status,
      409,
    );
    const count = await f.DB.prepare(
      "SELECT count(*) n FROM task_manual_material_links WHERE owner_id=? AND task_id=?",
    )
      .bind(ALICE, task.id)
      .first();
    assert.equal(count.n, 1);
    const detail = await api.readOwnTaskDetail(f.DB, ALICE, task, null);
    assert.equal(detail.source.materials[0].origin, "selected");
    assert.equal(detail.source.materials[0].materialVersionId, material);
    assert.deepEqual(detail.source.materials[0].pages, []);
    const foreign = await api.readOwnTaskDetail(f.DB, BOB, task, null);
    assert.equal(foreign.source.materials.length, 0);
    await f.DB.prepare(
      "UPDATE material_upload_receipts SET revoked_at='2026-11-01T00:00:00Z',payload=json_set(payload,'$.revokedAt','2026-11-01T00:00:00Z') WHERE owner_id=? AND version_id=?",
    )
      .bind(ALICE, material)
      .run();
    const withdrawn = await api.readOwnTaskDetail(f.DB, ALICE, task, null);
    assert.equal(withdrawn.source.materials[0].unavailable, true);
    assert.equal(withdrawn.source.materials[0].originalId, undefined);
    assert.equal((await send(ALICE)).status, 200);
    assert.equal(
      (await send(ALICE, { ...input, opId: crypto.randomUUID() })).status,
      422,
    );
  });
