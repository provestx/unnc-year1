// Targeted frontend-owner contract tests. Upload HTTP replies are synthetic;
// no browser credentials, remote endpoint, or model request is used.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-background-upload-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const source = path.join(app, "hooks/use-background-intake-uploads.tsx");
await build({
  stdin: {
    contents:
      fs.readFileSync(source, "utf8") +
      "\nexport { BackgroundIntakeStore, IntakeClientError, selectedFile, requiresLargeUpload };",
    resolveDir: path.dirname(source),
    sourcefile: source,
    loader: "tsx",
  },
  outfile: path.join(temp, "owner.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "no-pdf-rendering-in-docx-owner-tests",
      setup(builder) {
        builder.onResolve({ filter: /pdf-upload$/ }, () => ({
          path: "pdf-upload",
          namespace: "synthetic-docx",
        }));
        builder.onLoad({ filter: /.*/, namespace: "synthetic-docx" }, () => ({
          contents:
            "export async function preparePdfUploadOrOriginal(_file, originalOnly=false){if(globalThis.pdfGate && _file.name.endsWith('.pdf'))await globalThis.pdfGate;if(globalThis.pdfFailure)throw globalThis.pdfFailure;globalThis.pdfPrepareModes?.push(originalOnly);if(globalThis.pdfContinuation)return {images:Array.from({length:8},(_,i)=>new File(['x'],`page-${i+1}.png`,{type:'image/png'})),originalOnly:false,continuationPages:9};return {images:[], originalOnly: originalOnly || Boolean(globalThis.pdfFallback)}} export async function preparePdfUploadBatch(_file,first){return [new File(['x'],`page-${first}.png`,{type:'image/png'})]}",
          loader: "js",
        }));
      },
    },
  ],
});
const {
  BackgroundIntakeStore,
  IntakeClientError,
  selectedFile,
  requiresLargeUpload,
} = await import(pathToFileURL(path.join(temp, "owner.mjs")));
const owner = "11111111-1111-4111-8111-111111111111",
  course = "22222222-2222-4222-8222-222222222222";
const intakeA = "33333333-3333-4333-8333-333333333333",
  intakeB = "44444444-4444-4444-8444-444444444444";
const status = (intakeId) => ({
  contractVersion: "unnc-stage2-v1",
  intakeId,
  revision: "revision-1",
  state: "staged",
  attempt: 0,
  receipt: null,
  draft: null,
  failure: null,
  retentionUntil: "2099-01-01T00:00:00Z",
});
const response = (id) => Response.json(status(id), { status: 202 });
test("large files pass local validation up to 90 MB; availability is checked asynchronously", () => {
  for (const extension of ["pdf", "docx", "pptx", "png", "jpg", "jpeg"]) {
    const input = {
      file: { name: `synthetic.${extension}`, size: 90_000_000 },
      courseId: course,
      generateExercises: false,
    };
    assert.doesNotThrow(() => selectedFile(input));
    assert.throws(
      () =>
        selectedFile({ ...input, file: { ...input.file, size: 90_000_001 } }),
      { code: "INVALID_INPUT" },
    );
  }
});
test("existing larger selection is accepted only for a bound retry", () => {
  const input = {
    file: { name: "legacy.pdf", size: 100_000_000 },
    courseId: course,
    generateExercises: false,
  };
  assert.throws(() => selectedFile(input), { code: "INVALID_INPUT" });
  assert.doesNotThrow(() => selectedFile(input, true));
  assert.throws(
    () =>
      selectedFile(
        { ...input, file: { ...input.file, size: 100_000_001 } },
        true,
      ),
    { code: "INVALID_INPUT" },
  );
});
test("the exact legacy limit uses regular upload; files above use large upload", () => {
  const limit = 20 * 1024 * 1024;
  for (const extension of ["pdf", "docx", "pptx"]) {
    assert.equal(
      requiresLargeUpload({ name: `synthetic.${extension}`, size: limit - 1 }),
      false,
    );
    assert.equal(
      requiresLargeUpload({ name: `synthetic.${extension}`, size: limit }),
      false,
    );
    assert.equal(
      requiresLargeUpload({ name: `synthetic.${extension}`, size: limit + 1 }),
      true,
    );
    assert.doesNotThrow(() =>
      selectedFile({
        file: { name: `synthetic.${extension}`, size: limit },
        courseId: course,
        generateExercises: false,
      }),
    );
  }
  assert.equal(
    requiresLargeUpload({ name: "synthetic.png", size: 8 * 1024 * 1024 }),
    false,
  );
  assert.equal(
    requiresLargeUpload({ name: "synthetic.png", size: 8 * 1024 * 1024 + 1 }),
    true,
  );
});
const file = (name) =>
  new File(["SYNTHETIC_PRIVATE_BYTES_NOT_PERSISTED"], name, {
    lastModified: 7,
  });
const rejection = (status) =>
  Response.json(
    {
      contractVersion: "unnc-stage2-v1",
      error: {
        code: status === 415 ? "INVALID_INPUT" : "FORBIDDEN",
        retryable: false,
        requestId: "synthetic-rejection",
      },
    },
    { status },
  );
