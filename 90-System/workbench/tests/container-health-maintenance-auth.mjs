import test from "node:test";
import assert from "node:assert/strict";
import { ALICE, OWNER } from "./fixtures/stage2-runtime-fixture.mjs";
import { fixture } from "./fixtures/ordinary-maintenance-fixture.mjs";

test("existing maintenance route runs container health only for a native owner during maintenance", async (t) => {
  const f = await fixture(t); await f.setMaintenance(true); let probes = 0;
  const call = async (options) => {
    const request = f.request("/api/local/v2/admin/maintenance", options);
    return f.api.withSiteMaintenanceRequest(request, f.env, f.api.sessionRole, async () => { throw Error("unexpected dispatch"); }, async () => { probes++; return true; });
  };
  const headers = { "X-Workbench-Container-Health": "ready-v1" };
  assert.equal((await call({ headers })).status, 403);
  assert.equal((await call({ actor: ALICE, headers })).status, 403);
  assert.equal((await call({ actor: OWNER, headers: { ...headers, Origin: "https://other.invalid" } })).status, 403);
  assert.equal(probes, 0);
  const success = await call({ actor: OWNER, headers });
  assert.equal(success.status, 200); assert.equal((await success.json()).containerHealth, "ready"); assert.equal(probes, 1);
  const normal = await call({ actor: OWNER }); assert.equal(normal.status, 200);
  assert.equal((await normal.json()).containerHealth, undefined); assert.equal(probes, 1);
  await f.setMaintenance(false);
  assert.equal((await call({ actor: OWNER, headers })).status, 403); assert.equal(probes, 1);
});
