import test from "node:test";
import assert from "node:assert/strict";
import { createRangeCandidateRequest } from "../scripts/range-candidate-request.mjs";
const sha = "a".repeat(40), id = "11111111-1111-4111-8111-111111111111";
const headers = { "X-Workbench-Worker-Version": id, "X-Workbench-Commit": sha };
test("every multipart request is pinned and independently checked", async () => {
  const seen = [];
  const send = createRangeCandidateRequest({ sourceSha: sha, candidateVersionId: id, origin: "https://test.invalid", request: async (url, init) => { seen.push([url.pathname, init.headers.get("Cloudflare-Workers-Version-Overrides")]); return new Response(JSON.stringify({ commit: sha }), { headers }); } });
  for (let part = 1; part <= 20; part++) await send("/api/local/v2/intake/large-part", { method: "POST", body: new Uint8Array([part]) });
  assert.equal(seen.length, 40);
  assert.ok(seen.every((entry) => entry[1] === 'unncstudy-workbench="' + id + '"'));
  assert.equal(seen.filter((entry) => entry[0] === "/api/public/app-version").length, 20);
});
test("misrouted responses and lost writes poison the client without retry", async () => {
  for (const fail of ["preflight", "mutation", "lost"]) {
    let count = 0;
    const send = createRangeCandidateRequest({ sourceSha: sha, candidateVersionId: id, origin: "https://test.invalid", request: async () => { count++; if (fail === "lost" && count === 2) throw Error("lost"); return new Response(JSON.stringify({ commit: sha }), { headers: fail === "preflight" && count === 1 || fail === "mutation" && count === 2 ? { ...headers, "X-Workbench-Worker-Version": "22222222-2222-4222-8222-222222222222" } : headers }); } });
    await assert.rejects(send("/api/local/v2/intake/large-part", { method: "POST" }));
    await assert.rejects(send("/api/local/v2/intake/large-status"), /reconciliation/);
    assert.equal(count, fail === "preflight" ? 1 : 2);
  }
});
