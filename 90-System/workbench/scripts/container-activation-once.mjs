// Second phase after the staged container version has a confirmed health
// receipt. No automatic replay after an uncertain upload or selection.
import { isDeepStrictEqual } from "node:util";
import { candidateConfiguration, releaseVariables } from "./release-candidate-config.mjs";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const closed = () => { throw Error("Container activation unavailable or outcome unconfirmed; inspect state before retry"); };
export async function activateContainersOnce({
  sha, tree, stageVersionId, originalMaintenance, assertLease, assertMain,
  assertMaintenance, inspectMigration, verifyHealth, assertModelSource,
  readActive, readLatest, restoreBuild, upload, select, readPublic,
  checkpoint, reopen, verifyOpen,
}) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || !/^[a-f0-9]{40}$/.test(tree ?? "") ||
      !uuid.test(stageVersionId ?? "") || typeof originalMaintenance !== "boolean" ||
      [assertLease, assertMain, assertMaintenance, inspectMigration, verifyHealth, assertModelSource, readActive,
        readLatest, restoreBuild, upload, select, readPublic, checkpoint, reopen, verifyOpen].some((x) => typeof x !== "function")) closed();
  await assertLease(); await assertMain({ sha, tree }); await assertMaintenance();
  if ((await inspectMigration())?.state !== "already-applied-readback-confirmed" ||
      (await verifyHealth(stageVersionId)) !== true || (await assertModelSource(sha)) !== true) closed();
  const active = await readActive();
  if (active?.id !== stageVersionId || (await readLatest()) !== stageVersionId ||
      !active.version?.resources?.bindings?.some((row) => row.name === "MODEL_PROVIDER" && row.type === "plain_text" && row.text === "openai")) closed();
  await restoreBuild();
  await assertLease(); await assertMain({ sha, tree }); await assertMaintenance();
  if ((await readActive()).id !== stageVersionId || (await readLatest()) !== stageVersionId || (await verifyHealth(stageVersionId)) !== true) closed();
  await checkpoint({ phase: "activation-upload-started", stageVersionId, sha, tree });
  let candidate;
  try {
    candidate = await upload({ active, sha, activateLargeUploads: true,
      onUploaded: async (id) => { if (!uuid.test(id ?? "") || id === stageVersionId) closed(); await checkpoint({ phase: "activation-uploaded", stageVersionId, candidateVersionId: id, sha, tree }); } });
  } catch { closed(); }
  if (!uuid.test(candidate ?? "") || candidate === stageVersionId) closed();
  await assertLease(); await assertMain({ sha, tree }); await assertMaintenance();
  if ((await readActive()).id !== stageVersionId || (await readLatest()) !== candidate) closed();
  await checkpoint({ phase: "activation-selection-started", stageVersionId, candidateVersionId: candidate, sha, tree });
  try { await select(candidate); }
  catch { if ((await readActive()).id !== candidate) closed(); }
  const current = await readActive();
  if (current?.id !== candidate || !candidateConfiguration(active.version, current.version, { activateLargeUploads: true, activationSource: sha }).valid ||
      (await verifyHealth(stageVersionId)) !== true || (await readPublic({ expectedCommit: sha }))?.commit !== sha) closed();
  const changed = new Set([...Object.keys(releaseVariables), "LARGE_UPLOADS_ENABLED", "LARGE_OFFICE_UPLOADS_ENABLED", "LARGE_IMAGE_UPLOADS_ENABLED", "MODEL_PROVIDER", "OPENAI_MODEL_REVIEW_ID", "OPENAI_REVIEW_SOURCE_REVISION"]);
  for (const old of active.version.resources.bindings) {
    if (changed.has(old.name)) continue;
    const matches = current.version.resources.bindings.filter((row) => row.name === old.name);
    if (matches.length !== 1 || matches[0].type !== old.type ||
        (!["secret_text", "secret_key"].includes(old.type) && !isDeepStrictEqual(old, matches[0]))) closed();
  }
  await assertLease(); await assertMain({ sha, tree }); await assertMaintenance();
  await checkpoint({ phase: "activation-verified", stageVersionId, candidateVersionId: candidate, sha, tree });
  if (!originalMaintenance) {
    await reopen(); await verifyOpen({ expectedCommit: sha });
    await assertLease(); await assertMain({ sha, tree });
    if ((await readActive()).id !== candidate) closed();
  }
  return { status: originalMaintenance ? "activated-maintenance-preserved" : "activated-open", versionId: candidate, commit: sha };
}
