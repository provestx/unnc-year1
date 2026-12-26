import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteD1, principal } from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-upload-service-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const entry = path.join(temp, "entry.mjs");
fs.writeFileSync(
  entry,
  [
    "large-upload-service",
    "large-upload-storage",
    "large-upload-repository",
    "large-upload-api",
    "large-upload-mirror-snapshot",
    "large-upload-mirror-recovery",
  ]
    .map(
      (name) =>
        `export * from ${JSON.stringify(path.join(app, `cloud/intake/${name}.ts`))};`,
    )
    .join("\n") +
    `\nexport * from ${JSON.stringify(path.join(app, "lib/intake/large-upload-client.ts"))};`,
);
await build({
  entryPoints: [entry],
  outfile: path.join(temp, "bundle.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  LargeUploadService,
  R2LargeUploadStorage,
  D1LargeUploadRepository,
  dispatchLargeUpload,
  stageLargeUpload,
  hashLargeUploadFile,
  inspectMirroredUploadSnapshot,
  rebuildRestoredMirroredUpload,
} = await import(pathToFileURL(path.join(temp, "bundle.mjs")));
const digest = (value) => createHash("sha256").update(value).digest("hex");

test("new uploads above 90 MB are rejected before reservation or browser hashing", async () => {
  const who = principal();
  let reservations = 0;
  const service = new LargeUploadService(
    {
      async read() {
        return null;
      },
      async createOrRead() {
        reservations++;
        throw Error("unexpected reservation");
      },
    },
    {},
  );
  const input = {
    operationId: randomUUID(),
    filename: "synthetic.pdf",
    byteLength: 90_000_001,
    originalSha256: "a".repeat(64),
    courseId: randomUUID(),
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  await assert.rejects(
    service.start(who, input),
    (error) => error.code === "INVALID_INPUT" && error.status === 413,
  );
  assert.equal(reservations, 0);
  const file = new File([new Uint8Array(90_000_001)], "synthetic.pdf");
  let reads = 0;
  file.slice = () => {
    reads++;
    throw Error("unexpected read");
  };
  await assert.rejects(
    stageLargeUpload(file, {
      operationId: input.operationId,
      courseId: input.courseId,
      generateExercises: false,
      reviewBeforeArchive: true,
      csrfToken: "fixture",
      signal: new AbortController().signal,
    }),
    { code: "INVALID_INPUT" },
  );
  assert.equal(reads, 0);
});
test("a legacy upload above 90 MB resumes only after authenticated operation status matches its original", async () => {
  const bytes = new Uint8Array(90_000_001),
    file = new File([bytes], "legacy.pdf");
  const operationId = randomUUID(),
    courseId = randomUUID(),
    calls = [];
  const result = {
    contractVersion: "unnc-stage2-v1",
    operationId,
    revision: randomUUID(),
    state: "verified",
    byteLength: file.size,
    originalSha256: digest(bytes),
    completedParts: 18,
    totalParts: 18,
    filename: file.name,
    courseId,
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  const options = {
    operationId,
    courseId,
    generateExercises: false,
    reviewBeforeArchive: true,
    csrfToken: "fixture",
    signal: new AbortController().signal,
    resumeExisting: true,
    fetch: async (url, init) => {
      calls.push([String(url), init.method]);
      return Response.json(result);
    },
  };
  assert.equal((await stageLargeUpload(file, options)).state, "verified");
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /large-status/);
  assert.equal(calls[0][1], "GET");
  calls.length = 0;
  result.originalSha256 = "f".repeat(64);
  await assert.rejects(stageLargeUpload(file, options), {
    code: "INVALID_RESPONSE",
  });
  assert.equal(calls.length, 1);
});

test("digest cache is per file and never retains an interrupted calculation", async () => {
  const bytes = Uint8Array.of(1, 2, 3),
    file = new File([bytes], "same.pdf");
  const other = new File([Uint8Array.of(4, 5, 6)], "same.pdf");
  const controller = new AbortController(),
    slice = file.slice.bind(file);
  let calls = 0;
  file.slice = (...args) => {
    calls++;
    if (calls === 1) controller.abort();
    return slice(...args);
  };
  await assert.rejects(hashLargeUploadFile(file, controller.signal), {
    code: "NETWORK_ERROR",
  });
  assert.equal(
    await hashLargeUploadFile(file, new AbortController().signal),
    digest(bytes),
  );
  assert.equal(calls, 2);
  assert.equal(
    await hashLargeUploadFile(other, new AbortController().signal),
    digest(Uint8Array.of(4, 5, 6)),
  );
});

test("start failure diagnostics identify the phase without exposing private input", async () => {
  const who = principal(),
    input = {
      operationId: randomUUID(),
      filename: "PRIVATE_NAME.pptx",
      byteLength: 3,
      originalSha256: digest(Uint8Array.of(1, 2, 3)),
      courseId: randomUUID(),
      generateExercises: false,
      reviewBeforeArchive: true,
    };
  const state = {
    ...input,
    ownerId: who.accountId,
    requestHash: "a".repeat(64),
    attemptId: randomUUID(),
  };
  const warnings = [],
    originalWarn = console.warn;
  console.warn = (value) => warnings.push(JSON.parse(value));
  try {
    for (const phase of ["reservation", "multipart_begin", "started_receipt"]) {
      let unknown = 0;
      const failure = Error("PRIVATE_PROVIDER_MESSAGE");
      const repository = {
        async createOrRead() {
          if (phase === "reservation") throw failure;
          return { created: true, state };
        },
        async started() {
          if (phase === "started_receipt") throw failure;
          return state;
        },
        async unknown() {
          unknown++;
        },
      };
      const storage = {
        async begin() {
          if (phase === "multipart_begin") throw failure;
          return { uploadId: "synthetic" };
        },
      };
      const service = new LargeUploadService(
        repository,
        storage,
        undefined,
        true,
      );
      await assert.rejects(
        service.start(who, input),
        (error) => error === failure,
      );
      assert.deepEqual(warnings.at(-1), { step: "large_upload_start", phase });
      assert.equal(unknown, phase === "reservation" ? 0 : 1);
    }
    assert.doesNotMatch(JSON.stringify(warnings), /PRIVATE|pptx|[0-9a-f]{64}/);
  } finally {
    console.warn = originalWarn;
  }
});

test("late R2 part after lease loss remains pending and cannot be acknowledged", async () => {
  const d1 = sqliteD1(),
    who = principal(),
    courseId = randomUUID();
  try {
    d1.db.exec(
      "CREATE TABLE auth_users(id TEXT PRIMARY KEY);CREATE TABLE material_intakes(owner_id TEXT,payload TEXT);CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT);CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER)",
    );
    d1.db.exec(
      fs.readFileSync(
        path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
        "utf8",
      ),
    );
    d1.db.prepare("INSERT INTO auth_users VALUES(?)").run(who.accountId);
    d1.db
      .prepare("INSERT INTO study_writer_lease VALUES('study','candidate',?)")
      .run(Date.now() + 60000);
    let unblock, started;
    const inFlight = new Promise((resolve) => {
      started = resolve;
    });
    const proceed = new Promise((resolve) => {
      unblock = resolve;
    });
    const writes = [];
    const bucket = {
      async createMultipartUpload() {
        return { uploadId: "synthetic-upload" };
      },
      resumeMultipartUpload(key) {
        return {
          async uploadPart(number, bytes) {
            started();
            await proceed;
            writes.push({ key, number });
            return { partNumber: number, etag: digest(bytes) };
          },
        };
      },
    };
    const repo = new D1LargeUploadRepository(d1, async () => [
      {
        sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner='candidate' AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) THEN 1 ELSE 0 END",
        bindings: [],
      },
    ]);
    const service = new LargeUploadService(
      repo,
      new R2LargeUploadStorage(bucket),
    );
    const bytes = Uint8Array.of(1, 2, 3),
      hash = digest(bytes);
    const input = {
      operationId: randomUUID(),
      filename: "synthetic.pdf",
      byteLength: bytes.length,
      originalSha256: hash,
      courseId,
      generateExercises: false,
      reviewBeforeArchive: false,
    };
    const initial = await service.start(who, input);
    const pending = service.part(who, input, 1, hash, bytes);
    await inFlight;
    d1.db
      .prepare("UPDATE study_writer_lease SET expires_at=? WHERE id='study'")
      .run(Date.now() - 1);
    unblock();
    await assert.rejects(pending);
    const saved = await repo.read(who.accountId, input.operationId);
    assert.equal(saved.state, "writing");
    assert.equal(saved.parts.length, 0);
    assert.equal(saved.pending.partNumber, 1);
    assert.equal(writes.length, 1);
    assert.match(writes[0].key, new RegExp(initial.attemptId));
  } finally {
    d1.db.close();
  }
});

test("authorized multipart staging persists claims, rejects cross-owner access, and verifies before completion", async () => {
  const d1 = sqliteD1(),
    sessions = new Map(),
    objects = new Map();
  try {
    d1.db.exec(
      "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT)",
    );
    d1.db.exec(
      fs.readFileSync(
        path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
        "utf8",
      ),
    );
    const who = principal(),
      other = principal(randomUUID());
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(who.accountId);
    d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(other.accountId);
    let writes = 0,
      loseNextWrite = false,
      failOnWrite = 0,
      failNextComplete = false;
    const bucket = {
      async createMultipartUpload(key) {
        const id = randomUUID();
        sessions.set(id, { key, parts: new Map() });
        return { uploadId: id };
      },
      resumeMultipartUpload(key, id) {
        return {
          async uploadPart(n, bytes) {
            const s = sessions.get(id);
            assert.equal(s.key, key);
            writes++;
            s.parts.set(n, bytes);
            if (loseNextWrite || (failOnWrite && writes === failOnWrite)) {
              loseNextWrite = false;
              failOnWrite = 0;
              throw Error("synthetic lost response");
            }
            return { partNumber: n, etag: digest(bytes) };
          },
          async complete(parts) {
            if (failNextComplete) {
              failNextComplete = false;
              throw Error("synthetic lost completion");
            }
            const s = sessions.get(id);
            assert.equal(s.key, key);
            const chunks = parts.map((part) => {
              const data = s.parts.get(part.partNumber);
              assert.equal(part.etag, digest(data));
              return data;
            });
            objects.set(key, chunks);
            sessions.delete(id);
            return { key };
          },
        };
      },
      async put(key, bytes) {
        if (objects.has(key)) return null;
        objects.set(key, [Uint8Array.from(bytes)]);
        return { size: bytes.length };
      },
      async get(key) {
        const chunks = objects.get(key);
        if (!chunks) return null;
        let index = 0;
        return {
          version: "synthetic-version",
          size: chunks.reduce((n, part) => n + part.length, 0),
          body: new ReadableStream({
            pull(controller) {
              if (index === chunks.length) controller.close();
              else controller.enqueue(chunks[index++]);
            },
          }),
        };
      },
    };
    const courseId = randomUUID();
    const repo = new D1LargeUploadRepository(
      d1,
      async (ownerId, requestedCourseId) => [
        {
          sql: "SELECT ?= ? AND ?= ?",
          bindings: [ownerId, who.accountId, requestedCourseId, courseId],
        },
      ],
    );
    const service = new LargeUploadService(
      repo,
      new R2LargeUploadStorage(bucket),
    );
    const data = Uint8Array.of(1, 2, 3),
      hash = digest(data);
    const input = {
      operationId: randomUUID(),
      filename: "synthetic.pdf",
      byteLength: data.length,
      originalSha256: hash,
      courseId,
      generateExercises: true,
      reviewBeforeArchive: true,
    };
    for (const filename of [
      "synthetic.ppt",
      "synthetic.docx",
      "synthetic.pptx",
      "synthetic.png",
    ]) {
      await assert.rejects(
        service.start(who, { ...input, operationId: randomUUID(), filename }),
        { code: "INVALID_INPUT" },
      );
    }
    assert.equal(
      sessions.size,
      0,
      "unsupported formats must not reserve or create multipart uploads",
    );
    assert.equal(
      d1.db
        .prepare("SELECT count(*) AS n FROM material_large_upload_operations")
        .get().n,
      0,
    );
    await assert.rejects(
      service.start(who, {
        ...input,
        operationId: randomUUID(),
        courseId: randomUUID(),
      }),
    );
    const started = await service.start(who, input);
    assert.equal(started.state, "uploading");
    assert.deepEqual(await service.start(who, input), started);
    await assert.rejects(service.start(who, { ...input, extractText: true }), {
      code: "INVALID_INPUT",
    });
    await assert.rejects(
      service.start(who, {
        ...input,
        generateExercises: false,
        extractText: true,
      }),
      { code: "IDEMPOTENCY_CONFLICT" },
    );
    const textOnly = {
      ...input,
      operationId: randomUUID(),
      generateExercises: false,
      extractText: true,
    };
    const textStart = await service.start(who, textOnly);
    assert.equal(textStart.extractText, true);
    assert.deepEqual(
      await service.statusByOperation(who, textOnly.operationId),
      textStart,
    );
    await assert.rejects(
      service.status(other, input),
      (error) => error.code === "NOT_FOUND",
    );
    await assert.rejects(service.part(who, input, 1, "a".repeat(64), data));
    await assert.rejects(
      service.partByOperation(other, input.operationId, 1, hash, data),
      { code: "NOT_FOUND" },
    );
    const originalPrepare = d1.prepare;
    let reads = 0;
    d1.prepare = (sql, ...args) => {
      if (/^SELECT .*FROM material_large_upload_operations WHERE/.test(sql))
        reads++;
      return originalPrepare(sql, ...args);
    };
    const stored = await service.partByOperation(
      who,
      input.operationId,
      1,
      hash,
      data,
    );
    d1.prepare = originalPrepare;
    assert.equal(reads, 1, "one operation snapshot, both writes still guarded");
    await assert.rejects(
      repo.claimPart(started, {
        partNumber: 1,
        sha256: hash,
        byteLength: data.length,
      }),
      { code: "REVISION_CONFLICT" },
    );
    assert.equal(stored.parts.length, 1);
    assert.deepEqual(await service.part(who, input, 1, hash, data), stored);
    assert.equal(writes, 1);
    const finished = await service.finish(who, input);
    assert.equal(finished.state, "complete");
    assert.deepEqual(await service.finish(who, input), finished);
    assert.equal(writes, 1);
    // A protected backup restores the completed object and durable row into a
    // different bucket. Publication must not depend on the old multipart ID.
    const restoredD1 = sqliteD1();
    try {
      restoredD1.db.exec(
        "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT)",
      );
      restoredD1.db.exec(
        fs.readFileSync(
          path.join(
            app,
            "cloud/migrations/stage2-drafts/0024-large-upload.sql",
          ),
          "utf8",
        ),
      );
      restoredD1.db
        .prepare("INSERT INTO auth_users(id) VALUES(?)")
        .run(who.accountId);
      const savedRow = d1.db
        .prepare(
          "SELECT * FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?",
        )
        .get(who.accountId, input.operationId);
      restoredD1.db
        .prepare(
          "INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)",
        )
        .run(
          savedRow.owner_id,
          savedRow.operation_id,
          savedRow.request_hash,
          savedRow.revision,
          savedRow.state,
          savedRow.payload,
        );
      const restoredObjects = new Map(
        [...objects].map(([key, parts]) => [
          key,
          parts.map((part) => Uint8Array.from(part)),
        ]),
      );
      const targetBucket = {
        async get(key) {
          const chunks = restoredObjects.get(key);
          if (!chunks) return null;
          let index = 0;
          return {
            version: "restored-version",
            size: chunks.reduce((n, part) => n + part.length, 0),
            body: new ReadableStream({
              pull(controller) {
                if (index === chunks.length) controller.close();
                else controller.enqueue(chunks[index++]);
              },
            }),
          };
        },
        resumeMultipartUpload() {
          throw Error(
            "restored completion must not reuse the old multipart upload",
          );
        },
      };
      const restoredService = new LargeUploadService(
        new D1LargeUploadRepository(restoredD1, async () => []),
        new R2LargeUploadStorage(targetBucket),
        async (_principal, state, storage) => {
          const proof = await storage.verify({
            ownerId: state.ownerId,
            operationId: state.operationId,
            attemptId: state.attemptId,
            uploadId: state.uploadId,
            byteLength: state.byteLength,
            originalSha256: state.originalSha256,
          });
          assert.ok(proof);
          return { synthetic: "restored-completion-verified" };
        },
      );
      assert.equal(
        (await restoredService.statusByOperation(who, input.operationId)).state,
        "complete",
      );
      assert.deepEqual(
        await restoredService.publishByOperation(who, input.operationId),
        { synthetic: "restored-completion-verified" },
      );
    } finally {
      restoredD1.db.close();
    }
    const retryInput = { ...input, operationId: randomUUID() };
    const firstAttempt = await service.start(who, retryInput);
    loseNextWrite = true;
    await assert.rejects(service.part(who, retryInput, 1, hash, data));
    assert.equal((await service.status(who, retryInput)).state, "unknown");
    const restarted = await service.restart(who, retryInput);
    assert.equal(restarted.operationId, firstAttempt.operationId);
    assert.notEqual(restarted.attemptId, firstAttempt.attemptId);
    await service.part(who, retryInput, 1, hash, data);
    assert.equal((await service.finish(who, retryInput)).state, "complete");
    const apiInput = { ...input, operationId: randomUUID() };
    const jsonRequest = (
      name,
      body,
      type = "Application/JSON; charset=utf-8",
    ) =>
      new Request(`https://example.invalid/api/local/v2/intake/${name}`, {
        method: "POST",
        headers: { "content-type": type },
        body: JSON.stringify(body),
      });
    await assert.rejects(
      dispatchLargeUpload(
        jsonRequest(
          "large-start",
          {
            contractVersion: "unnc-stage2-v1",
            ...apiInput,
          },
          "text/plain",
        ),
        who,
        service,
      ),
      { code: "INVALID_INPUT", status: 415 },
    );
    const apiStart = await dispatchLargeUpload(
      jsonRequest("large-start", {
        contractVersion: "unnc-stage2-v1",
        ...apiInput,
      }),
      who,
      service,
    );
    assert.equal(apiStart.state, "uploading");
    assert.equal(Object.hasOwn(apiStart, "uploadId"), false);
    const partRequest = (type = "Application/Octet-Stream") =>
      new Request("https://example.invalid/api/local/v2/intake/large-part", {
        method: "POST",
        headers: {
          "content-type": type,
          "X-Upload-Operation": apiInput.operationId,
          "X-Upload-Part-Number": "1",
          "X-Upload-Part-Sha256": hash,
        },
        body: data,
      });
    await assert.rejects(
      dispatchLargeUpload(partRequest("application/pdf"), who, service),
      { code: "INVALID_INPUT", status: 415 },
    );
    await assert.rejects(
      dispatchLargeUpload(partRequest(), other, service),
      (error) => error.code === "NOT_FOUND",
    );
    const apiPart = await dispatchLargeUpload(partRequest(), who, service);
    assert.equal(apiPart.completedParts, 1);
    const apiDone = await dispatchLargeUpload(
      jsonRequest("large-finish", {
        contractVersion: "unnc-stage2-v1",
        operationId: apiInput.operationId,
      }),
      who,
      service,
    );
    assert.equal(apiDone.state, "verified");
    assert.equal(apiDone.originalSha256, hash);
    const originalFetch = globalThis.fetch;
    try {
      let losePartResponse = true,
        statusReads = 0,
        offlinePath = "",
        blockedWrites = 0;
      globalThis.fetch = async (url, options) => {
        const request = new Request(
          new URL(String(url), "https://example.invalid"),
          options,
        );
        try {
          const path = new URL(request.url).pathname;
          if (path.endsWith("/large-status") && ++statusReads === 1)
            return new Response(null, { status: 503 });
          if (offlinePath && path.endsWith(offlinePath)) {
            blockedWrites++;
            return new Response(null, { status: 503 });
          }
          const result = await dispatchLargeUpload(request, who, service);
          if (losePartResponse && request.url.endsWith("/large-part")) {
            losePartResponse = false;
            throw Error("synthetic lost browser response");
          }
          return Response.json(result);
        } catch (error) {
          if (error.message === "synthetic lost browser response") throw error;
          // Keep the simulated outage active through automatic retries.
          if (
            request.method === "POST" &&
            /large-(part|finish)$/.test(request.url)
          )
            offlinePath = new URL(request.url).pathname;
          return Response.json(
            { code: error.code ?? "UNAVAILABLE" },
            { status: error.status ?? 503 },
          );
        }
      };
      const file = new File(
        [new Uint8Array(5 * 1024 * 1024).fill(8), Uint8Array.of(1, 2, 3)],
        "large-synthetic.pdf",
        { type: "application/pdf" },
      );
      const opts = {
        operationId: randomUUID(),
        courseId,
        generateExercises: true,
        reviewBeforeArchive: true,
        csrfToken: "synthetic",
        signal: new AbortController().signal,
      };
      const originalSlice = file.slice.bind(file);
      let reads = 0;
      file.slice = (...args) => {
        reads++;
        return originalSlice(...args);
      };
      const preparedHash = await hashLargeUploadFile(file, opts.signal);
      assert.equal(reads, 2);
      const before = writes;
      const uploaded = await stageLargeUpload(file, opts);
      assert.equal(uploaded.state, "verified");
      assert.equal(statusReads, 2);
      assert.equal(uploaded.originalSha256, preparedHash);
      assert.equal(
        reads,
        4,
        "staging reuses the digest and reads each part only for upload",
      );
      const cancelled = new AbortController();
      cancelled.abort();
      await assert.rejects(hashLargeUploadFile(file, cancelled.signal), {
        code: "NETWORK_ERROR",
      });
      assert.equal(uploaded.completedParts, 2);
      assert.equal(
        writes - before,
        2,
        "lost response must not resend the stored part",
      );
      const different = new File(
        [new Uint8Array(file.size).fill(9)],
        file.name,
        { type: "application/pdf" },
      );
      await assert.rejects(stageLargeUpload(different, opts));
      assert.equal(
        writes - before,
        2,
        "same operation cannot accept a different file",
      );
      const retryOptions = { ...opts, operationId: randomUUID() };
      const small = new File([Uint8Array.of(4, 5, 6)], "retry-synthetic.pdf", {
        type: "application/pdf",
      });
      loseNextWrite = true;
      const uncertain = await stageLargeUpload(small, retryOptions);
      assert.equal(uncertain.state, "unknown");
      assert.equal(blockedWrites, 3);
      offlinePath = "";
      const restart = await stageLargeUpload(small, {
        ...retryOptions,
        restartUnknown: true,
      });
      assert.equal(restart.state, "verified");
      assert.equal(restart.operationId, uncertain.operationId);
      const keptId = randomUUID();
      const twoParts = new File(
        [new Uint8Array(5 * 1024 * 1024).fill(4), Uint8Array.of(7)],
        "resume-synthetic.pdf",
      );
      const resumeOptions = { ...opts, operationId: keptId };
      const progressSeen = [];
      failOnWrite = writes + 2;
      const beforeKept = writes;
      const partial = await stageLargeUpload(twoParts, {
        ...resumeOptions,
        onProgress: (progress) => progressSeen.push(progress.completedParts),
      });
      assert.equal(partial.state, "unknown");
      assert.equal(partial.completedParts, 1);
      assert.equal(writes, beforeKept + 2);
      const attempt = (await service.statusByOperation(who, keptId)).attemptId;
      assert.equal(
        (await stageLargeUpload(twoParts, resumeOptions)).state,
        "unknown",
      );
      assert.equal(writes, beforeKept + 2);
      offlinePath = "";
      const resumed = await stageLargeUpload(twoParts, {
        ...resumeOptions,
        resumeUncertain: true,
      });
      assert.equal(resumed.state, "verified");
      assert.equal(resumed.completedParts, 2);
      assert.equal(writes, beforeKept + 3);
      assert.equal(
        (await service.statusByOperation(who, keptId)).attemptId,
        attempt,
      );
      assert.ok(progressSeen.includes(1));
      const finishId = randomUUID();
      const finishFile = new File([Uint8Array.of(9)], "finish-uncertain.pdf");
      failNextComplete = true;
      const unfinished = await stageLargeUpload(finishFile, {
        ...opts,
        operationId: finishId,
      });
      assert.equal(unfinished.state, "unknown");
      assert.equal(unfinished.completedParts, unfinished.totalParts);
      offlinePath = "";
      const closed = await stageLargeUpload(finishFile, {
        ...opts,
        operationId: finishId,
        resumeUncertain: true,
      });
      assert.equal(closed.state, "verified");
      const restoredOptions = { ...opts, operationId: randomUUID() };
      const restoredInput = {
        operationId: restoredOptions.operationId,
        filename: small.name,
        byteLength: small.size,
        originalSha256: digest(Uint8Array.of(4, 5, 6)),
        courseId,
        generateExercises: true,
        reviewBeforeArchive: true,
      };
      const oldAttempt = await service.start(who, restoredInput);
      await repo.requireRestoredRestart(oldAttempt);
      const beforeRestart = writes;
      const prompt = await stageLargeUpload(small, restoredOptions);
      assert.equal(prompt.restartRequired, true);
      assert.equal(
        writes,
        beforeRestart,
        "status alone must not restart a restored upload",
      );
      const reuploaded = await stageLargeUpload(small, {
        ...restoredOptions,
        restartRestored: true,
      });
      assert.equal(reuploaded.state, "verified");
      assert.equal(writes, beforeRestart + 1);
      assert.notEqual(
        (await service.status(who, restoredInput)).attemptId,
        oldAttempt.attemptId,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
    const officeService = new LargeUploadService(
      repo,
      new R2LargeUploadStorage(bucket),
      undefined,
      true,
    );
    for (const filename of ["synthetic.docx", "synthetic.pptx"]) {
      const officeInput = { ...input, operationId: randomUUID(), filename };
      assert.equal(
        (await officeService.start(who, officeInput)).state,
        "uploading",
      );
      await officeService.part(who, officeInput, 1, hash, data);
      assert.equal(
        (await officeService.finish(who, officeInput)).state,
        "complete",
      );
    }
    await assert.rejects(
      officeService.start(who, {
        ...input,
        operationId: randomUUID(),
        filename: "synthetic.png",
      }),
      { code: "INVALID_INPUT" },
    );
    const imageService = new LargeUploadService(
      repo,
      new R2LargeUploadStorage(bucket),
      undefined,
      false,
      true,
    );
    for (const filename of [
      "synthetic.png",
      "synthetic.jpg",
      "synthetic.jpeg",
    ]) {
      const imageInput = { ...input, operationId: randomUUID(), filename };
      assert.equal(
        (await imageService.start(who, imageInput)).state,
        "uploading",
      );
      await imageService.part(who, imageInput, 1, hash, data);
      assert.equal(
        (await imageService.finish(who, imageInput)).state,
        "complete",
      );
    }
    await assert.rejects(
      imageService.start(who, {
        ...input,
        operationId: randomUUID(),
        filename: "synthetic.docx",
      }),
      { code: "INVALID_INPUT" },
    );
    const mirrorStorage = new R2LargeUploadStorage(bucket),
      mirrored = new LargeUploadService(
        repo,
        mirrorStorage,
        undefined,
        false,
        false,
        true,
      );
    const mirrorInput = { ...input, operationId: randomUUID() },
      mirrorState = await mirrored.start(who, mirrorInput);
    loseNextWrite = true;
    const writesBefore = writes;
    await assert.rejects(mirrored.part(who, mirrorInput, 1, hash, data));
    const uncertain = await mirrored.status(who, mirrorInput);
    assert.equal(uncertain.state, "unknown");
    assert.deepEqual(uncertain.pending, {
      partNumber: 1,
      sha256: hash,
      byteLength: data.length,
    });
    assert.deepEqual(
      await mirrorStorage.readMirroredPart(
        {
          ownerId: uncertain.ownerId,
          operationId: uncertain.operationId,
          attemptId: uncertain.attemptId,
          uploadId: uncertain.uploadId,
          byteLength: uncertain.byteLength,
          originalSha256: uncertain.originalSha256,
        },
        1,
        hash,
      ),
      data,
    );
    assert.equal(
      writes,
      writesBefore + 1,
      "readback must not resend the uncertain multipart write",
    );
    assert.equal(uncertain.attemptId, mirrorState.attemptId);
    const snapshot = await inspectMirroredUploadSnapshot(
      uncertain,
      mirrorStorage,
    );
    const mirrorKey = `upload-parts/${uncertain.ownerId}/${uncertain.operationId}/${uncertain.attemptId}/1`;
    assert.deepEqual(snapshot.references, [
      { key: mirrorKey, sha256: hash, byteLength: data.length },
    ]);
    assert.equal(snapshot.state.revision, uncertain.revision);
    const recoveryD1 = sqliteD1(),
      restoredObjects = new Map([[mirrorKey, [Uint8Array.from(data)]]]),
      restoredSessions = new Map();
    try {
      recoveryD1.db.exec(
        "CREATE TABLE auth_users(id TEXT PRIMARY KEY); CREATE TABLE material_intakes(owner_id TEXT,payload TEXT); CREATE TABLE material_ocr_artifacts(owner_id TEXT,byte_length INTEGER,created_at TEXT)",
      );
      recoveryD1.db.exec(
        fs.readFileSync(
          path.join(
            app,
            "cloud/migrations/stage2-drafts/0024-large-upload.sql",
          ),
          "utf8",
        ),
      );
      recoveryD1.db
        .prepare("INSERT INTO auth_users VALUES(?)")
        .run(who.accountId);
      const saved = d1.db
        .prepare(
          "SELECT * FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?",
        )
        .get(who.accountId, uncertain.operationId);
      recoveryD1.db
        .prepare(
          "INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)",
        )
        .run(
          saved.owner_id,
          saved.operation_id,
          saved.request_hash,
          saved.revision,
          saved.state,
          saved.payload,
        );
      const target = {
        async createMultipartUpload(key) {
          const id = randomUUID();
          restoredSessions.set(id, { key, parts: new Map() });
          return { uploadId: id };
        },
        resumeMultipartUpload(key, id) {
          assert.notEqual(
            id,
            uncertain.uploadId,
            "restored target must never reuse the old multipart ID",
          );
          return {
            async uploadPart(number, bytes) {
              const entry = restoredSessions.get(id);
              assert.equal(entry.key, key);
              entry.parts.set(number, Uint8Array.from(bytes));
              return { partNumber: number, etag: digest(bytes) };
            },
            async complete(parts) {
              const entry = restoredSessions.get(id);
              restoredObjects.set(
                key,
                parts.map((part) => entry.parts.get(part.partNumber)),
              );
              return { key };
            },
          };
        },
        async put(key, bytes) {
          if (restoredObjects.has(key)) return null;
          restoredObjects.set(key, [Uint8Array.from(bytes)]);
          return { size: bytes.length };
        },
        async get(key) {
          const chunks = restoredObjects.get(key);
          if (!chunks) return null;
          let index = 0;
          return {
            version: "restored-version",
            size: chunks.reduce((n, part) => n + part.length, 0),
            body: new ReadableStream({
              pull(c) {
                if (index === chunks.length) c.close();
                else c.enqueue(chunks[index++]);
              },
            }),
          };
        },
      };
      let fenceChecks = 0;
      const fence = async () => {
        fenceChecks++;
      };
      const recoveredRepo = new D1LargeUploadRepository(
        recoveryD1,
        async () => [{ sql: "SELECT 1", bindings: [] }],
      );
      const recoveredStorage = new R2LargeUploadStorage(target, fence),
        recoveredService = new LargeUploadService(
          recoveredRepo,
          recoveredStorage,
          undefined,
          false,
          false,
          true,
        );
      await assert.rejects(
        rebuildRestoredMirroredUpload({
          principal: other,
          snapshot: uncertain,
          repository: recoveredRepo,
          storage: recoveredStorage,
          service: recoveredService,
          assertRestoreFence: fence,
        }),
        { code: "FORBIDDEN" },
      );
      await assert.rejects(
        rebuildRestoredMirroredUpload({
          principal: who,
          snapshot: uncertain,
          repository: recoveredRepo,
          storage: recoveredStorage,
          service: recoveredService,
          async assertRestoreFence() {
            throw Error("synthetic fence lost");
          },
        }),
        /fence lost/,
      );
      assert.equal(
        (await recoveredRepo.read(who.accountId, uncertain.operationId))
          .revision,
        uncertain.revision,
      );
      const recovered = await rebuildRestoredMirroredUpload({
        principal: who,
        snapshot: uncertain,
        repository: recoveredRepo,
        storage: recoveredStorage,
        service: recoveredService,
        assertRestoreFence: fence,
      });
      assert.equal(recovered.state, "complete");
      assert.notEqual(recovered.attemptId, uncertain.attemptId);
      assert.notEqual(recovered.uploadId, uncertain.uploadId);
      assert.equal(recovered.originalSha256, uncertain.originalSha256);
      assert.ok(fenceChecks >= 4);
      assert.deepEqual(
        restoredObjects.get(mirrorKey)[0],
        data,
        "source backup mirror must be retained",
      );
      await assert.rejects(
        rebuildRestoredMirroredUpload({
          principal: who,
          snapshot: uncertain,
          repository: recoveredRepo,
          storage: recoveredStorage,
          service: recoveredService,
          assertRestoreFence: fence,
        }),
        { code: "REVISION_CONFLICT" },
      );
    } finally {
      recoveryD1.db.close();
    }
    objects.delete(mirrorKey);
    await assert.rejects(
      inspectMirroredUploadSnapshot(uncertain, mirrorStorage),
      { code: "SOURCE_UNAVAILABLE" },
    );
    await assert.rejects(
      inspectMirroredUploadSnapshot(
        { ...uncertain, pending: null },
        mirrorStorage,
      ),
      { code: "UNAVAILABLE" },
    );
  } finally {
    d1.db.close();
  }
});
