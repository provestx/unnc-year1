import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  syntheticProvider,
  textPdf,
  COURSE_ID,
} from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { personalMaterialsSchemaPlan } from "../scripts/personal-materials-schema-plan.mjs";
import {
  observeD1Failures,
  recordD1Catalog,
  recordUnexpectedNameResponse,
} from "./fixtures/d1-failure-diagnostics.mjs";
// Lazy page loaders are distinct closures. Compare both the eager evidence
// and the resolved page data rather than the identity of a function.
async function resolvedSource({ loadUnderstandingPages, ...source }) {
  return { ...source, pages: await loadUnderstandingPages?.() };
}
const id = () => crypto.randomUUID();
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function setup(t, runtime = "SQLite", personalSchema = true) {
  let modules, identity;
  const api = await stage2Api(t, {
    additionalExports: 'export * from "./cloud/learning/private-source.ts";',
  });
  const f = await runtimeFixture(t, {
    api,
    runtime,
    personalSchema,
    provider: {
      ...syntheticProvider,
      async classify(input) {
        const draft = await syntheticProvider.classify(input);
        return {
          ...draft,
          tasks: [],
          recallQuestions: [
            {
              prompt: "What is the synthetic source?",
              sources: draft.classification.evidence,
            },
          ],
        };
      },
    },
    async beforeRuntime({ run }) {
      for (const name of [
        "0009-private-learning.sql",
        "0010-owner-material-lifecycle.sql",
      ])
        for (const sql of stage3SchemaPlan(name).statements) await run(sql);
    },
    extendModules(ports, options, { DB, api }) {
      identity = ports.identity;
      modules = api.createStage2Modules(DB, ports, {
        ...options,
        materialLifecycle: true,
        learning: {},
      });
      return modules;
    },
  });
  if (runtime === "D1") {
    observeD1Failures(f.DB, { inPlace: true });
    await recordD1Catalog(
      f.DB,
      personalSchema ? "personal_fixture_catalog" : "legacy_fixture_catalog",
    );
  }
  return { ...f, modules, identity };
}
async function confirm(f, actor = ALICE, filename = "independent.pdf") {
  const status = await f.upload(actor, textPdf(), filename);
  const input = f.confirmation(status);
  const response = await f.call(actor, "/intake/confirm", {
    method: "POST",
    input,
    headers: { "X-Workbench-Material-Format": "personal-v1" },
  });
  assert.equal(response.status, 200, await response.clone().text());
  return { status, input, receipt: await response.json() };
}
const nameInput = (version, displayName, expectedRevision = null) => ({
  contractVersion: "unnc-stage2-v1",
  operationId: id(),
  materialVersionId: version,
  expectedRevision,
  displayName,
});
const nameCall = async (f, actor, input) => {
  const response = await f.call(actor, "/materials/name", {
    method: "POST",
    input,
  });
  await recordUnexpectedNameResponse(response);
  return response;
};
async function nameRead(f, actor, version) {
  const response = await f.call(
    actor,
    "/materials/name?materialVersionId=" + version,
  );
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: identical bytes stay independent per upload and account; same operation replays`, async (t) => {
    const f = await setup(t, runtime);
    const a = await confirm(f),
      b = await confirm(f),
      c = await confirm(f, BOB);
    assert.equal(
      new Set([a, b, c].map((x) => x.receipt.materialVersionId)).size,
      3,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_versions WHERE server_hash=?",
        )
          .bind(await f.api.bytesHash(textPdf()))
          .first()
      ).n,
      3,
    );
    const replay = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: a.input,
      headers: { "X-Workbench-Material-Format": "personal-v1" },
    });
    assert.deepEqual(await replay.json(), a.receipt);
    // Existing cached clients already send both metadata headers. They must
    // still receive the v1 strict DTO unless the new format is explicit.
    const legacyReplay = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: a.input,
    });
    assert.deepEqual(await legacyReplay.json(), {
      ...a.receipt,
      contributor: null,
    });
    const renamed = await nameCall(
      f,
      ALICE,
      nameInput(a.receipt.materialVersionId, "Private name"),
    );
    assert.equal(renamed.status, 200);
    for (const format of [undefined, "1", "personal-v2"]) {
      const legacyList = await (
        await f.call(ALICE, "/materials/mine", {
          headers: {
            "X-Workbench-Material-Details": "1",
            "X-Workbench-Material-Course": "1",
            ...(format ? { "X-Workbench-Material-Format": format } : {}),
          },
        })
      ).json();
      assert.equal(legacyList.materials.length, 2);
      for (const material of legacyList.materials) {
        assert.equal(material.contributor, null);
        assert.equal("displayName" in material, false);
        assert.equal("nameRevision" in material, false);
        assert.ok(material.courseId);
        assert.ok(material.originalId);
      }
    }
    const list = await (
      await f.call(ALICE, "/materials/mine", {
        headers: {
          "X-Workbench-Material-Details": "1",
          "X-Workbench-Material-Format": "personal-v1",
        },
      })
    ).json();
    assert.equal(list.materials.length, 2);
    assert.ok(list.materials.every((x) => !("contributor" in x)));
    assert.equal(
      list.materials.find(
        (x) => x.materialVersionId === a.receipt.materialVersionId,
      ).displayName,
      "Private name",
    );
    assert.equal(
      (
        await f.call(
          BOB,
          "/materials/original?originalId=" + a.status.receipt.originalId,
        )
      ).status,
      404,
    );
    const privateSource = f.api.createD1PrivateLearningSource(f.DB, f.storage, {
      materialLifecycle: true,
    });
    const bob = await f.identity.resolve(
      await f.request(BOB, "/learning/history"),
    );
    assert.equal(
      await privateSource.learningSourceSnapshot(
        bob,
        a.receipt.materialVersionId,
      ),
      null,
    );
    for (const [path, options] of [
      [
        "/materials/eligibility",
        {
          method: "POST",
          input: {
            contractVersion: "unnc-stage2-v1",
            materialVersionId: a.receipt.materialVersionId,
          },
        },
      ],
      [
        "/materials/clean-page?materialVersionId=" +
          a.receipt.materialVersionId +
          "&page=1",
        {},
      ],
    ])
      assert.equal((await f.call(ALICE, path, options)).status, 404);
  });
  test(`${runtime}: rename validates owner/CAS/idempotency; original and evidence stay immutable; trash restores alias`, async (t) => {
    const f = await setup(t, runtime);
    const a = await confirm(f);
    const version = a.receipt.materialVersionId;
    const before = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(a.status.intakeId)
      .first();
    const actor = await f.identity.resolve(
      await f.request(ALICE, "/learning/history"),
    );
    const snapshotBefore = await f.modules.materials.learningSourceSnapshot(
      actor,
      version,
    );
    const first = nameInput(version, "  My own title  ");
    const saved = await nameCall(f, ALICE, first);
    assert.equal(saved.status, 200, await saved.clone().text());
    const receipt = await saved.json();
    assert.equal(receipt.material.displayName, "My own title");
    assert.deepEqual(await (await nameCall(f, ALICE, first)).json(), receipt);
    assert.equal(
      (await nameCall(f, ALICE, { ...first, displayName: "changed payload" }))
        .status,
      409,
    );
    assert.equal(
      (await nameCall(f, ALICE, nameInput(version, "stale"))).status,
      409,
    );
    assert.equal(
      (await nameCall(f, BOB, nameInput(version, "theirs"))).status,
      404,
    );
    for (const displayName of ["   ", "a".repeat(201)])
      assert.equal(
        (
          await nameCall(
            f,
            ALICE,
            nameInput(version, displayName, receipt.material.revision),
          )
        ).status,
        422,
      );
    const second = nameInput(version, "Later name", receipt.material.revision);
    assert.equal((await nameCall(f, ALICE, second)).status, 200);
    assert.deepEqual(
      await (await nameCall(f, ALICE, first)).json(),
      receipt,
      "historic operation stays immutable",
    );
    assert.equal(
      (await nameRead(f, ALICE, version)).displayName,
      "Later name",
      "fresh current read wins over old replay",
    );
    const after = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(a.status.intakeId)
      .first();
    assert.equal(after.payload, before.payload);
    const snapshotAfter = await f.modules.materials.learningSourceSnapshot(
      actor,
      version,
    );
    assert.deepEqual(
      await resolvedSource(snapshotAfter),
      await resolvedSource(snapshotBefore),
      "aliases do not change immutable question/evidence source",
    );
    assert.equal(
      (await f.modules.materials.learningSourceMetadata(actor, version)).title,
      "Later name",
    );
    const withdrawal = await f.modules.materialLifecycle.withdraw(actor, {
      operationId: id(),
      materialVersionId: version,
      expectedRevision: null,
    });
    const renamedTrash = await nameCall(
      f,
      ALICE,
      nameInput(
        version,
        "Trash name",
        (await nameRead(f, ALICE, version)).revision,
      ),
    );
    assert.equal(renamedTrash.status, 200);
    assert.equal(
      (await f.modules.materialLifecycle.listTrash(actor))[0].displayName,
      "Trash name",
    );
    assert.equal(
      (await f.modules.materialLifecycle.read(actor, version)).displayName,
      "Trash name",
      "current reconciliation projects the same alias as trash",
    );
    await f.modules.materialLifecycle.restore(actor, {
      operationId: id(),
      materialVersionId: version,
      expectedRevision: withdrawal.material.revision,
    });
    const list = await f.modules.materialLibrary(actor);
    assert.equal(list[0].displayName, "Trash name");
    assert.equal(list[0].filename, "independent.pdf");
    const unfinished = await f.upload(ALICE);
    assert.equal(
      (await nameCall(f, ALICE, nameInput(id(), "unfinished"))).status,
      404,
    );
    assert.equal(unfinished.state, "awaiting_confirmation");
  });
  test(`${runtime}: local forward migration preserves historical IDs, child references and JSON bytes; failures roll back`, async (t) => {
    const f = await setup(t, runtime, false);
    const ready = await f.upload(ALICE);
    const input = f.confirmation(ready);
    const denied = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(denied.status, 503);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
    const version = id(),
      revision = id();
    const stored = {
      version: {
        materialId: version,
        materialVersionId: version,
        courseId: COURSE_ID,
        serverSha256: ready.receipt.serverSha256,
        canonicalSha256: null,
        byteLength: ready.receipt.byteLength,
        mediaType: "application/pdf",
        sourceUnit: "page",
        pageCount: 1,
        revision,
      },
      title: "Legacy immutable",
      manifest: {
        materialVersionId: version,
        revision,
        sanitizerVersion: "blocked-unverified-v1",
        state: "failed",
        pages: [
          {
            page: 1,
            state: "blocked",
            cleanRef: null,
            reason: "NO_VERIFIED_CLEAN_SOURCE",
          },
        ],
      },
      initial: null,
    };
    await f.run(
      "INSERT INTO material_versions VALUES(?,?,?,?,?,?)",
      version,
      version,
      COURSE_ID,
      ready.receipt.serverSha256,
      revision,
      JSON.stringify(stored, null, 2),
    );
    await f.run(
      "INSERT INTO material_initial_questions VALUES(?,?,?)",
      version,
      "historic-proof",
      JSON.stringify({
        immutable: "  evidence  ",
        original: ready.receipt.originalId,
      }),
    );
    const receipt = {
      ...ready.receipt,
      materialVersionId: version,
      committedAt: new Date().toISOString(),
      revokedAt: null,
    };
    await f.run(
      "UPDATE material_upload_receipts SET version_id=?,committed_at=?,payload=? WHERE receipt_id=?",
      version,
      receipt.committedAt,
      JSON.stringify(receipt),
      receipt.receiptId,
    );
    const tables = [
      "material_versions",
      "material_initial_questions",
      "material_upload_receipts",
      "material_intakes",
      "material_intake_operations",
      "material_model_calls",
    ];
    const capture = async () =>
      Object.fromEntries(
        await Promise.all(
          tables.map(async (table) => [
            table,
            (await f.DB.prepare("SELECT * FROM " + table).all()).results,
          ]),
        ),
      );
    const before = await capture();
    await assert.rejects(() =>
      f.DB.batch([
        ...personalMaterialsSchemaPlan().statements.map((sql) =>
          f.DB.prepare(sql),
        ),
        f.DB.prepare("SELECT json('forced-migration-failure')"),
      ]),
    );
    assert.equal(digest(await capture()), digest(before));
    assert.equal(
      await f.DB.prepare(
        "SELECT name FROM sqlite_schema WHERE name='material_personal_schema'",
      ).first(),
      null,
    );
    await f.DB.batch(
      personalMaterialsSchemaPlan().statements.map((sql) => f.DB.prepare(sql)),
    );
    assert.equal(digest(await capture()), digest(before));
    assert.deepEqual(
      (await f.DB.prepare("PRAGMA foreign_key_check").all()).results,
      [],
    );
    const next = await confirm(f);
    assert.notEqual(next.receipt.materialVersionId, version);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_versions WHERE version_id=?",
        )
          .bind(version)
          .first()
      ).payload,
      before.material_versions[0].payload,
    );
  });
  test(`${runtime}: lost rename response retries original operation; legacy confirmation projects metadata without rewriting stored receipt`, async (t) => {
    const f = await setup(t, runtime);
    const a = await confirm(f);
    const version = a.receipt.materialVersionId;
    const original = f.DB.batch;
    let dropped = false;
    f.DB.batch = async (statements) => {
      const result = await original(statements);
      if (
        !dropped &&
        statements.some((s) =>
          String(s.query ?? s.sql ?? "").includes(
            "INSERT INTO material_name_operations",
          ),
        )
      ) {
        dropped = true;
        throw Error("response lost");
      }
      return result;
    };
    const input = nameInput(version, "Recovered name");
    const response = await nameCall(f, ALICE, input);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_name_operations",
        ).first()
      ).n,
      1,
    );
    f.DB.batch = original;
    const old = {
      ...a.receipt,
      contributor: { accountId: BOB, displayName: "historical only" },
    };
    const bytes = JSON.stringify(old, null, 2);
    await f.run(
      "UPDATE material_intake_operations SET receipt=? WHERE actor_id=? AND route='/intake/confirm' AND operation_id=?",
      bytes,
      ALICE,
      a.input.operationId,
    );
    const replay = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: a.input,
      headers: { "X-Workbench-Material-Format": "personal-v1" },
    });
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), a.receipt);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT receipt FROM material_intake_operations WHERE actor_id=? AND route='/intake/confirm' AND operation_id=?",
        )
          .bind(ALICE, a.input.operationId)
          .first()
      ).receipt,
      bytes,
    );
  });
}
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: alias and operation postconditions roll back ignored writes and allow original retry`, async (t) => {
    const f = await setup(t, runtime);
    const { receipt } = await confirm(f);
    const version = receipt.materialVersionId;
    for (const table of [
      "material_display_names",
      "material_name_operations",
    ]) {
      const before = await nameRead(f, ALICE, version);
      const input = nameInput(version, "Atomic name", before.revision);
      await f.run(
        `CREATE TRIGGER ignore_name_write BEFORE INSERT ON ${table} BEGIN SELECT RAISE(IGNORE); END`,
      );
      assert.equal((await nameCall(f, ALICE, input)).status, 503);
      assert.deepEqual(await nameRead(f, ALICE, version), before);
      assert.equal(
        await f.DB.prepare(
          "SELECT operation_id FROM material_name_operations WHERE operation_id=?",
        )
          .bind(input.operationId)
          .first(),
        null,
      );
      await f.run("DROP TRIGGER ignore_name_write");
      assert.equal((await nameCall(f, ALICE, input)).status, 200);
    }
  });
  test(`${runtime}: foreign lifecycle read matches unknown 404 and discloses no other-owner references`, async (t) => {
    const f = await setup(t, runtime);
    const { receipt } = await confirm(f);
    for (const version of [receipt.materialVersionId, id()])
      assert.equal(
        (await f.call(BOB, "/materials/lifecycle?materialVersionId=" + version))
          .status,
        404,
      );
    const foreignPreview = await f.call(
      BOB,
      "/materials/preview?materialVersionId=" + receipt.materialVersionId,
    );
    const unknownPreview = await f.call(
      BOB,
      "/materials/preview?materialVersionId=" + id(),
    );
    assert.equal(foreignPreview.status, unknownPreview.status);
    assert.equal((await foreignPreview.json()).personalOriginal, null);
    assert.equal((await unknownPreview.json()).personalOriginal, null);
    const response = await f.call(
      ALICE,
      "/materials/lifecycle?materialVersionId=" + receipt.materialVersionId,
    );
    assert.equal(response.status, 200);
    const view = (await response.json()).lifecycle;
    assert.equal("otherActiveReferences" in view, false);
    assert.equal("sharedMaterial" in view, false);
  });
  test(`${runtime}: legacy shared IDs keep owner originals, questions, aliases and withdrawal independent`, async (t) => {
    const f = await setup(t, runtime);
    const a = await confirm(f),
      b = await confirm(f, BOB);
    const v = a.receipt.materialVersionId;
    const raw = await f.DB.prepare(
      "SELECT payload FROM material_upload_receipts WHERE receipt_id=?",
    )
      .bind(b.status.receipt.receiptId)
      .first();
    const receipt = { ...JSON.parse(raw.payload), materialVersionId: v };
    const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(b.status.intakeId)
      .first();
    const record = JSON.parse(row.payload);
    record.status.receipt.materialVersionId = v;
    await f.DB.batch([
      f.DB.prepare(
        "UPDATE material_upload_receipts SET version_id=?,payload=? WHERE receipt_id=?",
      ).bind(v, JSON.stringify(receipt), receipt.receiptId),
      f.DB.prepare(
        "UPDATE material_intakes SET payload=? WHERE intake_id=?",
      ).bind(JSON.stringify(record), b.status.intakeId),
    ]);
    const actor = await f.identity.resolve(
        await f.request(ALICE, "/learning/history"),
      ),
      other = await f.identity.resolve(
        await f.request(BOB, "/learning/history"),
      );
    assert.equal(
      (await f.modules.materialPreview(actor, v)).originalId,
      a.status.receipt.originalId,
    );
    assert.equal(
      (await f.modules.materialPreview(other, v)).originalId,
      b.status.receipt.originalId,
    );
    const ownSource = await f.modules.materials.learningSourceSnapshot(
        actor,
        v,
      ),
      otherSource = await f.modules.materials.learningSourceSnapshot(other, v);
    assert.notEqual(
      ownSource.initialQuestions.revision,
      otherSource.initialQuestions.revision,
    );
    assert.equal(
      (await nameCall(f, ALICE, nameInput(v, "Alice alias"))).status,
      200,
    );
    assert.equal(
      (await nameCall(f, BOB, nameInput(v, "Bob alias"))).status,
      200,
    );
    assert.equal((await nameRead(f, ALICE, v)).displayName, "Alice alias");
    assert.equal((await nameRead(f, BOB, v)).displayName, "Bob alias");
    await f.modules.materialLifecycle.withdraw(actor, {
      operationId: id(),
      materialVersionId: v,
      expectedRevision: null,
    });
    assert.equal(
      (await f.modules.materialPreview(other, v)).originalId,
      b.status.receipt.originalId,
    );
    assert.deepEqual(
      await resolvedSource(
        await f.modules.materials.learningSourceSnapshot(other, v),
      ),
      await resolvedSource(otherSource),
    );
  });
}
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: full local snapshot restores personal schema, aliases, operation receipts and immutable evidence`, async (t) => {
    const f = await setup(t, runtime);
    const a = await confirm(f);
    const input = nameInput(a.receipt.materialVersionId, "Backed up title");
    assert.equal((await nameCall(f, ALICE, input)).status, 200);
    const schema = (
      await f.DB.prepare(
        "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT GLOB '_cf_*' ORDER BY type,name",
      ).all()
    ).results;
    const tables = await Promise.all(
      schema
        .filter((row) => row.type === "table")
        .map(async (row) => ({
          name: row.name,
          columns: (
            await f.DB.prepare(`PRAGMA table_info(${row.name})`).all()
          ).results.map((c) => c.name),
          rows: (await f.DB.prepare(`SELECT * FROM ${row.name}`).all()).results,
        })),
    );
    let db;
    if (runtime === "SQLite") {
      const { DatabaseSync } = await import("node:sqlite"),
        { sqliteDriver } =
          await import("./fixtures/stage2-runtime-fixture.mjs");
      const raw = new DatabaseSync(":memory:");
      raw.exec("PRAGMA foreign_keys=ON");
      t.after(() => raw.close());
      db = sqliteDriver(raw);
    } else {
      const { Miniflare, NoOpLog } = await import("miniflare");
      const mf = new Miniflare({
        modules: true,
        script:
          "export default {fetch(){return new Response('local restore')}}",
        compatibilityDate: "2026-05-15",
        host: "127.0.0.1",
        port: 0,
        inspectorPort: 0,
        cf: false,
        log: new NoOpLog(),
        d1Databases: { DB: "personal-material-local-restore" },
        d1Persist: false,
        outboundService: () => {
          throw Error("External calls forbidden");
        },
      });
      t.after(() => mf.dispose());
      db = await mf.getD1Database("DB");
    }
    const statements = [
      db.prepare("PRAGMA defer_foreign_keys=ON"),
      ...schema
        .filter((row) => row.type === "table")
        .map((row) => db.prepare(row.sql)),
    ];
    for (const table of tables)
      for (const row of table.rows)
        statements.push(
          db
            .prepare(
              `INSERT INTO ${table.name}(${table.columns.join(",")}) VALUES(${table.columns.map(() => "?").join(",")})`,
            )
            .bind(...table.columns.map((column) => row[column])),
        );
    statements.push(
      ...schema
        .filter((row) => row.type !== "table")
        .map((row) => db.prepare(row.sql)),
    );
    await db.batch(statements);
    for (const table of tables)
      assert.equal(
        digest((await db.prepare(`SELECT * FROM ${table.name}`).all()).results),
        digest(table.rows),
        table.name + " rows and JSON bytes survive local restore",
      );
    assert.deepEqual(
      (await db.prepare("PRAGMA foreign_key_check").all()).results,
      [],
    );
    assert.equal(
      (
        await db
          .prepare(
            "SELECT display_name FROM material_display_names WHERE owner_id=? AND version_id=?",
          )
          .bind(ALICE, a.receipt.materialVersionId)
          .first()
      ).display_name,
      "Backed up title",
    );
    assert.equal(
      (
        await db
          .prepare(
            "SELECT request_hash FROM material_name_operations WHERE owner_id=? AND operation_id=?",
          )
          .bind(ALICE, input.operationId)
          .first()
      ).request_hash,
      (
        await f.DB.prepare(
          "SELECT request_hash FROM material_name_operations WHERE owner_id=? AND operation_id=?",
        )
          .bind(ALICE, input.operationId)
          .first()
      ).request_hash,
    );
  });
