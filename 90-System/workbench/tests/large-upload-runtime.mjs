import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Miniflare, NoOpLog } from "miniflare";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  COURSE,
  COURSE_ID,
  textPdf,
  officeSample,
} from "./fixtures/stage2-dataset.mjs";
import { unzipSync, zipSync } from "fflate";
import { stage2Api } from "./fixtures/stage2-api.mjs";

const dispatchExports =
  'export {dispatchLargeUpload} from "./cloud/intake/large-upload-api.ts"; export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";';

// The application now receives a dispatch port. Exercise the actual router,
// service and R2 write gate, using a local ticket observer for the absent
// external writer. Unknown writes must leave the synthetic ticket pending.
function observeWrites(api, guard) {
  return {
    createDispatch({ bucket, isolatedOriginals, beforeWrite, service }) {
      return async (request, actor) => {
        const ticket = await guard.admitWriter();
        let dispatched = false;
        const track = () => {
          dispatched = true;
        };
        try {
          const storage = new api.R2LargeUploadStorage(
            bucket,
            () => beforeWrite(actor),
            {
              async run(work) {
                await guard.checkWriter(ticket);
                track();
                return work();
              },
            },
            isolatedOriginals,
          );
          const instance = await service(actor, storage, track);
          assert.ok(instance.tracksDispatch(storage, track, true));
          const result = await api.dispatchLargeUpload(
            request,
            actor,
            instance,
          );
          dispatched = false;
          return result;
        } finally {
          if (!dispatched) await guard.finishWriter(ticket);
        }
      };
    },
  };
}

test("large-upload runtime dispatches writes through its installed guard", async (t) => {
  let active = false,
    admissions = 0,
    finishes = 0,
    starts = 0,
    loseWrite = false;
  const bucket = {
    async createMultipartUpload() {
      assert.equal(active, true);
      starts++;
      if (loseWrite) throw Error("synthetic uncertain R2 write");
      return { uploadId: "synthetic-upload" };
    },
  };
  const guard = {
    async admitWriter() {
      assert.equal(active, false);
      active = true;
      admissions++;
      return {};
    },
    async checkWriter() {
      assert.equal(active, true);
    },
    async finishWriter() {
      assert.equal(active, true);
      active = false;
      finishes++;
    },
  };
  const api = await stage2Api(t, {
    additionalExports: dispatchExports,
  });
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    beforeRuntime: ({ DB }) =>
      DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
        largeUploadGuard: observeWrites(api, guard),
      });
    },
  });
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    byteLength: 3,
    originalSha256: "a".repeat(64),
    courseId: COURSE_ID,
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  const response = await f.call(ALICE, "/intake/large-start", {
    method: "POST",
    input,
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await response.json()).state, "uploading");
  assert.equal(admissions, 1);
  assert.equal(finishes, 1);
  assert.equal(starts, 1);
  assert.equal(active, false);
  const invalid = await f.call(ALICE, "/intake/large-start", {
    method: "POST",
    input: {
      ...input,
      operationId: crypto.randomUUID(),
      filename: "invalid.exe",
    },
  });
  assert.notEqual(invalid.status, 200);
  assert.equal(admissions, 2);
  assert.equal(finishes, 2);
  assert.equal(starts, 1);
  assert.equal(active, false);
  const incompletePublish = await f.call(ALICE, "/intake/large-publish", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: input.operationId,
    },
  });
  assert.notEqual(incompletePublish.status, 200);
  assert.equal(admissions, 3);
  assert.equal(finishes, 3);
  assert.equal(starts, 1);
  assert.equal(active, false);
  loseWrite = true;
  const uncertain = await f.call(ALICE, "/intake/large-start", {
    method: "POST",
    input: { ...input, operationId: crypto.randomUUID() },
  });
  assert.notEqual(uncertain.status, 200);
  assert.equal(admissions, 4);
  assert.equal(finishes, 3);
  assert.equal(starts, 2);
  assert.equal(active, true);
});