const until = async (condition) => {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw Error("Synthetic owner state did not settle");
};
function environment(t) {
  const original = {
    window: globalThis.window,
    sessionStorage: globalThis.sessionStorage,
    fetch: globalThis.fetch,
    pdfFallback: globalThis.pdfFallback,
    pdfPrepareModes: globalThis.pdfPrepareModes,
    pdfContinuation: globalThis.pdfContinuation,
    pdfGate: globalThis.pdfGate,
    pdfFailure: globalThis.pdfFailure,
  };
  const storage = new Map();
  globalThis.window = new EventTarget();
  globalThis.sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  t.after(async () => {
    for (let turn = 0; turn < 20; turn++)
      await new Promise((resolve) => setTimeout(resolve, 0));
    storage.clear();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  return storage;
}
test("starting an upload drops file-less leftovers and does not treat the new row as unconfirmed", async (t) => {
  const storage = environment(t);
  storage.set(
    `background-intake:${owner}`,
    JSON.stringify({
      entries: [
        {
          localId: `local:${crypto.randomUUID()}`,
          operationId: crypto.randomUUID(),
          courseId: course,
          filename: "Vol2.pdf",
          size: 12,
          generateExercises: false,
        },
      ],
    }),
  );
  globalThis.fetch = async () =>
    new Promise(() => {
      /* keep the new upload in flight */
    });
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.activate();
  const leftover = store.getSnapshot().entries[0];
  assert.equal(leftover.outcomeUnconfirmed, true);
  const localId = store.start({
    file: file("Vol2.pdf"),
    courseId: course,
    generateExercises: false,
  });
  assert.equal(
    store
      .getSnapshot()
      .entries.some((entry) => entry.localId === leftover.localId),
    false,
  );
  const current = store.get(localId);
  assert.equal(current.outcomeUnconfirmed, false);
  assert.doesNotMatch(current.message, /上次上传结果仍未确认/);
  store.deactivate();
});
test("AI-off PDFs skip scan-page continuation even when the browser prepared later pages", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  let visualContinuation = false;
  globalThis.fetch = async (_url, init) => {
    visualContinuation = init.body.get("visualContinuation") === "true";
    return response(intakeA);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.activate();
  const localId = store.start({
    file: file("synthetic.pdf"),
    courseId: course,
    generateExercises: false,
  });
  await until(() => store.get(localId)?.phase === "accepted");
  assert.equal(visualContinuation, false);
  assert.equal(store.get(localId).continuationPending, false);
  assert.doesNotMatch(store.get(localId).message, /后续页面尚未全部交接/);
  store.deactivate();
});
test("a leftover unconfirmed local record does not look like a page refresh", (t) => {
  const storage = environment(t);
  storage.set(
    `background-intake:${owner}`,
    JSON.stringify({
      entries: [
        {
          localId: `local:${crypto.randomUUID()}`,
          operationId: crypto.randomUUID(),
          courseId: course,
          filename: "Vol1-full.pdf",
          size: 30_000_000,
          generateExercises: true,
        },
      ],
    }),
  );
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  const leftover = store.getSnapshot().entries[0];
  assert.equal(leftover.outcomeUnconfirmed, true);
  assert.match(leftover.message, /上次上传结果仍未确认/);
  assert.doesNotMatch(JSON.stringify(store.getSnapshot()), /页面已刷新/);
});
test("reload retains unresolved uploads after a long acknowledged history", (t) => {
  const storage = environment(t);
  const entries = Array.from({ length: 101 }, (_, index) => ({
    localId: `local:${crypto.randomUUID()}`,
    operationId: crypto.randomUUID(),
    courseId: course,
    filename: `${index}.docx`,
    size: 1,
    generateExercises: false,
    ...(index < 100 ? { intakeId: intakeA, acknowledged: true } : {}),
  }));
  storage.set(`background-intake:${owner}`, JSON.stringify({ entries }));
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  const recovered = store.getSnapshot().entries;
  assert.equal(recovered.at(-1).operationId, entries.at(-1).operationId);
  assert.equal(recovered.at(-1).outcomeUnconfirmed, true);
});
test("uploads outlive the form, dedupe double click, and old A settlement cannot replace latest B guide", async (t) => {
  const storage = environment(t),
    sends = [],
    held = new Map(),
    publications = [];
  globalThis.fetch = async (_url, init) => {
    const name = init.body.get("filename");
    sends.push({ name, operationId: init.body.get("operationId") });
    return new Promise((resolve) => held.set(name, resolve));
  };
  storage.set(
    `background-intake:${owner}`,
    JSON.stringify({
      entries: [
        {
          localId: `local:${crypto.randomUUID()}`,
          operationId: crypto.randomUUID(),
          courseId: course,
          filename: "Vol1-full.pdf",
          size: 30_000_000,
          generateExercises: true,
        },
      ],
    }),
  );
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", (...args) =>
    publications.push(args),
  );
  const leftoverId = store.getSnapshot().entries[0]?.localId;
  assert.ok(leftoverId);
  assert.doesNotMatch(JSON.stringify(store.getSnapshot()), /页面已刷新/);
  store.activate();
  const a = file("a.docx"),
    b = file("b.docx");
  const idA = store.start({
    file: a,
    courseId: course,
    generateExercises: false,
  });
  assert.equal(
    store.start({ file: a, courseId: course, generateExercises: false }),
    idA,
  );
  const idB = store.start({
    file: b,
    courseId: course,
    generateExercises: true,
  });
  assert.equal(
    store.getSnapshot().entries.some((entry) => entry.localId === leftoverId),
    false,
  );
  assert.equal(store.getSnapshot().entries.length, 2);
  await until(() => sends.length === 2);
  assert.deepEqual(sends.map((item) => item.name).sort(), ["a.docx", "b.docx"]);
  held.get("b.docx")(response(intakeB));
  await until(() => store.get(idB).phase === "accepted");
  held.get("a.docx")(response(intakeA));
  await until(() => store.get(idA).phase === "accepted");
  assert.equal(
    publications.filter(([, kind]) => kind === "uploadTransfer").at(-1)[2]
      .localId,
    idB,
  );
  assert.equal(
    publications.filter(([, kind]) => kind === "upload").at(-1)[2].intakeId,
    intakeB,
  );
  assert.equal(sends.length, 2);
  assert.ok(
    ![...storage.values()].join("").includes("SYNTHETIC_PRIVATE_BYTES"),
  );
  store.deactivate();
});
test("an exact queue receipt recovers a lost response, across reload and without a second POST", async (t) => {
  environment(t);
  const uploads = [],
    publications = [],
    received = [];
  globalThis.fetch = async (_url, init) => {
    uploads.push(init.body.get("operationId"));
    throw Error("lost response");
  };
  window.addEventListener("workbench-background-upload-received", (event) =>
    received.push(event.detail),
  );
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  first.activate();
  const start = () =>
    first.start({
      file: file("same.docx"),
      courseId: course,
      generateExercises: false,
    });
  const other = start(),
    target = start();
  await until(() => first.get(target).phase === "unknown");
  assert.equal(uploads.length, 2);
  first.deactivate();
  const store = new BackgroundIntakeStore(owner, "csrf", (...args) =>
    publications.push(args),
  );
  store.activate();
  const item = {
    filename: "same.docx",
    courseId: course,
    generateExercises: false,
    intakeId: intakeA,
    uploadReceipt: { accountId: owner, operationId: uploads[1] },
  };
  for (const patch of [
    { uploadReceipt: undefined },
    {
      uploadReceipt: {
        accountId: crypto.randomUUID(),
        operationId: uploads[1],
      },
    },
    { courseId: crypto.randomUUID() },
    { generateExercises: true },
  ]) {
    store.acknowledge([intakeA], [{ ...item, ...patch }]);
    assert.equal(store.get(target).intakeId, undefined);
  }
  store.acknowledge([intakeA], [item]);
  store.acknowledge([intakeA], [item]);
  assert.equal(store.get(target).intakeId, intakeA);
  assert.equal(store.get(target).phase, "accepted");
  assert.equal(store.get(target).acknowledged, true);
  assert.equal(store.get(other).intakeId, undefined);
  assert.equal(store.get(other).outcomeUnconfirmed, true);
  assert.deepEqual(received, [
    { accountId: owner, localId: target, courseId: course, intakeId: intakeA },
  ]);
  assert.equal(publications.filter(([, name]) => name === "upload").length, 1);
  assert.deepEqual(publications.at(-1), [
    owner,
    "uploadTransfer",
    { localId: target, courseId: course, state: "accepted", intakeId: intakeA },
  ]);
  assert.equal(uploads.length, 2);
  store.deactivate();
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  assert.equal(restored.get(target).acknowledged, true);
  assert.equal(restored.get(other).acknowledged, false);
});
test("unknown explicit retry reuses its operation; reload is interrupted and never automatically posts", async (t) => {
  environment(t);
  const operations = [];
  let fail = true;
  globalThis.fetch = async (_url, init) => {
    operations.push(init.body.get("operationId"));
    if (fail) throw Error("synthetic lost response");
    return response(intakeA);
  };
  const store = new BackgroundIntakeStore(owner, "csrf", () => {});
  store.activate();
  const original = file("retry.docx"),
    id = store.start({
      file: original,
      courseId: course,
      generateExercises: false,
    });
  await until(() => store.get(id).phase === "unknown");
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  restored.activate();
  assert.equal(restored.get(id).phase, "interrupted");
  assert.equal(restored.get(id).hasFile, false);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(operations.length, 1);
  fail = false;
  store.retry(id);
  await until(() => store.get(id).phase === "accepted");
  assert.equal(operations.length, 2);
  assert.equal(operations[0], operations[1]);
  store.deactivate();
  restored.deactivate();
});
test("reselection uses a persisted digest when file modification time changes", async (t) => {
  environment(t);
  const operations = [];
  globalThis.fetch = async (_url, init) => {
    operations.push(init.body.get("operationId"));
    if (operations.length === 1) throw Error("synthetic lost response");
    return response(intakeA);
  };
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  first.activate();
  const id = first.start({
    file: file("same.docx"),
    courseId: course,
    generateExercises: false,
  });
  await until(() => first.get(id).phase === "unknown");
  first.deactivate();
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  restored.activate();
  const wrong = new File(["X".repeat(file("same.docx").size)], "same.docx", {
    lastModified: 99,
  });
  restored.retry(id, wrong);
  await until(() => restored.get(id).message.includes("内容与原文件不一致"));
  assert.equal(operations.length, 1);
  const copy = new File(
    ["SYNTHETIC_PRIVATE_BYTES_NOT_PERSISTED"],
    "same.docx",
    { lastModified: 99 },
  );
  restored.retry(id, copy);
  await until(() => restored.get(id).phase === "accepted");
  assert.deepEqual(operations, [operations[0], operations[0]]);
  restored.deactivate();
});
test("original-only PDF fallback remains bound to the same retry after reload", async (t) => {
  environment(t);
  globalThis.pdfFallback = true;
  globalThis.pdfPrepareModes = [];
  const ops = [];
  globalThis.fetch = async (_url, init) => {
    ops.push(init.body.get("operationId"));
    assert.equal(init.body.getAll("images").length, 0);
    assert.equal(init.body.get("reviewBeforeArchive"), null);
    if (ops.length === 1) throw Error("synthetic lost response");
    return response(intakeA);
  };
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  first.activate();
  const original = file("source.pdf");
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: false,
  });
  await until(() => first.get(id).phase === "unknown");
  assert.equal(first.get(id).originalOnly, true);
  first.deactivate();
  globalThis.pdfFallback = false;
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  restored.activate();
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "accepted");
  assert.deepEqual(globalThis.pdfPrepareModes, [true, true]);
  assert.equal(ops[0], ops[1]);
  assert.match(restored.get(id).message, /扫描件需要之后补识别/);
  restored.deactivate();
});
test("uncertain upload does not switch to original-only on retry", async (t) => {
  environment(t);
  globalThis.pdfFallback = false;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw Error("synthetic lost response");
  };
  const store = new BackgroundIntakeStore(owner, "csrf", () => {});
  store.activate();
  const id = store.start({
    file: file("source.pdf"),
    courseId: course,
    generateExercises: true,
  });
  await until(() => store.get(id).phase === "unknown");
  globalThis.pdfFallback = true;
  store.retry(id);
  await until(() => store.get(id).phase === "unknown");
  assert.equal(calls, 1);
  assert.notEqual(store.get(id).originalOnly, true);
  store.deactivate();
});

