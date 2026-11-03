// One container-capable deploy under an already-acquired release lease and
// confirmed maintenance. This never opens maintenance or enables uploads.
import { isDeepStrictEqual } from "node:util";
import { candidateConfiguration } from "./release-candidate-config.mjs";

const classes = new Map([
  ["LARGE_PDF_CONTAINER", "LargePdfContainer"],
  ["LARGE_OFFICE_CONTAINER", "LargeOfficeContainer"],
  ["LARGE_IMAGE_CONTAINER", "LargeImageContainer"],
]);
const closed = () => { throw Error("Container deployment unavailable or outcome unconfirmed; inspect state before retry"); };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function verifyContainerBindings(before, after) {
  const original = before?.resources?.bindings, rows = after?.resources?.bindings;
  if (!Array.isArray(original) || !Array.isArray(rows) || original.some((r) => classes.has(r.name))) closed();
  for (const [name, className] of classes) {
    const found = rows.filter((r) => r.name === name);
    if (found.length !== 1 || found[0].type !== "durable_object_namespace" ||
        found[0].class_name !== className || typeof found[0].namespace_id !== "string" || !found[0].namespace_id) closed();
  }
  // Preserve every inherited non-secret binding value as well as its name.
  // Secret values are never inspected; their name and type must survive.
  for (const row of original) {
    const same = rows.filter((candidate) => candidate.name === row.name);
    if (same.length !== 1 || same[0].type !== row.type) closed();
    if (!["secret_text", "secret_key"].includes(row.type) && !isDeepStrictEqual(row, same[0])) closed();
  }
  for (const name of ["LARGE_UPLOADS_ENABLED", "LARGE_OFFICE_UPLOADS_ENABLED", "LARGE_IMAGE_UPLOADS_ENABLED"]) {
    const flag = rows.find((row) => row.name === name);
    if (flag && (flag.type !== "plain_text" || flag.text !== "false")) closed();
  }
  const filtered = structuredClone(after);
  filtered.resources.bindings = filtered.resources.bindings.filter((r) => !classes.has(r.name));
  if (!candidateConfiguration(before, filtered).valid) closed();
  return true;
}

export async function deployContainersOnce({
  sha, tree, assertLease, assertMain, assertMaintenance, assertOperationalConfiguration, inspectMigration,
  readActive, readLatest, prepare, deploy, verifyImages, readPublic, checkpoint,
}) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || !/^[a-f0-9]{40}$/.test(tree ?? "") ||
      [assertLease, assertMain, assertMaintenance, assertOperationalConfiguration, inspectMigration, readActive, readLatest, prepare,
        deploy, verifyImages, readPublic, checkpoint].some((fn) => typeof fn !== "function")) closed();
  await assertLease(); await assertMain({ sha, tree }); await assertMaintenance();
  const migration = await inspectMigration();
  if (migration?.migration !== "0024" || migration.state !== "already-applied-readback-confirmed") closed();
  const active = await readActive(), latest = await readLatest();
  if (!uuid.test(active?.id ?? "") || latest !== active.id) closed();
  let prepared;
  try {
    prepared = await prepare({ active, latestVersionId: latest });
    if (!prepared || typeof prepared.cleanup !== "function") closed();
    // Full deploy can also change non-versioned routes, schedules and
    // settings. The trusted workflow must compare these to live metadata.
    await assertOperationalConfiguration({ active, prepared, phase: "before" });
    await assertLease(); await assertMain({ sha, tree }); await assertMaintenance();
    if ((await readActive()).id !== active.id || (await readLatest()) !== latest ||
        !isDeepStrictEqual(await inspectMigration(), migration)) closed();
    // Persist this before the only deploy call. A lost response is not retried.
    await checkpoint({ phase: "container-deploy-started", previousVersionId: active.id, sha, tree });
    try { await deploy({ configPath: "dist/server/wrangler.json", sha }); }
    catch {
      let traffic = "unconfirmed";
      try {
        const observed = await readActive();
        if (observed?.id === active.id) traffic = "previous-version-active";
        else if (uuid.test(observed?.id ?? "")) traffic = "version-changed";
      } catch { /* An unavailable read cannot establish what was deployed. */ }
      const error = new Error("Container deployment failed or response was lost; outcome unconfirmed; do not retry without inspection");
      error.deployment = { traffic, maintenance: "not-reopened", retry: "disabled" };
      throw error;
    }
    await assertLease(); await assertMaintenance();
    const current = await readActive();
    if (!uuid.test(current?.id ?? "") || current.id === active.id ||
        current.version?.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}`) closed();
    verifyContainerBindings(active.version, current.version);
    await assertOperationalConfiguration({ active: current, prepared, phase: "after" });
    await checkpoint({ phase: "container-probe-requested", previousVersionId: active.id, candidateVersionId: current.id, sha, tree });
    // Platform deployment success alone does not establish image readiness.
    if ((await verifyImages({ active: current, prepared })) !== true) closed();
    const visible = await readPublic({ expectedCommit: sha });
    if (visible?.commit !== sha) closed();
    await assertLease(); await assertMain({ sha, tree }); await assertMaintenance();
    await checkpoint({ phase: "container-deploy-verified", previousVersionId: active.id, candidateVersionId: current.id, sha, tree });
    return { status: "containers-verified-maintenance-retained", versionId: current.id, commit: sha };
  } finally { prepared?.cleanup?.(); }
}