test("large staging route enforces real account and private course checks", async (t) => {
  let starts = 0,
    writes = 0;
  const bucket = {
    async createMultipartUpload() {
      starts++;
      return { uploadId: "synthetic-upload-id" };
    },
    resumeMultipartUpload() {
      return {
        async uploadPart() {
          writes++;
          return { partNumber: 1, etag: "synthetic" };
        },
      };
    },
  };
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    beforeRuntime: async ({ DB, run }) => {
      await DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      const placeholder = {
        courseId: COURSE_ID,
        academicYear: "2000-2001",
        term: "other",
        name: "Private course",
        code: "PRIVATE",
        aliases: [],
      };
      await run(
        "UPDATE course_catalog SET payload=? WHERE course_id=?",
        JSON.stringify(placeholder),
        COURSE_ID,
      );
      await run(
        "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
        "private-course:" + COURSE_ID,
        JSON.stringify({
          courseId: COURSE_ID,
          ownerId: ALICE,
          requestHash: "a".repeat(64),
          course: COURSE,
        }),
      );
    },
    extendModules(ports, options, { api, DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
      });
    },
  });
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    byteLength: 3,
    originalSha256: "a".repeat(64),
    courseId: COURSE_ID,
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  const denied = await f.call(BOB, "/intake/large-start", {
    method: "POST",
    input,
  });
  assert.notEqual(denied.status, 200);
  assert.equal(starts, 0);
  const accepted = await f.call(ALICE, "/intake/large-start", {
    method: "POST",
    input,
  });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.equal((await accepted.json()).state, "uploading");
  assert.equal(starts, 1);
  const foreign = await f.call(
    BOB,
    "/intake/large-status?operationId=" + input.operationId,
  );
  assert.equal(foreign.status, 404);
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    JSON.stringify({
      courseId: COURSE_ID,
      ownerId: BOB,
      requestHash: "a".repeat(64),
      course: COURSE,
    }),
    "private-course:" + COURSE_ID,
  );
  const bytes = Uint8Array.of(1, 2, 3);
  const partHash = Buffer.from(
    await crypto.subtle.digest("SHA-256", bytes),
  ).toString("hex");
  const revoked = await f.call(ALICE, "/intake/large-part", {
    method: "POST",
    form: bytes,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Upload-Operation": input.operationId,
      "X-Upload-Part-Number": "1",
      "X-Upload-Part-Sha256": partHash,
    },
  });
  assert.notEqual(revoked.status, 200);
  assert.equal(writes, 0);
});