test("pre-existing uncertain original-only upload keeps its legacy request parameters", async (t) => {
  const storage = environment(t);
  globalThis.pdfFallback = true;
  const flags = [];
  globalThis.fetch = async (_url, init) => {
    flags.push(init.body.get("reviewBeforeArchive"));
    if (flags.length === 1) throw Error("synthetic lost response");
    return response(intakeA);
  };
  const original = file("source.pdf");
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: false,
    reviewBeforeArchive: true,
  });
  await until(() => first.get(id).phase === "unknown");
  first.deactivate();
  const key = `background-intake:${owner}`;
  const snapshot = JSON.parse(storage.get(key));
  delete snapshot.entries.find((entry) => entry.localId === id)
    .reviewBeforeArchive;
  storage.set(key, JSON.stringify(snapshot));
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  restored.activate();
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "accepted");
  assert.deepEqual(flags, ["true", null]);
  restored.deactivate();
});
test("scope cleanup/re-setup accepts new uploads and ignores the old scope's late reply", async (t) => {
  environment(t);
  let release;
  globalThis.fetch = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const publications = [],
    store = new BackgroundIntakeStore(owner, "csrf", (...args) =>
      publications.push(args),
    );
  store.activate();
  const id = store.start({
    file: file("old.docx"),
    courseId: course,
    generateExercises: true,
  });
  await until(() => release);
  store.deactivate();
  store.activate();
  release(response(intakeA));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(store.get(id).phase, "interrupted");
  assert.equal(publications.filter(([, kind]) => kind === "upload").length, 0);
  globalThis.fetch = async () => response(intakeB);
  const next = store.start({
    file: file("new.docx"),
    courseId: course,
    generateExercises: false,
  });
  await until(() => store.get(next).phase === "accepted");
  store.deactivate();
});
test("confirmation runs once, preserves unknown session, and read checks never repeat the write", async (t) => {
  environment(t);
  const store = new BackgroundIntakeStore(owner, "csrf", () => {});
  store.activate();
  let writes = 0,
    reads = 0;
  const session = { pendingConfirmation: { operationId: intakeB } };
  const input = {
    intakeId: intakeA,
    session,
    run: async () => {
      writes++;
      throw Error("synthetic lost response");
    },
    read: async () => {
      reads++;
      return status(intakeA);
    },
  };
  store.startConfirmation(input);
  store.startConfirmation(input);
  await until(
    () => store.getConfirmation(intakeA).phase === "unknown" && reads === 1,
  );
  assert.equal(writes, 1);
  assert.equal(store.getConfirmation(intakeA).session, session);
  store.checkConfirmation(intakeA);
  await until(() => reads === 2);
  assert.equal(writes, 1);
  store.deactivate();
});

