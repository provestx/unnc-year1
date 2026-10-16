// Synthetic files and isolated actual D1/R2 only; no model or remote services.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { ALICE, runtimeFixture } from "./fixtures/stage2-runtime-fixture.mjs";
import { screenshotPng, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const MiB = 1024 * 1024;
const VERSION = "unnc-stage2-v1";

function png(size) {
  const original = screenshotPng();
  const chunk = new Uint8Array(size - original.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, chunk.length - 12);
  chunk.set(new TextEncoder().encode("tEXt"), 4);
  chunk.fill(97, 8, chunk.length - 4);
  chunk[9] = 0;
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(chunk.length - 4, (crc ^ 0xffffffff) >>> 0);
  const result = new Uint8Array(size);
  result.set(original.subarray(0, -12));
  result.set(chunk, original.length - 12);
  result.set(original.subarray(-12), size - 12);
  return result;
}

function jpeg(size) {
  // Existing parser fixture's synthetic one-pixel JPEG, with legal COM segments.
  const original = Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1,
    0, 0, 63, 0, 1, 255, 217,
  ]);
  const result = new Uint8Array(size);
  result.set(original.subarray(0, 2));
  let offset = 2;
  while (size - original.length - (offset - 2) > 0) {
    const remaining = size - original.length - (offset - 2);
    let length = Math.min(65537, remaining);
    if (remaining - length > 0 && remaining - length < 4)
      length -= 4 - (remaining - length);
    result[offset] = 255;
    result[offset + 1] = 254;
    new DataView(result.buffer).setUint16(offset + 2, length - 2);
    offset += length;
  }
  result.set(original.subarray(2), offset);
  return result;
}

function pdf(size) {
  const original = textPdf();
  const result = new Uint8Array(size).fill(32);
  result.set(original.subarray(0, -6));
  result.set(new TextEncoder().encode("%%EOF\n"), size - 6);
  return result;
}

test("client rejects oversized image originals before fetch, including empty MIME; exact caps and other formats remain usable", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {createIntakeClient} from "./lib/intake/client.ts";',
  });
  let calls = 0;
  const client = api.createIntakeClient({
    accountId: ALICE,
    csrfToken: "synthetic-csrf",
    async fetch(_url, init) {
      calls++;
      assert.ok(init.body instanceof FormData);
      return Response.json({
        contractVersion: VERSION,
        intakeId: crypto.randomUUID(),
        revision: "synthetic-1",
        state: "staged",
        attempt: 0,
        receipt: null,
        draft: null,
        failure: null,
        retentionUntil: "2099-01-01T00:00:00.000Z",
      });
    },
  });
  const upload = (file, images = []) =>
    client.upload({ operationId: crypto.randomUUID(), file, images });
  for (const [name, type] of [
    ["large.png", "image/png"],
    ["large.jpeg", "image/jpeg"],
    ["large.PNG", ""],
    ["large.JPG", ""],
  ])
    await assert.rejects(
      upload(new File([new Uint8Array(8 * MiB + 1)], name, { type })),
      { code: "INVALID_INPUT" },
    );
  assert.equal(calls, 0);
  for (const [name, type, size] of [
    ["exact.png", "image/png", 8 * MiB],
    ["exact.jpeg", "", 8 * MiB],
    ["large.pdf", "application/pdf", 20 * MiB],
    [
      "large.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      20 * MiB,
    ],
    [
      "large.pptx",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      20 * MiB,
    ],
  ])
    await upload(new File([new Uint8Array(size)], name, { type }));
  assert.equal(calls, 5);
  const original = new File([textPdf()], "scan.pdf", {
    type: "application/pdf",
  });
  await assert.rejects(
    upload(original, [
      new File([new Uint8Array(8 * MiB + 1)], "page.png", {
        type: "image/png",
      }),
    ]),
    { code: "INVALID_INPUT" },
  );
  assert.equal(calls, 5);
  await upload(original, [
    new File([new Uint8Array(8 * MiB)], "page.png", { type: "image/png" }),
  ]);
  assert.equal(calls, 6);
});

