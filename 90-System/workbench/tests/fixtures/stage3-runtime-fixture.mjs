// Explicit loopback-only synthetic source/model; actual local SQLite/D1 ports.
import { runtimeFixture, ALICE, BOB } from "./stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
import { textPdf, SOURCE } from "./stage2-dataset.mjs";
export { ALICE, BOB } from "./stage2-runtime-fixture.mjs";
export async function stage3Fixture(
  t,
  {
    api,
    runtime = "D1",
    origin = "http://127.0.0.1",
    modelMode = "synthetic",
    transport,
    egress,
    ownerPreview = false,
    beforeRuntime,
    runtimeOptions,
    moduleOptions,
  } = {},
) {
  let sendCount = 0;
  let bridge;
  let model;
  const f = await runtimeFixture(t, {
    api,
    runtime,
    origin,
    ownerPreview,
    runtimeOptions,
    async beforeRuntime(context) {
      const { DB, run } = context;
      for (const sql of stage3SchemaPlan().statements)
        await DB.prepare(sql).run();
      await run("UPDATE auth_users SET username='provestx' WHERE id=?", ALICE);
      await run(
        "UPDATE account_profiles SET display_username='Provestx' WHERE user_id=?",
        ALICE,
      );
      await run("UPDATE auth_users SET username='destinyrr' WHERE id=?", BOB);
      await run(
        "UPDATE account_profiles SET display_username='Destinyrr' WHERE user_id=?",
        BOB,
      );
      await beforeRuntime?.(context);
    },
    extendModules(ports, options, { env, DB, api }) {
      // Synthetic fixture evidence is constructed ONLY from this known static
      // source; never a production sanitizer or a user's inferred clean page.
      const cleanBytes = textPdf();
      const syntheticEvidence = api.questionEvidenceVerifier(
        async (versionId, revision) => {
          const row = await DB.prepare(
            "SELECT payload FROM material_question_proofs WHERE version_id=? AND manifest_revision=? AND state='verified'",
          )
            .bind(versionId, revision)
            .first();
          return row ? JSON.parse(row.payload) : null;
        },
      );
      const materialAdapters = {
        async prepareClean(version) {
          if (version.serverSha256 !== (await api.bytesHash(cleanBytes)))
            throw Error("Synthetic known source only");
          const hash = await api.bytesHash(cleanBytes);
          const ref = `clean/${version.materialVersionId}/${encodeURIComponent(version.revision)}/1/${hash}`;
          return {
            manifest: {
              materialVersionId: version.materialVersionId,
              revision: version.revision,
              sanitizerVersion: "synthetic-source-only",
              state: "ready",
              pages: [
                { page: 1, state: "verified", cleanRef: ref, reason: null },
              ],
            },
            artifacts: [
              { page: 1, cleanRef: ref, bytes: cleanBytes, sha256: hash },
            ],
          };
        },
        async initialCandidates(version) {
          const hash = await api.bytesHash(new TextEncoder().encode(SOURCE));
          const set = {
            setId: crypto.randomUUID(),
            materialVersionId: version.materialVersionId,
            revision: "synthetic-initial-v1",
            provenance: "existing_verified",
            questions: [
              {
                questionId: "synthetic-marker",
                prompt: "写出来源中标为 SOURCE 的合成标记。",
                sources: [{ page: 1, excerptHash: hash }],
                sourceText: [{ page: 1, excerptHash: hash, text: SOURCE }],
              },
            ],
          };
          const proof = {
            materialVersionId: version.materialVersionId,
            manifestRevision: version.revision,
            questionSetSha256: await api.requestHash(set),
            pages: [
              {
                materialVersionId: version.materialVersionId,
                manifestRevision: version.revision,
                page: 1,
                cleanPageSha256: await api.bytesHash(cleanBytes),
                excerptHashes: [hash],
              },
            ],
          };
          await DB.prepare(
            "INSERT INTO material_question_proofs VALUES(?,?,?,?,?,'verified',?) ON CONFLICT(version_id,manifest_revision,set_revision) DO NOTHING",
          )
            .bind(
              crypto.randomUUID(),
              version.materialVersionId,
              version.revision,
              set.revision,
              crypto.randomUUID(),
              JSON.stringify(proof),
            )
            .run();
          return [set];
        },
        initialEvidence: syntheticEvidence,
      };
      bridge = api.createSyntheticLearningBudget(env, ports.identity);
      model = api.createLearningModel(
        modelMode === "disabled"
          ? undefined
          : {
              mode: "synthetic",
              budget: bridge,
              stage: "acceptance",
              maxContextCharacters: 16000,
              maxOutputTokens: 8192,
              egress: {
                async authorize(request) {
                  await ports.identity.revalidate(
                    request.actor,
                    "own:learning:grade",
                  );
                  await egress?.(request);
                },
              },
              validator: api.strictGradeValidator,
              transport: {
                async send(payload, signal) {
                  sendCount++;
                  if (transport) return transport(payload, signal);
                  return {
                    output: {
                      schemaVersion: "unnc-private-grade-v1",
                      items: payload.answers.map((a) => {
                        const correct = a.text.includes(
                          "SYNTHETIC_SOURCE_ONLY",
                        );
                        return {
                          answerId: a.answerId,
                          questionId: a.questionId,
                          verdict: correct ? "correct" : "incorrect",
                          errorKind: correct ? "none" : "core",
                          feedback: correct
                            ? "模拟评分：与合成标记一致。"
                            : "模拟评分：未写出合成标记。",
                          nextPrompt: "再次写出来源中的合成标记。",
                          sources: payload.source.questions.find(
                            (q) => q.questionId === a.questionId,
                          ).sources,
                        };
                      }),
                    },
                    usage: { inputTokens: 50, outputTokens: 50 },
                  };
                },
              },
            },
      );
      return api.createStage2Modules(DB, ports, {
        ...options,
        materialAdapters,
        learning: { model },
        ...moduleOptions,
      });
    },
  });
  // Bind before any HTTP access. These are the fixture's verified synthetic IDs.
  // Reconstructing the runtime is unnecessary: naming is keyed to its DB object.
  const { bindAccountNamePolicy } = f.api;
  bindAccountNamePolicy(
    f.DB,
    f.api.createIdentityNamePolicy({
      formerProvestAccountId: ALICE,
      destinyAccountId: BOB,
    }),
  );
  return {
    ...f,
    get sendCount() {
      return sendCount;
    },
    bridge,
    model,
  };
}