test("reloaded unknown confirmation can read its state without a retained closure or another POST", async (t) => {
  environment(t);
  let writes = 0,
    initialReads = 0,
    networkReads = 0,
    boundReads = 0;
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  first.activate();
  first.startConfirmation({
    intakeId: intakeA,
    session: { pendingConfirmation: { operationId: intakeB } },
    run: async () => {
      writes++;
      throw Error("lost receipt");
    },
    read: async () => {
      initialReads++;
      return status(intakeA);
    },
  });
  await until(() => initialReads === 1);
  first.deactivate();
  globalThis.fetch = async (_url, init) => {
    assert.equal(init.method, "GET");
    networkReads++;
    return Response.json(status(intakeA));
  };
  const restored = new BackgroundIntakeStore(owner, "new-csrf", () => {});
  restored.activate();
  assert.equal(restored.getConfirmation(intakeA).session, undefined);
  assert.equal(restored.getConfirmation(intakeA).phase, "unknown");
  restored.checkConfirmation(intakeA);
  await until(
    () => networkReads === 1 && restored.getConfirmation(intakeA).status,
  );
  assert.equal(restored.getConfirmation(intakeA).phase, "unknown");
  restored.bindConfirmationRead(intakeA, async () => {
    boundReads++;
    return status(intakeA);
  });
  restored.checkConfirmation(intakeA);
  await until(() => boundReads === 1);
  assert.equal(writes, 1);
  assert.equal(networkReads, 1);
  restored.deactivate();
});

test("local confirmation validation does not become an unknown write or lock corrected input", async (t) => {
  environment(t);
  const store = new BackgroundIntakeStore(owner, "csrf", () => {});
  store.activate();
  let attempts = 0;
  const session = { pendingConfirmation: null };
  store.startConfirmation({
    intakeId: intakeA,
    session,
    run: async () => {
      attempts++;
      throw new IntakeClientError("INVALID_INPUT");
    },
    read: async () => status(intakeA),
  });
  await until(() => store.getConfirmation(intakeA).phase === "failed");
  assert.equal(store.getConfirmation(intakeA).canRetry, true);
  assert.equal(store.getConfirmation(intakeA).session, session);
  const receipt = {
    contractVersion: "unnc-stage2-v1",
    saved: true,
    intakeId: intakeA,
    operationId: intakeB,
    requestHash: "a".repeat(64),
    intakeRevision: "revision-2",
    materialVersionId: intakeB,
    uploadReceiptId: intakeB,
    taskIds: [],
    savedAt: "2026-10-27T00:00:00Z",
  };
  store.startConfirmation({
    intakeId: intakeA,
    session,
    run: async () => {
      attempts++;
      return receipt;
    },
    read: async () => status(intakeA),
  });
  await until(() => store.getConfirmation(intakeA).phase === "confirmed");
  assert.equal(attempts, 2);
  assert.equal(store.getConfirmation(intakeA).receipt, receipt);
  store.deactivate();
});

test("a validated conflict unlocks only after the same retained session discards pending; known failure survives reload", async (t) => {
  environment(t);
  const store = new BackgroundIntakeStore(owner, "csrf", () => {});
  store.activate();
  let attempts = 0,
    reads = 0;
  const session = {
    pendingConfirmation: { operationId: intakeB },
    hasConflict: true,
  };
  store.startConfirmation({
    intakeId: intakeA,
    session,
    run: async () => {
      attempts++;
      throw new IntakeClientError("REVISION_CONFLICT", false, 409);
    },
    read: async () => {
      reads++;
      return status(intakeA);
    },
  });
  await until(
    () => store.getConfirmation(intakeA).phase === "unknown" && reads === 1,
  );
  assert.equal(store.releaseRejectedConfirmation(intakeA, session), false);
  assert.equal(
    store.releaseRejectedConfirmation(intakeA, {
      pendingConfirmation: null,
      hasConflict: false,
    }),
    false,
  );
  // The caller's existing explicit conflict action has completed. The registry
  // receives the same retained session, never a fresh post-reload replacement.
  session.pendingConfirmation = null;
  session.hasConflict = false;
  assert.equal(store.releaseRejectedConfirmation(intakeA, session), true);
  assert.equal(store.getConfirmation(intakeA).phase, "failed");
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  restored.activate();
  assert.equal(restored.getConfirmation(intakeA).phase, "failed");
  assert.equal(restored.getConfirmation(intakeA).canRetry, true);
  assert.equal(restored.getConfirmation(intakeA).session, undefined);
  assert.equal(attempts, 1);
  store.startConfirmation({
    intakeId: intakeB,
    session,
    run: async () => {
      throw Error("unknown transport outcome");
    },
    read: async () => status(intakeB),
  });
  await until(() => store.getConfirmation(intakeB).phase === "unknown");
  assert.equal(store.releaseRejectedConfirmation(intakeB, session), false);
  store.deactivate();
  restored.deactivate();
});