test("real multipart route rejects image originals over 8 MiB before D1/R2/model/budget effects and preserves PDF and scan rejection limits", async (t) => {
  let bucket;
  let puts = 0;
  let modelCalls = 0;
  const f = await runtimeFixture(t, {
    runtime: "D1",
    r2Buckets: ["ORIGINALS"],
    runtimeOptions: { requestDrivenIntake: true },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        modelCalls++;
        throw new Error("Model forbidden in upload-limit test");
      },
    },
    async beforeRuntime({ run }) {
      for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
        await run(sql);
    },
    extendModules(ports, options, { DB, api }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
        storage: {
          async put(key, bytes) {
            puts++;
            await bucket.put(key, bytes);
          },
          async get(key) {
            const object = await bucket.get(key);
            return object ? new Uint8Array(await object.arrayBuffer()) : null;
          },
          async remove(key) {
            await bucket.delete(key);
          },
        },
      });
    },
  });
  bucket = f.r2.ORIGINALS;
  const upload = async (bytes, filename, images = []) => {
    const form = new FormData();
    form.set("contractVersion", VERSION);
    form.set("operationId", crypto.randomUUID());
    form.set("filename", filename);
    form.set("file", new Blob([bytes]), filename);
    images.forEach((image, index) =>
      form.set(`image${index + 1}`, new Blob([image]), "page.png"),
    );
    return f.call(ALICE, "/intake/upload", { method: "POST", form });
  };
  const snapshot = async () => ({
    rows: await Promise.all(
      [
        "material_intakes",
        "material_intake_artifacts",
        "material_intake_operations",
        "material_originals",
        "material_model_calls",
        "ai_daily_usage",
      ].map(async (table) => [
        table,
        (await f.DB.prepare(`SELECT COUNT(*) n FROM ${table}`).first()).n,
      ]),
    ),
    keys: (await bucket.list()).objects.map((object) => object.key),
    puts,
    modelCalls,
    jobs: f.jobs.length,
  });
  const empty = await snapshot();
  for (const [filename, bytes] of [
    ["over.png", png(8 * MiB + 85)],
    ["over.jpeg", jpeg(8 * MiB + 1)],
  ]) {
    const response = await upload(bytes, filename);
    assert.equal(response.status, 413, await response.clone().text());
    assert.equal((await response.json()).error.code, "INVALID_INPUT");
    assert.deepEqual(await snapshot(), empty);
  }
  for (const [filename, bytes] of [
    ["exact.png", png(8 * MiB)],
    ["exact.jpg", jpeg(8 * MiB)],
    ["exact.pdf", pdf(20 * MiB)],
  ]) {
    const response = await upload(bytes, filename);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).state, "staged");
  }
  const beforeScan = await snapshot();
  const tooLargeScan = await upload(textPdf(), "scan.pdf", [png(8 * MiB + 1)]);
  // Existing multipart scan-image guard returns its stable 422 contract.
  assert.equal(tooLargeScan.status, 422);
  assert.equal((await tooLargeScan.json()).error.code, "INVALID_INPUT");
  assert.deepEqual(await snapshot(), beforeScan);
  const tooLargePdf = await upload(pdf(20 * MiB + 1), "over.pdf");
  assert.equal(tooLargePdf.status, 413);
  assert.deepEqual(await snapshot(), beforeScan);
  const final = await snapshot();
  assert.equal(final.modelCalls, 0);
  assert.equal(final.jobs, 0);
  assert.equal(final.rows.find(([name]) => name === "ai_daily_usage")[1], 0);
  assert.equal(final.rows.find(([name]) => name === "material_intakes")[1], 3);
  assert.equal(final.puts, 3);
  assert.equal(final.keys.length, 3);
});