test("D1 shares the last pending slot across multipart starts and ordinary uploads; expired transfers remain recoverable", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";export {createIntakeClient} from "./lib/intake/client.ts";',
  });
  const writes = [];
  const bucket = {};
  let afterStatus;
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    largeUploadSchema: true,
    r2Buckets: ["ORIGINALS"],
    extendModules(ports, options, { DB }) {
      const modules = api.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
        isolatedLargeOriginals: true,
      });
      const open = modules.largeUpload;
      modules.largeUpload = async (actor) => {
        const service = await open(actor);
        const read = service.statusByOperation.bind(service);
        service.statusByOperation = async (...args) => {
          const snapshot = await read(...args);
          await afterStatus?.(snapshot);
          return snapshot;
        };
        return service;
      };
      return modules;
    },
  });
  const oldStream = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  t.after(() => {
    globalThis.FixedLengthStream = oldStream;
  });
  const r2 = f.r2.ORIGINALS;
  for (const name of [
    "get",
    "head",
    "delete",
    "createMultipartUpload",
    "resumeMultipartUpload",
  ])
    bucket[name] = (...args) => {
      writes.push(name);
      return r2[name](...args);
    };
  bucket.put = async (key, stream, options) => {
    writes.push("put");
    return r2.put(key, await new Response(stream).arrayBuffer(), options);
  };
  for (let i = 0; i < 19; i++) await f.stage(ALICE);
  const bytes = textPdf(),
    file = new File([bytes], "lecture.pdf");
  const input = {
    contractVersion: "unnc-stage2-v1",
    filename: file.name,
    byteLength: file.size,
    originalSha256: await api.bytesHash(bytes),
    courseId: COURSE_ID,
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  const start = (operationId, actor = ALICE, change = {}) =>
    f.call(actor, "/intake/large-start", {
      method: "POST",
      input: { ...input, operationId, ...change },
    });
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const results = await Promise.all(ids.map((id) => start(id)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 429]);
  const winner = ids[results.findIndex((r) => r.ok)];
  const refusal = results.find((r) => !r.ok);
  assert.equal(
    refusal.headers.get("X-Workbench-Upload-Reason"),
    "ACTIVE_INTAKES",
  );
  assert.equal(refusal.headers.get("X-Workbench-Upload-Stage"), "preflight");
  assert.equal((await refusal.json()).error.code, "USAGE_LIMIT");
  assert.equal((await start(winner)).status, 200);
  assert.equal(
    (await start(winner, ALICE, { filename: "changed.pdf" })).status,
    409,
  );
  assert.deepEqual(writes, ["createMultipartUpload"]);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_large_upload_operations",
      ).first()
    ).n,
    1,
  );
  await assert.rejects(f.stage(ALICE), /429.*USAGE_LIMIT/);
  assert.equal(
    (await f.call(BOB, "/intake/large-status?operationId=" + winner)).status,
    404,
  );
  assert.equal((await start(crypto.randomUUID(), BOB)).status, 200);
  const requests = [];
  const config = {
    csrfToken: "fixture",
    accountId: ALICE,
    signal: new AbortController().signal,
    courseId: COURSE_ID,
    generateExercises: false,
    reviewBeforeArchive: true,
    fetch: async (url, init) => {
      requests.push(url);
      const headers = Object.fromEntries(new Headers(init.headers));
      delete headers["x-workbench-csrf"];
      return f.call(ALICE, String(url), {
        method: init.method,
        form: init.body,
        headers,
      });
    },
  };
  const isFull = (error) =>
    error.status === 429 &&
    error.code === "USAGE_LIMIT" &&
    error.uploadResource?.reason === "ACTIVE_INTAKES" &&
    !error.retryable;
  await assert.rejects(
    api.stageLargeUpload(file, { ...config, operationId: crypto.randomUUID() }),
    isFull,
  );
  assert.deepEqual(requests, ["/api/local/v2/intake/large-start"]);
  const staged = await api.stageLargeUpload(file, {
    ...config,
    operationId: winner,
  });
  assert.equal(staged.state, "verified");
  const client = api.createIntakeClient(config);
  // Age the admission only. A later upload may take the position, but never
  // delete this operation or its staged R2 object.
  const age = (operation) =>
    f.run(
      "UPDATE material_large_upload_operations SET payload=json_set(payload,'$.createdAt',?) WHERE owner_id=? AND operation_id=?",
      new Date(Date.now() - 21 * 60_000).toISOString(),
      ALICE,
      operation,
    );
  await age(winner);
  const second = crypto.randomUUID();
  await api.stageLargeUpload(file, { ...config, operationId: second });
  await age(second);
  const paused = crypto.randomUUID();
  assert.equal((await start(paused)).status, 200);
  await age(paused);
  await f.stage(ALICE);
  const before = writes.slice();
  await assert.rejects(client.publishLarge(winner), isFull);
  assert.equal(
    (
      await f.call(BOB, "/intake/large-publish", {
        method: "POST",
        input: { contractVersion: input.contractVersion, operationId: winner },
      })
    ).status,
    404,
  );
  assert.deepEqual(writes, before);
  assert.equal(
    (await r2.list({ prefix: "original/large/" })).objects.length,
    0,
  );
  const first = f.jobs.shift();
  await f.instance.process(first);
  for (let step = 0; step < 5; step++) {
    const index = f.jobs.findIndex((job) => job.intakeId === first.intakeId);
    if (index === -1) break;
    await f.instance.process(f.jobs.splice(index, 1)[0]);
  }
  // Hold the first promotion between D1 and R2. A read-only capacity
  // check would let both expired operations promote to the last slot.
  const copying = Promise.withResolvers();
  const release = Promise.withResolvers();
  const put = bucket.put;
  let copies = 0;
  bucket.put = async (...args) => {
    const firstCopy = ++copies === 1;
    const result = await put(...args);
    if (firstCopy) {
      copying.resolve();
      await release.promise;
    }
    return result;
  };
  const promotion = client.publishLarge(winner);
  let competing, atCopy, duringCopy;
  try {
    await Promise.race([copying.promise, promotion]);
    assert.equal(copies, 1);
    atCopy = writes.slice();
    competing = await Promise.allSettled([
      client.publishLarge(second),
      api.stageLargeUpload(file, { ...config, operationId: paused }),
      f.stage(ALICE),
    ]);
    duringCopy = writes.slice();
  } finally {
    release.resolve();
  }
  const [settled] = await Promise.allSettled([promotion]);
  assert.deepEqual(
    [copies, settled.status, ...competing.map((x) => x.status)],
    [1, "fulfilled", "rejected", "rejected", "rejected"],
  );
  const published = settled.value;
  assert.deepEqual(duringCopy, atCopy);
  assert.ok(isFull(competing[0].reason));
  assert.ok(isFull(competing[1].reason));
  assert.match(String(competing[2].reason), /429.*USAGE_LIMIT/);
  assert.equal(
    (await client.publishLarge(winner)).intakeId,
    published.intakeId,
  );
  assert.equal(writes.filter((name) => name === "put").length, 1);
  assert.equal(
    (await r2.list({ prefix: "original/large/" })).objects.length,
    1,
  );
  await assert.rejects(f.stage(ALICE), /429.*USAGE_LIMIT/);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_intake_artifacts WHERE owner_id=? AND intake_id IS NULL AND private_ref LIKE 'original/large/%'",
      )
        .bind(ALICE)
        .first()
    ).n,
    0,
  );
  const pending = await f.DB.prepare(
    "SELECT operation_id,state FROM material_large_upload_operations WHERE owner_id=? AND operation_id IN (?,?)",
  )
    .bind(ALICE, second, paused)
    .all();
  assert.deepEqual(pending.results.map((x) => x.state).sort(), [
    "complete",
    "uploading",
  ]);
  const next = f.jobs.shift();
  await f.instance.process(next);
  for (let step = 0; step < 5; step++) {
    const index = f.jobs.findIndex((job) => job.intakeId === next.intakeId);
    if (index === -1) break;
    await f.instance.process(f.jobs.splice(index, 1)[0]);
  }
  // A second tab completes the same operation between the authenticated
  // status read and the first tab's attempt to renew an expired position.
  let otherTab;
  afterStatus = async (snapshot) => {
    afterStatus = undefined;
    assert.equal(snapshot.operationId, second);
    assert.equal(snapshot.state, "complete");
    otherTab = await client.publishLarge(second);
  };
  const recovered = await client.publishLarge(second);
  assert.equal(recovered.intakeId, otherTab.intakeId);
  assert.notEqual(recovered.intakeId, published.intakeId);
  assert.equal(
    (await client.publishLarge(second)).intakeId,
    recovered.intakeId,
  );
  assert.equal(copies, 2);
  assert.equal(
    (await r2.list({ prefix: "original/large/" })).objects.length,
    2,
  );
});