test("background scanned upload stages later pages and reconciles a lost batch response", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    through = 8,
    batchPosts = 0,
    uploads = 0;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      uploads++;
      parent = init.body.get("operationId");
      assert.equal(init.body.get("visualContinuation"), "true");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?"))
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: through === 9 ? "ready" : "collecting",
        stagedThrough: through,
        totalPages: 9,
        resumable: false,
      });
    if (path.endsWith("/intake/visual-batch")) {
      batchPosts++;
      assert.equal(init.body.get("firstPage"), "9");
      through = 9;
      throw Error("SYNTHETIC_LOST_RESPONSE_AFTER_COMMIT");
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(
    () =>
      store.getSnapshot().entries.find((entry) => entry.localId === localId)
        ?.phase === "accepted",
  );
  const entry = store
    .getSnapshot()
    .entries.find((value) => value.localId === localId);
  assert.equal(entry.continuationPending, false);
  assert.equal(uploads, 1);
  assert.equal(batchPosts, 1);
  store.deactivate();
});

test("after refresh a staged original resumes later pages without uploading it again", async (t) => {
  const storage = environment(t);
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const localId = `local:${crypto.randomUUID()}`;
  const parent = crypto.randomUUID(),
    revision = crypto.randomUUID();
  storage.set(
    `background-intake:${owner}`,
    JSON.stringify({
      entries: [
        {
          localId,
          operationId: parent,
          intakeId: intakeA,
          filename: source.name,
          size: source.size,
          lastModified: source.lastModified,
          sourceSha256: digest,
          courseId: course,
          generateExercises: true,
          continuationPending: true,
        },
      ],
    }),
  );
  let through = 8,
    batchPosts = 0,
    uploads = 0;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      uploads++;
      throw Error("must not re-upload original");
    }
    if (path.includes("/intake/visual-progress?"))
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: through === 9 ? "ready" : "collecting",
        stagedThrough: through,
        totalPages: 9,
        resumable: false,
      });
    if (path.endsWith("/intake/visual-batch")) {
      batchPosts++;
      through = 9;
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.activate();
  assert.equal(store.getSnapshot().entries[0].phase, "interrupted");
  store.retry(localId, source);
  await until(() => store.getSnapshot().entries[0].phase === "accepted");
  assert.equal(store.getSnapshot().entries[0].continuationPending, false);
  assert.equal(uploads, 0);
  assert.equal(batchPosts, 1);
  store.deactivate();
});

test("visual continuation waits while text parse is running instead of interrupting the checkpoint", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    state = "parsing",
    through = 8,
    batchPosts = 0,
    parseReads = 0;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      if (state === "parsing" && ++parseReads === 2) state = "collecting";
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state,
        stagedThrough: through,
        totalPages: 9,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/draft"))
      throw Error("must not dispatch parse from visual continuation");
    if (path.endsWith("/intake/visual-batch")) {
      if (state !== "collecting")
        throw Error("must not stage images before parse reaches confirmation");
      batchPosts++;
      through = 9;
      state = "ready";
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 6000;
    const poll = () =>
      store.getSnapshot().entries.find((entry) => entry.localId === localId)
        ?.phase === "accepted"
        ? resolve()
        : Date.now() > deadline
          ? reject(Error("continuation did not wait through parse"))
          : setTimeout(poll, 20);
    poll();
  });
  assert.equal(batchPosts, 1);
  assert.equal(
    store.getSnapshot().entries.find((entry) => entry.localId === localId)
      .continuationPending,
    false,
  );
  store.deactivate();
});

test("a lost parse response waits for parsing rather than issuing a conflicting parse operation", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    state = "staged",
    through = 8,
    parsePosts = 0,
    parsingReads = 0;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      if (state === "parsing" && ++parsingReads === 2) state = "collecting";
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state,
        stagedThrough: through,
        totalPages: state === "staged" || state === "parsing" ? null : 9,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/draft")) {
      parsePosts++;
      state = "parsing";
      throw Error("SYNTHETIC_PARSE_RESPONSE_LOST");
    }
    if (path.endsWith("/intake/visual-batch")) {
      through = 9;
      state = "ready";
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 6000;
    const poll = () =>
      store.getSnapshot().entries.find((entry) => entry.localId === localId)
        ?.phase === "accepted"
        ? resolve()
        : Date.now() > deadline
          ? reject(Error("continuation did not settle"))
          : setTimeout(poll, 20);
    poll();
  });
  assert.equal(parsePosts, 1);
  store.deactivate();
});

test("a manually reviewed long scan keeps the original prepared pages and review intent", async (t) => {
  environment(t);
  globalThis.pdfPrepareModes = [];
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const images = Array.from(
    { length: 8 },
    (_, i) => new File(["x"], `page-${i + 1}.png`, { type: "image/png" }),
  );
  const revision = crypto.randomUUID();
  let boundParent = "",
    through = 8;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      boundParent = init.body.get("operationId");
      assert.equal(init.body.get("reviewBeforeArchive"), "true");
      assert.equal(init.body.get("visualContinuation"), "true");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?"))
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: boundParent,
        originalSha256: digest,
        state: through === 9 ? "ready" : "collecting",
        stagedThrough: through,
        totalPages: 9,
        resumable: false,
      });
    if (path.endsWith("/intake/visual-batch")) {
      through = 9;
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
    reviewBeforeArchive: true,
    prepared: { images, originalOnly: false, continuationPages: 9 },
  });
  await until(
    () =>
      store.getSnapshot().entries.find((entry) => entry.localId === localId)
        ?.phase === "accepted",
  );
  assert.equal(store.getSnapshot().entries[0].reviewBeforeArchive, true);
  assert.deepEqual(globalThis.pdfPrepareModes, []);
  assert.ok(boundParent);
  store.deactivate();
});

