// One durable, fixed-purpose checkpoint. An uncertain start is never reset or
// silently retried. Uses the existing task_sync_state and existing study lease.
const key = "release:large-container-deploy:v1";
const sha = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const closed = () => { throw Error("Container deployment checkpoint unavailable; inspect state before retry"); };
export function createContainerCheckpoint({ query, assertLease, runId, source, tree }) {
  if (typeof query !== "function" || typeof assertLease !== "function" ||
      !/^\d+-\d+$/.test(runId ?? "") || !sha.test(source ?? "") || !sha.test(tree ?? "")) closed();
  let started;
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
    if (value.phase !== "container-deploy-verified" || !started || !uuid.test(value.candidateVersionId ?? "") ||
        Object.keys(value).sort().join(",") !== "candidateVersionId,phase,previousVersionId,sha,tree" ||
        JSON.parse(started).previousVersionId !== value.previousVersionId || await read() !== started) closed();
    await assertLease();
    try { await query("UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?", [payload, key, started]); }
    catch { /* A lost response is resolved by exact durable readback. */ }
    if (await read() !== payload) closed();
  };
}
