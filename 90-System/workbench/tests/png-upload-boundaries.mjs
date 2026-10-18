// Synthetic pixels and disposable D1/R2 only. This is not the user's original PNG.
import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const VERSION = "unnc-stage2-v1";
const SIZE = 617 * 1024;
function chunk(type, data) {
  const result = new Uint8Array(data.length + 12);
  const view = new DataView(result.buffer);
  view.setUint32(0, data.length);
  result.set(new TextEncoder().encode(type), 4);
  result.set(data, 8);
  let crc = 0xffffffff;
  for (const value of result.subarray(4, -4)) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(result.length - 4, (crc ^ 0xffffffff) >>> 0);
  return result;
}
function png(width = 1320, height = 2868) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 6;
  // Valid all-zero RGBA rows, each preceded by PNG filter type zero.
  const parts = [
    Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(new Uint8Array((1320 * 4 + 1) * 2868))),
    chunk("IEND", new Uint8Array()),
  ];
  const padding = new Uint8Array(
    SIZE - parts.reduce((n, p) => n + p.length, 0) - 12,
  ).fill(97);
  padding.set(new TextEncoder().encode("Comment\0"));
  parts.splice(3, 0, chunk("tEXt", padding));
  const result = new Uint8Array(SIZE);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}
async function setup(t) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {createIntakeClient} from "./lib/intake/client.ts";',
  });
  const flags = { putFailure: false },
    counts = { puts: 0, models: 0 };
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    runtimeOptions: { requestDrivenIntake: true },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        counts.models++;
        throw Error("No model authorized");
      },
    },
    async beforeRuntime({ DB, run }) {
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await run(sql);
      api.bindAccountLifecycle(DB, []);
    },
    extendModules(ports, options, { DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
        storage: {
          ...options.storage,
          async put(...args) {
            counts.puts++;
            if (flags.putFailure) throw Error("Synthetic R2 unavailable");
            return options.storage.put(...args);
          },
        },
      });
    },
  });
  const response = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: VERSION,
      operationId: crypto.randomUUID(),
      name: "CCRT",
      code: "CCRT",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(response.status, 200);
  const { course } = await response.json();
  const form = (bytes = png()) => {
    const value = new FormData();
    for (const [key, text] of Object.entries({
      contractVersion: VERSION,
      operationId: crypto.randomUUID(),
      filename: "IMG_5593.png",
      processingMode: "automatic",
      courseId: course.courseId,
      generateExercises: "false",
    }))
      value.set(key, text);
    value.set("file", new File([bytes], "IMG_5593.png", { type: "image/png" }));
    return value;
  };
  const send = async (value = form(), headers = {}) =>
    api.cloudRequest(
      await f.request(ALICE, "/intake/upload", {
        method: "POST",
        form: value,
        headers,
      }),
      f.env,
    );
  const rows = async () =>
    (
      await f.DB.prepare(
        "SELECT intake_id,payload FROM material_intakes ORDER BY intake_id",
      ).all()
    ).results;
  return { ...f, api, flags, counts, course, form, send, rows };
}

test("617 KiB 1320x2868 PNG passes actual client, multipart, authenticated handler and D1 with generation off", async (t) => {
  const f = await setup(t);
  for (const type of ["image/png", ""]) {
    const client = f.api.createIntakeClient({
      accountId: ALICE,
      csrfToken: "synthetic",
      async fetch(url, init) {
        assert.equal(
          new URL(url, "https://synthetic.invalid").pathname,
          "/api/local/v2/intake/upload",
        );
        assert.equal(new Headers(init.headers).has("Content-Type"), false);
        const blobs = [...init.body.values()].filter(
          (value) => value instanceof Blob,
        );
        assert.equal(blobs.length, 1);
        assert.equal(blobs[0].size, SIZE);
        assert.equal(init.body.get("generateExercises"), "false");
        const request = await f.request(ALICE, "/intake/upload", {
          method: "POST",
          form: init.body,
        });
        const bodyBytes = (await request.clone().arrayBuffer()).byteLength;
        assert.ok(
          bodyBytes > SIZE && bodyBytes < SIZE + 2048,
          `multipart bytes: ${bodyBytes}`,
        );
        t.diagnostic(
          `file=${SIZE}, multipart=${bodyBytes}, pixels=${1320 * 2868}, type=${type || "empty"}`,
        );
        return f.api.cloudRequest(request, f.env);
      },
    });
    const status = await client.upload({
      operationId: crypto.randomUUID(),
      file: new File([png()], "IMG_5593.png", { type }),
      autoProcess: { courseId: f.course.courseId, generateExercises: false },
    });
    assert.equal(status.state, "staged");
  }
  assert.equal((await f.rows()).length, 2);
  assert.equal(f.counts.puts, 2);
  assert.equal(f.counts.models, 0);
});

test("actual small multipart length is accepted; declared oversized or malformed length rejects before storage", async (t) => {
  const f = await setup(t);
  const value = f.form();
  const measured = await f.request(ALICE, "/intake/upload", {
    method: "POST",
    form: value,
  });
  const length = (await measured.arrayBuffer()).byteLength;
  assert.equal(
    (await f.send(value, { "Content-Length": String(length) })).status,
    200,
  );
  const before = await f.rows(),
    puts = f.counts.puts;
  // Synthetic malformed headers diagnose application mappings, not Safari behavior.
  for (const declared of [
    String(21 * 1024 * 1024 + 1),
    "invalid",
    `${length}, ${length}`,
  ]) {
    const response = await f.send(f.form(), { "Content-Length": declared });
    assert.equal(response.status, 413);
    const body = await response.json();
    assert.equal(body.error.code, "INVALID_INPUT");
    assert.match(body.error.requestId, /^[a-f0-9-]{36}$/);
  }
  assert.deepEqual(await f.rows(), before);
  assert.equal(f.counts.puts, puts);
  assert.equal(f.counts.models, 0);
});

test("PNG dimensions honor Uint8Array offset; only oversized pixel header maps to 413", async (t) => {
  const f = await setup(t);
  const bytes = png(),
    offset = 37;
  const backing = new Uint8Array(bytes.length + offset + 19).fill(255);
  backing.set(bytes, offset);
  const result = f.api.inspectDocument(
    backing.subarray(offset, offset + bytes.length),
    "IMG_5593.png",
  );
  assert.equal(result.width, 1320);
  assert.equal(result.height, 2868);
  assert.equal(result.byteLength, SIZE);
  const oversized = await f.send(f.form(png(8000, 8000)));
  assert.equal(oversized.status, 413);
  const malformed = png();
  malformed[33] ^= 1;
  assert.equal((await f.send(f.form(malformed))).status, 422);
  const duplicate = f.form();
  duplicate.append("file", duplicate.get("file"));
  assert.equal((await f.send(duplicate)).status, 422);
  assert.equal(f.counts.puts, 0);
  assert.equal((await f.rows()).length, 0);
  assert.equal(f.counts.models, 0);
});

test("storage failure for valid small PNG remains retryable 503 instead of 413", async (t) => {
  const f = await setup(t);
  f.flags.putFailure = true;
  const response = await f.send();
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error.code, "UNAVAILABLE");
  assert.equal(body.error.retryable, true);
  assert.equal((await f.rows()).length, 0);
  assert.equal(f.objects.size, 0);
  assert.equal(f.counts.models, 0);
});