test("remount during prepare keeps the unsent upload running", async (t) => {
  environment(t);
  let release;
  globalThis.pdfGate = new Promise((resolve) => (release = resolve));
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return response(intakeA);
  };
  const store = new BackgroundIntakeStore(owner, "csrf", () => {});
  store.retain();
  const id = store.start({
    file: file("preparing.pdf"),
    courseId: course,
    generateExercises: true,
  });
  assert.equal(store.get(id).phase, "preparing");
  store.release();
  store.retain();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(store.get(id).phase, "preparing");
  assert.equal(store.get(id).outcomeUnconfirmed, false);
  globalThis.pdfGate = null;
  release();
  await until(() => store.get(id).phase === "accepted");
  assert.equal(calls, 1);
  store.deactivate();
});

test("reselecting the original file after a prepare unmount uploads and clears the leftover", async (t) => {
  environment(t);
  globalThis.pdfFallback = true;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return response(intakeA);
  };
  const original = file("lecture.pdf");
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: true,
  });
  first.deactivate();
  assert.equal(first.get(id).outcomeUnconfirmed, false);
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  restored.activate();
  assert.equal(restored.get(id).phase, "interrupted");
  assert.equal(restored.get(id).outcomeUnconfirmed, false);
  assert.doesNotMatch(restored.get(id).message, /上次上传结果仍未确认/);
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "accepted");
  assert.equal(calls, 1);
  assert.equal(restored.get(id).intakeId, intakeA);
  assert.equal(restored.get(id).acknowledged, true);
  restored.deactivate();
});

test("format rejection survives reloading and never re-dispatches the same upload", async (t) => {
  environment(t);
  globalThis.pdfFallback = true;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return rejection(415);
  };
  const original = file("broken.docx");
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: false,
  });
  await until(() => first.get(id).phase === "failed");
  assert.equal(first.get(id).fileRejected, true);
  first.retry(id);
  first.deactivate();
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  restored.activate();
  assert.equal(restored.get(id).fileRejected, true);
  assert.equal(restored.get(id).outcomeUnconfirmed, false);
  assert.match(restored.get(id).message, /格式未被接收/);
  restored.retry(id, original);
  assert.equal(restored.get(id).phase, "failed");
  assert.equal(calls, 1);
  restored.deactivate();
});

test("an original-file retry rejected by permissions can be retried after access returns", async (t) => {
  environment(t);
  globalThis.pdfFallback = true;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) return rejection(403);
    return response(intakeA);
  };
  const original = file("lecture.pdf");
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  first.activate();
  const id = first.start({
    file: original,
    courseId: course,
    generateExercises: true,
  });
  first.deactivate();
  const restored = new BackgroundIntakeStore(owner, "csrf", () => {});
  restored.activate();
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "failed");
  assert.equal(calls, 1);
  assert.equal(restored.get(id).outcomeUnconfirmed, false);
  assert.match(restored.get(id).message, /重新登录|账号/);
  restored.retry(id, original);
  await until(() => restored.get(id).phase === "accepted");
  assert.equal(calls, 2);
  restored.deactivate();
});

test("visual continuation waits through more than 300 parse polls then stages later pages", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    parseReads = 0,
    batchPosts = 0;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      const collecting = parseReads > 301;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: collecting ? (batchPosts ? "ready" : "collecting") : "parsing",
        stagedThrough: 8,
        parsedPages: collecting ? 9 : parseReads,
        totalPages: collecting ? 9 : 450,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/draft"))
      throw Error("must not dispatch parse from visual continuation");
    if (path.endsWith("/intake/visual-batch")) {
      batchPosts++;
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    if (
      store.getSnapshot().entries.find((entry) => entry.localId === localId)
        ?.phase === "accepted"
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(
    store.getSnapshot().entries.find((entry) => entry.localId === localId)
      ?.phase,
    "accepted",
  );
  assert.ok(parseReads > 301);
  assert.equal(batchPosts, 1);
  store.deactivate();
});

test("disconnect during parse keeps continuation pending and resumes the same operation", async (t) => {
  const storage = environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  let parent,
    parseReads = 0,
    batchPosts = 0,
    disconnected = false;
  const revision = crypto.randomUUID();
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: batchPosts ? "ready" : disconnected ? "collecting" : "parsing",
        stagedThrough: 8,
        totalPages: disconnected ? 9 : null,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/visual-batch")) {
      batchPosts++;
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(() => parseReads >= 2);
  store.deactivate();
  disconnected = true;
  const interrupted = JSON.parse(storage.get(`background-intake:${owner}`));
  assert.equal(interrupted.entries[0].continuationPending, true);
  assert.equal(batchPosts, 0);
  const restored = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  restored.continuationWaitMs = 0;
  restored.activate();
  restored.retry(localId, source);
  await until(() => restored.getSnapshot().entries[0].phase === "accepted");
  assert.equal(batchPosts, 1);
  restored.deactivate();
});

test("collecting without staged progress stops for manual restore instead of looping", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?"))
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: "collecting",
        stagedThrough: 8,
        totalPages: 9,
        resumable: false,
      });
    if (path.endsWith("/intake/visual-batch"))
      return Response.json(
        {
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "REVISION_CONFLICT",
            retryable: false,
            requestId: "synthetic-stall",
          },
        },
        { status: 409 },
      );
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.collectingStallMs = 0;
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(
    () =>
      store.getSnapshot().entries.find((entry) => entry.localId === localId)
        ?.phase === "interrupted",
  );
  const entry = store
    .getSnapshot()
    .entries.find((value) => value.localId === localId);
  assert.equal(entry.continuationPending, true);
  store.deactivate();
});