test("two accounts stage 90 MB files concurrently through authenticated routes and local R2", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["ORIGINALS"],
    r2Persist: false,
    outboundService: () => {
      throw Error("external requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const bucket = await mf.getR2Bucket("ORIGINALS");
  const api = await stage2Api(t, {
    additionalExports:
      'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";',
  });
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    beforeRuntime: ({ DB }) =>
      DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
      });
    },
  });
  const part = new Uint8Array(5 * 1024 * 1024).fill(31),
    bytes = 90_000_000,
    chunks = [];
  for (let offset = 0; offset < bytes; offset += part.length)
    chunks.push(part.subarray(0, Math.min(part.length, bytes - offset)));
  const file = new File(chunks, "synthetic.pdf", { type: "application/pdf" });
  const arrivals = new Set();
  let releaseParts;
  const bothAtFirstPart = new Promise((resolve) => (releaseParts = resolve));
  t.after(() => releaseParts());
  const actorFetch = (actor) => async (url, init) => {
    const headers = { ...init.headers };
    delete headers["X-Workbench-CSRF"];
    // A browser/network edge supplies this header for fixed-length binary
    // bodies; Node's in-process Request fixture does not add it by itself.
    if (init.body instanceof ArrayBuffer)
      headers["Content-Length"] = String(init.body.byteLength);
    if (String(url).endsWith("/large-part") && !arrivals.has(actor)) {
      arrivals.add(actor);
      if (arrivals.size === 2) releaseParts();
      await Promise.race([
        bothAtFirstPart,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error("both accounts did not reach upload")),
            30000,
          ).unref(),
        ),
      ]);
    }
    const request = await f.request(actor, String(url), {
      method: init.method,
      form: init.body,
      headers,
    });
    return api.cloudRequest(request, f.env);
  };
  const progress = await Promise.all(
    [ALICE, BOB].map((actor) =>
      api.stageLargeUpload(file, {
        operationId: crypto.randomUUID(),
        courseId: COURSE_ID,
        generateExercises: false,
        reviewBeforeArchive: true,
        csrfToken: "fixture",
        signal: new AbortController().signal,
        fetch: actorFetch(actor),
      }),
    ),
  );
  assert.equal(arrivals.size, 2);
  assert.notEqual(progress[0].operationId, progress[1].operationId);
  for (const result of progress) {
    assert.equal(result.state, "verified");
    assert.equal(result.byteLength, bytes);
    assert.equal(result.completedParts, 18);
  }
  for (const [actor, result] of [
    [ALICE, progress[0]],
    [BOB, progress[1]],
  ]) {
    const own = await f.call(
      actor,
      "/intake/large-status?operationId=" + result.operationId,
    );
    assert.equal(own.status, 200);
  }
  const crossAccount = await f.call(
    BOB,
    "/intake/large-status?operationId=" + progress[0].operationId,
  );
  assert.notEqual(crossAccount.status, 200);
});

