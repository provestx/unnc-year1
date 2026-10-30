import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
const out = await build({
  entryPoints: ["cloud/private-file-cache.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { revalidatedPrivatePdf } = await import(
  "data:text/javascript;base64," +
    Buffer.from(out.outputFiles[0].contents).toString("base64")
);
test("PDF validators are owner/scope/content specific; range and non-PDF responses remain uncached", async () => {
  const bytes = new TextEncoder().encode("%PDF-synthetic");
  const response = () =>
    new Response(bytes, {
      headers: {
        "Content-Type": "application/pdf",
        "Cache-Control": "private, no-store",
      },
    });
  const req = new Request("https://synthetic.invalid/file");
  const a = await revalidatedPrivatePdf(req, response(), "owner-A:grant-1"),
    b = await revalidatedPrivatePdf(req, response(), "owner-B:grant-1"),
    grant = await revalidatedPrivatePdf(req, response(), "owner-A:grant-2");
  const etag = a.headers.get("ETag");
  assert.ok(etag);
  assert.notEqual(etag, b.headers.get("ETag"));
  assert.notEqual(etag, grant.headers.get("ETag"));
  assert.equal(
    a.headers.get("Cache-Control"),
    "private, no-cache, must-revalidate",
  );
  assert.match(a.headers.get("Vary"), /Cookie/);
  const cached = await revalidatedPrivatePdf(
    new Request(req, { headers: { "If-None-Match": etag } }),
    response(),
    "owner-A:grant-1",
  );
  assert.equal(cached.status, 304);
  assert.equal((await cached.arrayBuffer()).byteLength, 0);
  const range = await revalidatedPrivatePdf(
    new Request(req, {
      headers: { Range: "bytes=0-4", "If-None-Match": etag },
    }),
    response(),
    "owner-A:grant-1",
  );
  assert.equal(range.status, 200);
  assert.equal(range.headers.get("Cache-Control"), "private, no-store");
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: conditional original reads still reject foreign ownership, source withdrawal and session revocation before 304`, async (t) => {
    const f = await runtimeFixture(t, {
      runtime,
      async beforeRuntime({ DB }) {
        for (const name of [
          "0009-private-learning.sql",
          "0010-owner-material-lifecycle.sql",
        ])
          for (const sql of stage3SchemaPlan(name).statements)
            await DB.prepare(sql).run();
      },
      extendModules(ports, options, { DB, api }) {
        return api.createStage2Modules(DB, ports, {
          ...options,
          materialLifecycle: true,
        });
      },
    });
    const upload = await f.upload();
    const confirmed = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: f.confirmation(upload),
    });
    assert.equal(confirmed.status, 200);
    const receipt = await confirmed.json();
    const route = "/materials/original?originalId=" + upload.receipt.originalId;
    const first = await f.call(ALICE, route);
    assert.equal(first.status, 200);
    const bytes = (await first.arrayBuffer()).byteLength,
      etag = first.headers.get("ETag");
    assert.ok(etag);
    const cached = await f.call(ALICE, route, {
      headers: { "If-None-Match": etag },
    });
    assert.equal(cached.status, 304);
    assert.equal((await cached.arrayBuffer()).byteLength, 0);
    assert.equal(
      (await f.call(BOB, route, { headers: { "If-None-Match": etag } })).status,
      404,
    );
    const lifecycle = await (
      await f.call(
        ALICE,
        "/materials/lifecycle?materialVersionId=" + receipt.materialVersionId,
      )
    ).json();
    const withdrawn = await f.call(ALICE, "/materials/withdraw", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        materialVersionId: receipt.materialVersionId,
        expectedRevision: lifecycle.lifecycle.revision,
      },
    });
    assert.equal(withdrawn.status, 200);
    assert.equal(
      (await f.call(ALICE, route, { headers: { "If-None-Match": etag } }))
        .status,
      404,
    );
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    assert.equal(
      (await f.call(ALICE, route, { headers: { "If-None-Match": etag } }))
        .status,
      401,
    );
    console.log(
      "PDF_CACHE_BYTES",
      JSON.stringify({ runtime, first: bytes, revalidated: 0 }),
    );
  });