test("virtual clock: frozen parsing is not progress and stops further GETs", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    parseReads = 0,
    clock = 1_000;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: "parsing",
        stagedThrough: 8,
        parsedPages: 256,
        totalPages: 450,
        resumable: false,
      });
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.collectingStallMs = 60_000;
  store.now = () => clock;
  store.activate();
  store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(() => parseReads >= 1);
  clock += 60_000;
  await until(
    () =>
      store.getSnapshot().entries[0].phase === "interrupted" || parseReads > 8,
  );
  const stopped = parseReads;
  assert.equal(store.getSnapshot().entries[0].phase, "interrupted");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(parseReads, stopped);
  store.deactivate();
});

test("virtual clock: advancing parsedPages is slow work, not a stall", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    parseReads = 0,
    batchPosts = 0,
    clock = 1_000;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      const collecting = parseReads > 4;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: collecting ? (batchPosts ? "ready" : "collecting") : "parsing",
        stagedThrough: 8,
        parsedPages: collecting ? 450 : parseReads,
        totalPages: collecting ? 9 : 450,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/visual-batch")) {
      batchPosts++;
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.collectingStallMs = 60_000;
  store.now = () => {
    clock += 3_600_000;
    return clock;
  };
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(
    () =>
      store.getSnapshot().entries.find((entry) => entry.localId === localId)
        ?.phase === "accepted",
  );
  assert.equal(batchPosts, 1);
  assert.ok(parseReads > 4);
  store.deactivate();
});

test("virtual clock: collecting advances by stagedThrough; frozen collecting stops", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    parseReads = 0,
    clock = 1_000,
    through = 8;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: through >= 9 ? "ready" : "collecting",
        stagedThrough: through,
        parsedPages: 9,
        totalPages: 9,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/visual-batch")) {
      through = 9;
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.collectingStallMs = 60_000;
  store.now = () => clock;
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(
    () =>
      store.getSnapshot().entries.find((entry) => entry.localId === localId)
        ?.phase === "accepted",
  );
  assert.equal(through, 9);
  store.deactivate();

  environment(t);
  globalThis.pdfContinuation = true;
  parseReads = 0;
  clock = 1_000;
  through = 8;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: "collecting",
        stagedThrough: 8,
        parsedPages: 9,
        totalPages: 9,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/visual-batch"))
      return Response.json(
        {
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "REVISION_CONFLICT",
            retryable: false,
            requestId: "synthetic-frozen-collecting",
          },
        },
        { status: 409 },
      );
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const frozen = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  frozen.continuationWaitMs = 0;
  frozen.collectingStallMs = 60_000;
  frozen.now = () => clock;
  frozen.activate();
  frozen.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(() => parseReads >= 1);
  clock += 60_000;
  await until(() => frozen.getSnapshot().entries[0].phase === "interrupted");
  const stopped = parseReads;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(parseReads, stopped);
  frozen.deactivate();
});

test("virtual clock: frozen signature inside the 120s parse window is not a stall", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    parseReads = 0,
    clock = 1_000;
  const workDeadline = new Date(clock + 120_000).toISOString();
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: "parsing",
        stagedThrough: 8,
        parsedPages: 256,
        totalPages: 450,
        resumable: false,
        workDeadline,
      });
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.now = () => clock;
  store.activate();
  store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(() => parseReads >= 1);
  assert.equal(store.collectingStallMs, 120_000);
  const readsAtStart = parseReads;
  clock += 119_000;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(store.getSnapshot().entries[0].phase, "uploading");
  assert.ok(parseReads > readsAtStart);
  store.deactivate();
});

test("virtual clock: freeze past the 120s parse window stops and stays manually continuable", async (t) => {
  const storage = environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    parseReads = 0,
    batchPosts = 0,
    clock = 1_000,
    failPosts = 0;
  const workDeadline = new Date(clock + 120_000).toISOString();
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: batchPosts ? "ready" : "parsing",
        stagedThrough: 8,
        parsedPages: 256,
        totalPages: batchPosts ? 9 : 450,
        resumable: false,
        workDeadline,
      });
    }
    if (path.endsWith("/intake/visual-batch")) {
      batchPosts++;
      return Response.json(status(intakeA));
    }
    if (path.includes("/intake/fail") || path.endsWith("/intake/cancel")) {
      failPosts++;
      throw Error("client interrupted must not write D1 failed");
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.now = () => clock;
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(() => parseReads >= 1);
  clock += 120_000;
  await until(() => store.getSnapshot().entries[0].phase === "interrupted");
  assert.equal(store.getSnapshot().entries[0].continuationPending, true);
  assert.equal(failPosts, 0);
  const persisted = JSON.parse(storage.get(`background-intake:${owner}`));
  assert.equal(persisted.entries[0].phase, "interrupted");
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) return response(intakeA);
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: batchPosts ? "ready" : "collecting",
        stagedThrough: 8,
        parsedPages: 9,
        totalPages: 9,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/visual-batch")) {
      batchPosts++;
      return Response.json(status(intakeA));
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  clock = 1_000;
  store.retry(localId, source);
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    if (store.getSnapshot().entries[0]?.phase === "accepted") break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(store.getSnapshot().entries[0].phase, "accepted");
  assert.equal(batchPosts, 1);
  assert.equal(failPosts, 0);
  store.deactivate();
});

test("network error during parse wait stops requests for this operation", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    parseReads = 0;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      parseReads++;
      if (parseReads > 1) throw new TypeError("synthetic disconnect");
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: "parsing",
        stagedThrough: 8,
        parsedPages: 1,
        totalPages: 450,
        resumable: false,
      });
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.activate();
  store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(() => store.getSnapshot().entries[0].phase === "interrupted");
  const stopped = parseReads;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(parseReads, stopped);
  store.deactivate();
});

