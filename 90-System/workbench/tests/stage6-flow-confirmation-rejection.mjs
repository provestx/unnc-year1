// Focused recovery regression: real local handlers, synthetic inputs, isolated DB.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE } from "./fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-flow-confirmation-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/intake/client.ts")],
  outfile: path.join(temp, "client.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { createIntakeClient, IntakeSession } = await import(
  pathToFileURL(path.join(temp, "client.mjs"))
);

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: a definitive 422 permits editing and a fresh confirmation without losing the upload`, async (t) => {
    const f = await runtimeFixture(t, { runtime });
    const uploaded = await f.upload();
    assert.equal(uploaded.state, "awaiting_confirmation");
    const sent = [];
    const client = createIntakeClient({
      accountId: ALICE,
      csrfToken: "synthetic-client-csrf",
      async fetch(url, init) {
        const route =
          new URL(url, f.origin).pathname + new URL(url, f.origin).search;
        const input = init.body ? JSON.parse(init.body) : undefined;
        if (input) sent.push(structuredClone(input));
        const materialFormat = new Headers(init.headers).get(
          "X-Workbench-Material-Format",
        );
        assert.equal(materialFormat, "personal-v1");
        return f.call(ALICE, route, {
          method: init.method,
          input,
          // Keep the real fixture's session/CSRF; preserve the client's DTO
          // negotiation header instead of silently selecting the legacy DTO.
          headers: { "X-Workbench-Material-Format": materialFormat },
        });
      },
    });
    const session = new IntakeSession(client, {
      courses: [COURSE],
      accountId: ALICE,
    });
    session.applyStatus(uploaded);
    const edit = structuredClone(session.editedDraft);
    edit.classification.title = "   ";
    session.setEditedDraft(edit);
    await assert.rejects(session.confirm(), {
      code: "INVALID_INPUT",
      status: 422,
      retryable: false,
    });
    assert.equal(
      sent.length,
      1,
      "the real handler must reject the submitted request",
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_intake_operations WHERE route LIKE '%confirm'",
        ).first()
      ).n,
      0,
    );
    assert.equal(
      session.editedDraft.classification.title,
      "   ",
      "keep private edits after rejection",
    );
    assert.equal(
      session.current.intakeId,
      uploaded.intakeId,
      "keep the original upload",
    );
    assert.equal(
      session.pendingConfirmation,
      null,
      "a verified nonretryable 422 must unlock editing",
    );
    edit.classification.title = "Synthetic corrected title";
    session.setEditedDraft(edit);
    const saved = await session.confirm();
    assert.equal(saved.saved, true);
    assert.notEqual(sent[1].operationId, sent[0].operationId);
    assert.equal(sent[1].intakeId, sent[0].intakeId);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      1,
    );
    assert.equal(f.objects.size, 1);
  });
