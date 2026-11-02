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
        'export {readOwnTaskDetail} from "./cloud/task-details.ts"; export {linkSiteTaskMaterial,unlinkSiteTaskMaterial} from "./cloud/site-tasks.ts"; export {readCalendarProvenance} from "./cloud/learning/calendar-provenance.ts";',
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
    await f.run(
      fs
        .readFileSync(
          new URL(
            "../cloud/migrations/stage3-drafts/task-manual-material-unlink.sql",
            import.meta.url,
          ),
          "utf8",
        )
        .replace(/--[^\n]*/g, "")
        .trim(),
    );
    await f.DB.prepare(
      "INSERT INTO task_manual_material_unlinks(owner_id,task_id,material_version_id,state,updated_at,operation_id) VALUES(?,?,?,?,?,?)",
    )
      .bind(
        ALICE,
        task.id,
        material,
        "unlinked",
        "2026-11-02T00:00:00Z",
        crypto.randomUUID(),
      )
      .run();
    const hiddenDetail = await api.readOwnTaskDetail(f.DB, ALICE, task, null);
    assert.equal(hiddenDetail.source.materials.length, 0);
    await f.run(
      "CREATE TABLE IF NOT EXISTS private_learning_sessions(owner_id TEXT,session_id TEXT,state TEXT,payload TEXT)",
    );
    const calendar = await api.readCalendarProvenance(
      f.DB,
      ALICE,
      async () => [],
    );
    assert.equal(
      calendar.taskManualSources.some((item) => item.taskId === task.id),
      false,
    );
    await f.DB.prepare(
      "DELETE FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=?",
    )
      .bind(ALICE, task.id, material)
      .run();
    const restoredDetail = await api.readOwnTaskDetail(f.DB, ALICE, task, null);
    assert.equal(
      restoredDetail.source.materials[0].materialVersionId,
      material,
    );
    const unlink = {
      ...input,
      kind: "unlink-material",
      opId: crypto.randomUUID(),
    };
    const [removed, repeated] = await Promise.all([
      send(ALICE, unlink),
      send(ALICE, unlink),
    ]);
    assert.equal(removed.status, 200, await removed.clone().text());
    assert.equal(repeated.status, 200, await repeated.clone().text());
    assert.equal(
      (await api.readOwnTaskDetail(f.DB, ALICE, task, null)).source.materials
        .length,
      0,
    );
    assert.equal((await send(ALICE, input)).status, 200);
    assert.equal(
      (await api.readOwnTaskDetail(f.DB, ALICE, task, null)).source.materials
        .length,
      0,
      "old link replay must not restore the link",
    );
    assert.equal(
      (await send(ALICE, { ...unlink, materialVersionId: crypto.randomUUID() }))
        .status,
      409,
    );
    const relink = { ...input, opId: crypto.randomUUID() };
    await f.run(
      "CREATE TRIGGER ignore_unlink_delete BEFORE UPDATE ON task_manual_material_unlinks BEGIN SELECT RAISE(IGNORE); END",
    );
    assert.equal((await send(ALICE, relink)).status, 503);
    assert.equal(
      (await api.readOwnTaskDetail(f.DB, ALICE, task, null)).source.materials
        .length,
      0,
    );
    await f.run("DROP TRIGGER ignore_unlink_delete");
    assert.equal((await send(ALICE, relink)).status, 200);
    assert.equal(
      (await api.readOwnTaskDetail(f.DB, ALICE, task, null)).source.materials
        .length,
      1,
    );
    assert.equal((await send(ALICE, unlink)).status, 200);
    assert.equal(
      (await api.readOwnTaskDetail(f.DB, ALICE, task, null)).source.materials
        .length,
      1,
      "old unlink replay must not undo the later relink",
    );
    assert.equal(
      (await send(BOB, { ...unlink, opId: crypto.randomUUID() })).status,
      422,
    );
    const competingUnlink = { ...unlink, opId: crypto.randomUUID() };
    const competingLink = { ...input, opId: crypto.randomUUID() };
    const [unlinkResult, linkResult] = await Promise.all([
      send(ALICE, competingUnlink),
      send(ALICE, competingLink),
    ]);
    assert.ok([200, 409, 503].includes(unlinkResult.status));
    assert.ok([200, 409, 503].includes(linkResult.status));
    const states = await f.DB.prepare(
      "SELECT count(*) AS n FROM task_manual_material_unlinks WHERE owner_id=? AND task_id=? AND material_version_id=? AND state='unlinked'",
    )
      .bind(ALICE, task.id, material)
      .first();
    assert.ok(states.n === 0 || states.n === 1);
    if (states.n) {
      const restore = { ...input, opId: crypto.randomUUID() };
      assert.equal((await send(ALICE, restore)).status, 200);
    }

    // A observes a linked generation, pauses before committing; B unlinks,
    // then the owner explicitly re-links. A must not unlink the new generation.
    let unblock, reached;
    const paused = new Promise((resolve) => {
      reached = resolve;
    });
    const gate = new Promise((resolve) => {
      unblock = resolve;
    });
    const delayedDb = {
      prepare: f.DB.prepare.bind(f.DB),
      async batch(statements) {
        reached();
        await gate;
        return f.DB.batch(statements);
      },
    };
    const staleInput = { ...unlink, opId: crypto.randomUUID() };
    const stale = api.unlinkSiteTaskMaterial(
      { DB: delayedDb },
      { tasks: [], courses: [] },
      staleInput,
      { ownerId: ALICE, source: "provided" },
      [{ sql: "SELECT 1", bindings: [] }],
    );
    await paused;
    assert.equal(
      (await send(ALICE, { ...unlink, opId: crypto.randomUUID() })).status,
      200,
    );
    assert.equal(
      (await send(ALICE, { ...input, opId: crypto.randomUUID() })).status,
      200,
    );
    unblock();
    await assert.rejects(stale);
    assert.equal(
      (await api.readOwnTaskDetail(f.DB, ALICE, task, null)).source.materials
        .length,
      1,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) AS n FROM workbench_snapshot WHERE id=?",
        )
          .bind(`site-task-material-unlink-op:${ALICE}:${staleInput.opId}`)
          .first()
      ).n,
      0,
    );

    const foreign = await api.readOwnTaskDetail(f.DB, BOB, task, null);
    assert.equal(foreign.source.materials.length, 0);
    await f.DB.prepare(
      "UPDATE material_upload_receipts SET revoked_at='2026-11-01T00:00:00Z',payload=json_set(payload,'$.revokedAt','2026-11-01T00:00:00Z') WHERE owner_id=? AND version_id=?",
    )
      .bind(ALICE, material)
      .run();
    const withdrawn = await api.readOwnTaskDetail(f.DB, ALICE, task, null);
    assert.equal(withdrawn.source.materials.length, 0);
    assert.equal((await send(ALICE)).status, 200);
    assert.equal(
      (await send(ALICE, { ...input, opId: crypto.randomUUID() })).status,
      422,
    );
  });