test("reselecting the same intake does not upload again or replace the parse checkpoint", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("synthetic.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  let parent,
    uploads = 0,
    seenParsed = null;
  const revision = crypto.randomUUID();
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      uploads++;
      parent = init.body.get("operationId");
      return response(intakeA);
    }
    if (path.includes("/intake/visual-progress?")) {
      seenParsed = 256;
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: "parsing",
        stagedThrough: 8,
        parsedPages: 256,
        totalPages: 450,
        resumable: false,
      });
    }
    if (path.endsWith("/intake/visual-batch"))
      throw Error("parsing progress must not post a screenshot batch");
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.collectingStallMs = 120_000;
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(() => uploads === 1 && seenParsed === 256);
  store.deactivate();
  assert.equal(store.get(localId).continuationPending, true);
  store.activate();
  store.retry(localId, source);
  await until(() => seenParsed === 256 && uploads === 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(uploads, 1);
  assert.equal(seenParsed, 256);
  assert.equal(store.get(localId).intakeId, intakeA);
  store.deactivate();
});

test("unknown upload keeps the local operation; changed screenshots 409; queue continue binds the existing intake from page 9", async (t) => {
  environment(t);
  globalThis.pdfContinuation = true;
  const source = file("thinkpython2.pdf");
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", await source.arrayBuffer()),
    ),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
  const revision = crypto.randomUUID();
  let parent,
    uploads = 0,
    batches = 0,
    firstPages = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    if (path.endsWith("/intake/upload")) {
      uploads++;
      parent = init.body.get("operationId");
      if (uploads === 1) throw Error("SYNTHETIC_LOST_UPLOAD_RECEIPT");
      return Response.json(
        {
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            retryable: false,
            requestId: "synthetic-hash-conflict",
          },
        },
        { status: 409 },
      );
    }
    if (path.includes("/intake/visual-progress?"))
      return Response.json({
        contractVersion: "unnc-stage2-v1",
        intakeId: intakeA,
        revision,
        uploadOperationId: parent,
        originalSha256: digest,
        state: batches ? "ready" : "collecting",
        stagedThrough: batches ? 9 : 8,
        totalPages: 9,
        resumable: false,
      });
    if (path.endsWith("/intake/visual-batch")) {
      batches++;
      firstPages.push(init.body.get("firstPage"));
      assert.equal(init.body.get("intakeId"), intakeA);
      return response(intakeA);
    }
    throw Error(`Unexpected synthetic route ${path}`);
  };
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.continuationWaitMs = 0;
  store.activate();
  const localId = store.start({
    file: source,
    courseId: course,
    generateExercises: true,
  });
  await until(() => store.get(localId).phase === "unknown");
  const frozen = store.get(localId).operationId;
  assert.equal(store.get(localId).intakeId, undefined);
  store.retry(localId, source);
  await until(
    () =>
      store.get(localId).message &&
      store.get(localId).message.includes("处理队列"),
  );
  assert.equal(store.get(localId).operationId, frozen);
  assert.equal(store.get(localId).intakeId, undefined);
  assert.equal(uploads, 2);
  await store.continueQueuedVisual(
    {
      intakeId: intakeA,
      filename: source.name,
      courseId: course,
      generateExercises: true,
    },
    source,
  );
  await until(() => store.get(localId).intakeId === intakeA && batches === 1);
  assert.equal(store.get(localId).operationId, frozen);
  assert.equal(uploads, 2);
  assert.deepEqual(firstPages, ["9"]);
  store.deactivate();
});

test("queued visual filename mismatch rejects without a synchronous throw", async (t) => {
  environment(t);
  const store = new BackgroundIntakeStore(owner, "synthetic-csrf", () => {});
  store.activate();
  let syncThrow = false;
  let pending;
  try {
    pending = store.continueQueuedVisual(
      {
        intakeId: intakeA,
        filename: "thinkpython2.pdf",
        courseId: course,
        generateExercises: true,
      },
      file("other.pdf"),
    );
  } catch {
    syncThrow = true;
  }
  assert.equal(syncThrow, false);
  assert.equal(typeof pending.then, "function");
  await assert.rejects(pending, (error) => {
    assert.equal(error.code, "INVALID_INPUT");
    return true;
  });
  store.deactivate();
});

test("retain counts do not leak across accounts and nested holds stay alive until the last release", async (t) => {
  environment(t);
  globalThis.pdfGate = new Promise(() => {});
  const other = "55555555-5555-4555-8555-555555555555";
  const first = new BackgroundIntakeStore(owner, "csrf", () => {});
  const second = new BackgroundIntakeStore(other, "csrf", () => {});
  first.retain();
  first.retain();
  second.retain();
  const id = first.start({
    file: file("held.pdf"),
    courseId: course,
    generateExercises: true,
  });
  second.release();
  first.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(first.get(id).phase, "preparing");
  first.release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(first.get(id).phase, "interrupted");
  assert.equal(first.get(id).outcomeUnconfirmed, false);
  second.deactivate();
});

test("a busy PDF keeps the second PDF queued while small files proceed independently", async (t) => {
  environment(t);
  globalThis.pdfContinuation = false;
  const sent = [];
  let release;
  globalThis.pdfGate = new Promise((resolve) => {
    release = resolve;
  });
  globalThis.fetch = async (_, init) => {
    const name = init.body.get("filename");
    sent.push(name);
    return name === "bad.png" ? rejection(415) : response(crypto.randomUUID());
  };
  const store = new BackgroundIntakeStore(owner, "csrf", () => {});
  store.activate();
  const add = (name) =>
    store.start({
      file: file(name),
      courseId: course,
      generateExercises: true,
    });
  const a = add("a.pdf"),
    b = add("b.pdf"),
    c = add("bad.png"),
    d = add("d.docx");
  const removed = add("removed.png");
  store.remove(removed);
  await until(() => store.get(d).phase === "accepted");
  assert.equal(store.get(c).phase, "failed");
  assert.match(store.get(b).message, /排队/);
  assert.deepEqual(sent, ["bad.png", "d.docx"]);
  release();
  await until(() => [a, b].every((id) => store.get(id).phase === "accepted"));
  assert.deepEqual(sent, ["bad.png", "d.docx", "a.pdf", "b.pdf"]);
  store.deactivate();
});
