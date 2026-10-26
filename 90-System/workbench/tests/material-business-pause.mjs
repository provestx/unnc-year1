import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { syntheticProvider } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: paused enrichment preserves each private original and confirmation idempotency`, async (t) => {
    const api = await stage2Api(t, {
      additionalExports: 'export * from "./cloud/learning/private-source.ts";',
    });
    let cleanCalls = 0,
      sharedCalls = 0;
    const f = await runtimeFixture(t, {
      api,
      runtime,
      provider: {
        ...syntheticProvider,
        async classify(input) {
          const draft = await syntheticProvider.classify(input);
          return {
            ...draft,
            tasks: [],
            recallQuestions: [
              {
                prompt: "Explain the source concept.",
                sources: draft.classification.evidence,
              },
            ],
          };
        },
      },
      materialAdapters: {
        async prepareClean() {
          cleanCalls++;
          throw Error("Paused sanitizer reached");
        },
        async initialCandidates() {
          sharedCalls++;
          throw Error("Paused shared candidates reached");
        },
      },
      async beforeRuntime({ DB }) {
        for (const name of [
          "0009-private-learning.sql",
          "0010-owner-material-lifecycle.sql",
        ])
          for (const sql of stage3SchemaPlan(name).statements)
            await DB.prepare(sql).run();
      },
      extendModules(ports, options, { DB }) {
        return api.createStage2Modules(DB, ports, {
          ...options,
          materialLifecycle: true,
          pauseMaterialEnrichment: true,
          learning: {},
          privateLearningSource: api.createD1PrivateLearningSource(
            DB,
            options.storage,
            { materialLifecycle: true },
          ),
        });
      },
    });
    const firstReady = await f.upload(ALICE);
    const input = { ...f.confirmation(firstReady), tasks: [] };
    const response = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const first = await response.json();
    const replay = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(replay.status, 200, await replay.clone().text());
    assert.deepEqual(await replay.json(), first);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) n FROM material_initial_questions",
        ).first()
      ).n,
      0,
    );
    // Keep historical shared metadata unchanged; a later private upload must
    // neither copy its question set nor overwrite the persisted version.
    const legacy = {
      materialVersionId: first.materialVersionId,
      setId: crypto.randomUUID(),
      revision: "synthetic-shared-old",
      provenance: "existing_verified",
      questions: [
        {
          questionId: "LEGACY-Q1",
          prompt: "Legacy source question",
          sources: [{ page: 1, excerptHash: "a".repeat(64) }],
        },
      ],
    };
    await f.run(
      "INSERT INTO material_initial_questions(version_id,revision,payload) VALUES(?,?,?)",
      first.materialVersionId,
      legacy.revision,
      JSON.stringify(legacy),
    );
    await f.run(
      "UPDATE material_versions SET payload=json_set(payload,'$.initial',json(?)) WHERE version_id=?",
      JSON.stringify(legacy),
      first.materialVersionId,
    );
    const priorVersion = (
      await f.DB.prepare(
        "SELECT payload FROM material_versions WHERE version_id=?",
      )
        .bind(first.materialVersionId)
        .first()
    ).payload;
    const prepare = f.DB.prepare.bind(f.DB);
    let sharedWrites = 0;
    f.DB.prepare = (sql) => {
      if (sql.startsWith("INSERT INTO material_initial_questions"))
        sharedWrites++;
      return prepare(sql);
    };
    const secondReady = await f.upload(ALICE);
    const secondResponse = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: { ...f.confirmation(secondReady), tasks: [] },
    });
    assert.equal(
      secondResponse.status,
      200,
      await secondResponse.clone().text(),
    );
    const second = await secondResponse.json();
    // 0013 keeps a personal version per upload even when source bytes match.
    // Historical metadata stays on the first version and is never inherited.
    assert.notEqual(second.materialVersionId, first.materialVersionId);
    const secondVersion = JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_versions WHERE version_id=?",
        )
          .bind(second.materialVersionId)
          .first()
      ).payload,
    );
    assert.equal(secondVersion.initial, null);
    assert.equal(
      secondVersion.version.serverSha256,
      JSON.parse(priorVersion).version.serverSha256,
    );
    assert.notEqual(second.uploadReceiptId, first.uploadReceiptId);
    assert.notEqual(
      secondReady.receipt.originalId,
      firstReady.receipt.originalId,
    );
    assert.equal(
      (await f.DB.prepare("SELECT COUNT(*) n FROM material_versions").first())
        .n,
      2,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) n FROM material_upload_receipts WHERE committed_at IS NOT NULL",
        ).first()
      ).n,
      2,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT COUNT(*) n FROM material_initial_questions",
        ).first()
      ).n,
      1,
    );
    assert.equal(sharedWrites, 0);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_versions WHERE version_id=?",
        )
          .bind(first.materialVersionId)
          .first()
      ).payload,
      priorVersion,
    );
    assert.equal(cleanCalls, 0);
    assert.equal(sharedCalls, 0);
    assert.equal(f.objects.size, 2);
    assert.ok(
      [...f.objects.keys()].every((key) => key.startsWith("original/")),
    );
    assert.equal(
      (
        await f.call(
          BOB,
          "/materials/original?originalId=" + firstReady.receipt.originalId,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await f.call(
          ALICE,
          "/materials/original?originalId=" + firstReady.receipt.originalId,
        )
      ).status,
      200,
    );
    const actor = await f.instance.access.identity.resolve(
      await f.request(ALICE, "/me"),
    );
    const privateSource = api.createD1PrivateLearningSource(f.DB, f.storage, {
      materialLifecycle: true,
    });
    const questions = await privateSource.initialQuestions(
      actor,
      first.materialVersionId,
    );
    assert.equal(questions.provenance, "private_original");
    assert.equal(questions.questions.length, 1);
  });