test("verified staged PDF publishes once and preserves the owner and operation", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["ORIGINALS"],
    r2Persist: false,
    outboundService: () => {
      throw Error("external requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const r2 = await mf.getR2Bucket("ORIGINALS");
  let guarded = false,
    admissions = 0,
    completions = 0,
    failPut = false;
  const guard = {
    async admitWriter() {
      assert.equal(guarded, false);
      guarded = true;
      admissions++;
      return {};
    },
    async checkWriter() {
      assert.equal(guarded, true);
    },
    async finishWriter() {
      assert.equal(guarded, true);
      guarded = false;
      completions++;
    },
  };
  // This small fixture crosses the Node-to-Miniflare proxy, which does not
  // preserve FixedLengthStream metadata. Production streaming is tested in
  // a Worker separately; buffer only this synthetic fixture at the proxy.
  const bucket = {
    get: (...args) => r2.get(...args),
    createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
    resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
    put: async (key, stream, options) => {
      assert.equal(guarded, true);
      if (failPut) throw Error("synthetic uncertain publish");
      return r2.put(key, await new Response(stream).arrayBuffer(), options);
    },
  };
  const api = await stage2Api(t, {
    additionalExports:
      dispatchExports +
      'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts"; export {createIntakeClient, validatedIntakeStatus} from "./lib/intake/client.ts"; export {validatedStatus} from "./lib/intake/status.ts";',
  });
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    beforeRuntime: ({ DB }) =>
      DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
        isolatedLargeOriginals: true,
        largeUploadGuard: observeWrites(api, guard),
      });
    },
  });
  const file = new File([textPdf()], "synthetic.pdf", {
    type: "application/pdf",
  });
  const operationId = crypto.randomUUID(),
    originalFetch = globalThis.fetch,
    originalFixed = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    globalThis.fetch = async (url, init) => {
      const headers = { ...init.headers };
      delete headers["X-Workbench-CSRF"];
      return api.cloudRequest(
        await f.request(ALICE, String(url), {
          method: init.method,
          form: init.body,
          headers,
        }),
        f.env,
      );
    };
    const progress = await api.stageLargeUpload(file, {
      operationId,
      courseId: COURSE_ID,
      generateExercises: false,
      reviewBeforeArchive: true,
      csrfToken: "fixture",
      signal: new AbortController().signal,
    });
    assert.equal(progress.state, "verified");
    const input = { contractVersion: "unnc-stage2-v1", operationId };
    const foreign = await f.call(BOB, "/intake/large-publish", {
      method: "POST",
      input,
    });
    assert.equal(foreign.status, 404);
    const client = api.createIntakeClient({
      accountId: ALICE,
      csrfToken: "fixture",
      fetch: async (url, init) => {
        const headers = Object.fromEntries(new Headers(init.headers));
        delete headers["x-workbench-csrf"];
        return api.cloudRequest(
          await f.request(ALICE, String(url), {
            method: init.method,
            form: init.body,
            headers,
          }),
          f.env,
        );
      },
    });
    const status = await client.publishLarge(operationId);
    assert.equal(status.state, "staged");
    const isolatedObjects = await r2.list({
      prefix: `original/large/${ALICE}/`,
    });
    assert.equal(isolatedObjects.objects.length, 1);
    const again = await f.call(ALICE, "/intake/large-publish", {
      method: "POST",
      input,
    });
    assert.equal(again.status, 200, await again.clone().text());
    assert.equal((await again.json()).intakeId, status.intakeId);
    const rows = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE owner_id=?",
    )
      .bind(ALICE)
      .all();
    assert.equal(rows.results.length, 1);
    assert.equal(guarded, false);
    assert.equal(admissions, completions);
    assert.equal(
      JSON.parse(rows.results[0].payload).original.serverSha256,
      progress.originalSha256,
    );
    // Isolated database fixture: exercise status validation at the exact size
    // boundary without fabricating a 100 MB original or claiming it parses.
    await f.run(
      "UPDATE material_intakes SET payload=json_set(payload,'$.byteLength',100000000) WHERE owner_id=?",
      ALICE,
    );
    assert.equal(
      (await client.status(status.intakeId)).intakeId,
      status.intakeId,
    );
    const foreignStatus = await f.call(
      BOB,
      "/intake/status?intakeId=" + status.intakeId,
    );
    assert.equal(foreignStatus.status, 404);
    const receipt = {
      receiptId: crypto.randomUUID(),
      intakeId: status.intakeId,
      accountId: ALICE,
      serverSha256: progress.originalSha256,
      byteLength: 100_000_000,
      originalId: crypto.randomUUID(),
      verifiedAt: new Date().toISOString(),
      materialVersionId: null,
      committedAt: null,
    };
    assert.equal(
      api.validatedStatus({ ...status, receipt }, ALICE).receipt.byteLength,
      100_000_000,
    );
    assert.equal(
      api.validatedIntakeStatus({ ...status, receipt }, status.intakeId, ALICE)
        .receipt.byteLength,
      100_000_000,
    );
    assert.throws(() =>
      api.validatedStatus(
        { ...status, receipt: { ...receipt, byteLength: 100_000_001 } },
        ALICE,
      ),
    );
    await f.run(
      "UPDATE material_intakes SET payload=json_set(payload,'$.byteLength',?) WHERE owner_id=?",
      file.size,
      ALICE,
    );
    const pendingOperation = crypto.randomUUID();
    const pending = await api.stageLargeUpload(file, {
      operationId: pendingOperation,
      courseId: COURSE_ID,
      generateExercises: false,
      reviewBeforeArchive: true,
      csrfToken: "fixture",
      signal: new AbortController().signal,
    });
    assert.equal(pending.state, "verified");
    failPut = true;
    await assert.rejects(client.publishLarge(pendingOperation));
    assert.equal(guarded, true);
    assert.equal(admissions, completions + 1);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.FixedLengthStream = originalFixed;
  }
});

