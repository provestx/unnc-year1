// One durable, fixed-purpose checkpoint. An uncertain start is never reset or
// silently retried. Uses the existing task_sync_state and existing study lease.
const key = "release:large-container-deploy:v1";
const sha = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const closed = () => { throw Error("Container deployment checkpoint unavailable; inspect state before retry"); };
export function createContainerCheckpoint({ query, assertLease, runId, source, tree }) {
  if (typeof query !== "function" || typeof assertLease !== "function" ||
      !/^\d+-\d+$/.test(runId ?? "") || !sha.test(source ?? "") || !sha.test(tree ?? "")) closed();
  let started, probe;
  const read = async () => {
    await assertLease();
    const response = await query("SELECT payload FROM task_sync_state WHERE id=?", [key]);
    if (!Array.isArray(response?.results) || response.results.length > 1) closed();
    const payload = response.results[0]?.payload ?? null;
    if (payload !== null && typeof payload !== "string") closed();
    return payload;
  };
  return async (value) => {
    if (!value || value.sha !== source || value.tree !== tree || !uuid.test(value.previousVersionId ?? "")) closed();
    const payload = JSON.stringify({ version: 1, runId, ...value });
    if (value.phase === "container-deploy-started") {
      if (Object.keys(value).sort().join(",") !== "phase,previousVersionId,sha,tree" || await read() !== null) closed();
      await assertLease();
      try { await query("INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING", [key, payload]); }
      catch { /* A lost response is resolved by exact durable readback. */ }
      if (await read() !== payload) closed();
      started = payload;
      return;
    }
    if (!["container-probe-requested", "container-deploy-verified"].includes(value.phase) || !started || !uuid.test(value.candidateVersionId ?? "") ||
        Object.keys(value).sort().join(",") !== "candidateVersionId,phase,previousVersionId,sha,tree" ||
        JSON.parse(started).previousVersionId !== value.previousVersionId ||
        (value.phase === "container-probe-requested" && probe) ||
        (value.phase === "container-deploy-verified" && (!probe || JSON.parse(probe).candidateVersionId !== value.candidateVersionId))) closed();
    const previous = value.phase === "container-probe-requested" ? started : probe;
    if (await read() !== previous) closed();
    await assertLease();
    try { await query("UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?", [payload, key, previous]); }
    catch { /* A lost response is resolved by exact durable readback. */ }
    if (await read() !== payload) closed();
    if (value.phase === "container-probe-requested") probe = payload;
  };
}

// Read only: a missing/pending receipt is not health success. The workflow
// can wait while an authenticated owner uses the existing maintenance route.
export async function readContainerHealthProof({ query, assertLease, runId, source, tree, candidateVersionId }) {
  if (typeof query !== "function" || typeof assertLease !== "function" || !/^\d+-\d+$/.test(runId ?? "") ||
      !sha.test(source ?? "") || !sha.test(tree ?? "") || !uuid.test(candidateVersionId ?? "")) closed();
  await assertLease();
  const result = await query("SELECT payload FROM task_sync_state WHERE id=?", ["release:large-container-health:v1"]);
  if (!Array.isArray(result?.results) || result.results.length > 1) closed();
  if (!result.results.length) return false;
  let proof;
  try { proof = JSON.parse(result.results[0].payload); } catch { return closed(); }
  if (!proof || Object.keys(proof).sort().join(",") !== "candidateVersionId,runId,sha,state,tree,version" ||
      proof.version !== 1 || proof.runId !== runId || proof.sha !== source || proof.tree !== tree ||
      proof.candidateVersionId !== candidateVersionId || !["pending", "ready", "failed"].includes(proof.state)) closed();
  if (proof.state === "failed") closed();
  await assertLease();
  return proof.state === "ready";
}

export function createContainerActivationCheckpoint({ query, assertLease, runId, source, tree }) {
  if (typeof query !== "function" || typeof assertLease !== "function" || !/^\d+-\d+$/.test(runId ?? "") ||
      !sha.test(source ?? "") || !sha.test(tree ?? "")) closed();
  const activationKey = "release:large-container-activation:v1";
  const phases = ["activation-upload-started", "activation-uploaded", "activation-selection-started", "activation-verified"];
  let prior = null, index = 0, stage;
  const read = async () => {
    await assertLease();
    const result = await query("SELECT payload FROM task_sync_state WHERE id=?", [activationKey]);
    if (!Array.isArray(result?.results) || result.results.length > 1) closed();
    return result.results[0]?.payload ?? null;
  };
  return async (item) => {
    if (!item || item.phase !== phases[index] || item.sha !== source || item.tree !== tree || !uuid.test(item.stageVersionId ?? "") ||
        (index === 0 ? Object.keys(item).sort().join(",") !== "phase,sha,stageVersionId,tree" :
          Object.keys(item).sort().join(",") !== "candidateVersionId,phase,sha,stageVersionId,tree") ||
        (index > 0 && (!uuid.test(item.candidateVersionId ?? "") || item.candidateVersionId === item.stageVersionId || item.stageVersionId !== stage)) ||
        (index > 1 && JSON.parse(prior).candidateVersionId !== item.candidateVersionId) || await read() !== prior) closed();
    const payload = JSON.stringify({ version: 1, runId, ...item });
    await assertLease();
    try {
      if (index === 0) await query("INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING", [activationKey, payload]);
      else await query("UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?", [payload, activationKey, prior]);
    } catch { /* An uncertain write is settled only by exact readback. */ }
    if (await read() !== payload) closed();
    stage ??= item.stageVersionId; prior = payload; index++;
  };
}