for (const kind of ["pdf", "docx", "pptx"])
  test(`isolated ${kind} original uses the verified bounded parser`, async (t) => {
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      r2Buckets: ["ORIGINALS"],
      r2Persist: false,
      outboundService: () => {
        throw Error("external requests forbidden");
      },
    });
    t.after(() => mf.dispose());
    const r2 = await mf.getR2Bucket("ORIGINALS");
    const bucket = {
      get: (...args) => r2.get(...args),
      head: (...args) => r2.head(...args),
      createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
      resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
      // Buffer only the synthetic Node-to-Miniflare bridge, not Worker code.
      put: async (key, stream, options) =>
        r2.put(key, await new Response(stream).arrayBuffer(), options),
    };
    let calls = 0;
    const parser = {
      async parse() {
        throw Error("whole-file parser must not run");
      },
      async parseRange(source, filename, options) {
        calls++;
        assert.equal(filename, "synthetic.pdf");
        assert.equal(options.signal.aborted, false);
        assert.equal(source.byteLength, 20 * 1024 * 1024);
        assert.deepEqual(
          await source.read(0, 4),
          Uint8Array.of(42, 42, 42, 42),
        );
        assert.deepEqual(
          await source.read(source.byteLength - 3, 3),
          Uint8Array.of(42, 42, 42),
        );
        await assert.rejects(source.read(0, 1024 * 1024 + 1));
        return {
          mediaType: "application/pdf",
          sourceUnit: "page",
          pages: [{ page: 1, text: "synthetic bounded reader result" }],
        };
      },
    };
    const api = await stage2Api(t, {
      additionalExports:
        'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";',
    });
    const f = await runtimeFixture(t, {
      runtime: "SQLite",
      api,
      parser,
      beforeRuntime: ({ DB }) =>
        DB.exec(
          fs.readFileSync(
            new URL(
              "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        ),
      extendModules(ports, options, { api: assembly, DB }) {
        return assembly.createStage2Modules(DB, ports, {
          ...options,
          largeUploads: true,
          ...(kind !== "pdf" ? { largeOfficeRangeParser: true } : {}),
          largeUploadBucket: bucket,
          isolatedLargeOriginals: true,
        });
      },
    });
    let bytes, name, type;
    if (kind === "pdf") {
      bytes = new Uint8Array(20 * 1024 * 1024).fill(42);
      name = "synthetic.pdf";
      type = "application/pdf";
    } else {
      const parts = unzipSync(officeSample(kind));
      parts[`${kind === "docx" ? "word" : "ppt"}/media/synthetic.jpg`] =
        new Uint8Array(21 * 1024 * 1024).fill(42);
      bytes = zipSync(parts, { level: 0 });
      name = `synthetic.${kind}`;
      type =
        kind === "docx"
          ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          : "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    }
    const file = new File([bytes], name, { type });
    const operationId = crypto.randomUUID(),
      originalFetch = globalThis.fetch,
      oldFixed = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      globalThis.fetch = async (url, init) => {
        const headers = { ...init.headers };
        delete headers["X-Workbench-CSRF"];
        return api.cloudRequest(
          await f.request(ALICE, String(url), {
            method: init.method,
            form: init.body,
            headers,
          }),
          f.env,
        );
      };
      const staged = await api.stageLargeUpload(file, {
        operationId,
        courseId: COURSE_ID,
        generateExercises: false,
        reviewBeforeArchive: true,
        csrfToken: "fixture",
        signal: new AbortController().signal,
      });
      assert.equal(staged.state, "verified");
      const published = await f.call(ALICE, "/intake/large-publish", {
        method: "POST",
        input: { contractVersion: "unnc-stage2-v1", operationId },
      });
      assert.equal(published.status, 200, await published.clone().text());
      const { intakeId } = await published.json();
      const foreign = await f.call(BOB, "/intake/status?intakeId=" + intakeId);
      assert.ok([403, 404].includes(foreign.status));
      assert.equal(f.jobs.length, 1);
      await f.instance.process(f.jobs.shift());
      const response = await f.call(
        ALICE,
        "/intake/status?intakeId=" + intakeId,
      );
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal((await response.json()).state, "awaiting_confirmation");
      assert.equal(calls, kind === "pdf" ? 1 : 0);
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.FixedLengthStream = oldFixed;
    }
  });
