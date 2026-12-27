// Disposable Miniflare D1. Real session, upload, archive and exam source
// checks. Only the page renderer and archived OCR output are synthetic.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  COURSE,
  COURSE_ID as courseId,
  screenshotPng,
} from "./fixtures/stage2-dataset.mjs";
import { kindedPdf } from "./fixtures/pdf-page-kinds.mjs";
import { createTestSchema } from "./fixtures/test-schema.mjs";

const api = await stage2Api(
  { after },
  {
    additionalExports: [
      'export {examService} from "./cloud/exams/service.ts";',
      'export {collect} from "./cloud/exams/sources.ts"; export {scanExam} from "./lib/exams/contract.ts";',
      'export {CONTRACT_VERSION} from "./lib/stage2-contracts.ts";',
      'export {ArchivedOcrPreparation} from "./cloud/learning/ocr-preparation.ts";',
      'export {ArchivedOcrRunner} from "./cloud/learning/ocr-runner.ts";',
      'export {draftValidator} from "./lib/intake/validation.ts";',
    ].join("\n"),
  },
);
const contractVersion = api.CONTRACT_VERSION;
const classification = {
  courseId,
  academicYear: COURSE.academicYear,
  term: COURSE.term,
  officialWeek: null,
  materialType: "lecture",
  title: "Synthetic scan",
  confidence: "medium",
  evidence: [],
};

async function fixture(t, kinds) {
  let identity;
  const f = await runtimeFixture(t, {
    runtime: "D1",
    api,
    async beforeRuntime({ run }) {
      for (const step of createTestSchema({ profile: "native" }).steps) {
        if (/^(0009-|0010-|drizzle\/migrations\/002[67]-)/u.test(step.name))
          for (const statement of step.statements) await run(statement);
      }
    },
    extendModules(ports, options, { DB }) {
      identity = ports.identity;
      return api.createStage2Modules(DB, ports, {
        ...options,
        materialLifecycle: true,
      });
    },
  });
  const status = await f.upload(ALICE, kindedPdf(kinds), "synthetic-scan.pdf");
  const response = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: {
      contractVersion,
      operationId: randomUUID(),
      intakeId: status.intakeId,
      expectedRevision: status.revision,
      draftRevision: status.draft?.revision ?? status.revision,
      classification: status.draft?.value.classification ?? classification,
      tasks: [],
    },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const { materialVersionId: versionId } = await response.json();
  const actor = await identity.resolve(
    await f.request(ALICE, "/learning/history"),
  );
  const other = await identity.resolve(
    await f.request(BOB, "/learning/history"),
  );
  const calls = [];
  const verified = [];
  const storage = {
    async verifyOriginal(original, signal) {
      signal.throwIfAborted();
      verified.push(original);
      const bytes = await f.storage.get(
        "original/" + original.ownerId + "/" + original.originalId,
      );
      return bytes &&
        bytes.length === original.byteLength &&
        (await api.bytesHash(bytes)) === original.serverSha256
        ? {}
        : null;
    },
  };
  const renderer = {
    async readText(source, pages, signal, save) {
      signal.throwIfAborted();
      assert.equal(source.serverSha256, verified.at(-1).serverSha256);
      calls.push([...pages]);
      for (const page of pages)
        await save({
          page,
          pageCount: kinds.length,
          text: "Recognized page " + page,
        });
    },
  };
  const service = api.examService(f.env, identity, { storage, renderer });
  const own = service(actor);
  const input = (from, to) => ({
    courseId,
    mode: "notes",
    sources: [
      {
        role: "course",
        versionId,
        ...(from === undefined && to === undefined
          ? {}
          : { from, to: to ?? kinds.length }),
      },
    ],
  });
  const preview = async (page, session = own, course = courseId) =>
    (await session.read({ courseId: course, preview: versionId, page }))
      .preview;
  const collect = (from, to, pinned) =>
    api.collect(f.DB, ALICE, input(from, to), pinned);
  const scan = (
    from = 1,
    to = kinds.length,
    session = own,
    course = courseId,
    signal = new AbortController().signal,
  ) =>
    session.scan(
      api.scanExam.parse({
        action: "scan",
        contractVersion,
        courseId: course,
        versionId,
        from,
        to,
      }),
      signal,
    );
  const create = () =>
    own.write({
      action: "create",
      contractVersion,
      id: randomUUID(),
      input: input(),
    });
  const original = () =>
    f.DB.prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
      .bind(status.intakeId)
      .first("payload");
  return {
    ...f,
    actor,
    identity,
    create,
    original,
    versionId,
    own,
    other: service(other),
    renderer,
    storagePort: storage,
    calls,
    verified,
    preview,
    collect,
    scan,
    input,
  };
}

async function archiveOcr(f) {
  const options = {
    db: f.DB,
    storage: f.storage,
    identityChecks: (principal) => f.identity.transactionChecks(principal),
    materialLifecycle: true,
  };
  const preparation = new api.ArchivedOcrPreparation(options);
  const { revisionId } = await preparation.start(
    f.actor,
    f.versionId,
    randomUUID(),
  );
  await preparation.stagePage(f.actor, revisionId, 1, screenshotPng());
  const capture = {
    visualPages: [{ page: 1, unit: "page", text: "Archived recognition." }],
    draft: {
      schemaVersion: contractVersion,
      classification,
      tasks: [],
      warnings: [],
    },
  };
  const runner = new api.ArchivedOcrRunner({
    ...options,
    provider: {
      provider: "openai",
      mode: "synthetic",
      classify: async () => capture,
    },
    recoverCapture: async () => capture,
    validator: api.draftValidator,
  });
  assert.equal((await runner.step(f.actor, revisionId)).state, "queued");
  assert.equal((await runner.step(f.actor, revisionId)).state, "complete");
}

const progress = (
  checked,
  readable = checked,
  total = checked,
  busy = false,
) => ({ checked, readable, total, busy });
const denied = { code: "SOURCE_UNAVAILABLE", status: 403 };

test("D1: PDF text, later page scans and the original batch each keep their own page selection", async (t) => {
  const f = await fixture(t, ["text", "stroke", "vacuum", "stroke"]);
  const original = await f.original();
  const first = await f.preview(1);
  assert.match(first.text, /SYNTHETIC_SOURCE_ONLY/u);
  assert.equal(first.unit, "page");
  assert.equal(first.total, 4);
  assert.deepEqual(await f.scan(1, 1), progress(1));
  assert.deepEqual(f.verified, []);
  const before = await f.collect();
  assert.deepEqual(
    before.pages.map((p) => p.text),
    [first.text],
  );
  assert.equal(before.sources[0].missing, 3);
  const batch = await f.create();
  assert.deepEqual(await f.scan(1, 2), progress(2));
  const second = await f.preview(2);
  assert.equal(second.text, "Recognized page 2");
  assert.deepEqual((await f.collect(2, 2)).pages, [
    { source: 1, role: "course", page: 2, unit: "page", text: second.text },
  ]);
  const partial = await f.collect();
  const pinned = await f.create();
  assert.notEqual(before.sources[0].digest, partial.sources[0].digest);
  assert.deepEqual(await f.scan(4, 4), progress(1));
  assert.deepEqual(f.calls, [[2], [4]]);
  assert.deepEqual(
    (await f.collect()).pages.map((p) => p.page),
    [1, 2, 4],
  );
  assert.equal((await f.preview(3)).text, "");
  for (const [old, selection] of [
    [batch, before],
    [pinned, partial],
  ]) {
    assert.deepEqual(await f.collect(1, 4, old.sources), selection);
    assert.deepEqual((await f.own.read({ id: old.id })).batch, old);
  }
  assert.equal(await f.original(), original);
  // New scans may extend the current selection, never replace an old quote.
  await f.run(
    "UPDATE exam_ocr_pages SET content=? WHERE version_id=? AND page=2",
    "Changed cache",
    f.versionId,
  );
  await assert.rejects(f.own.read({ id: pinned.id }), denied);
  assert.deepEqual((await f.own.read({ id: batch.id })).batch, batch);
});

test("D1: completed archived OCR is used for new selections without changing an earlier scan", async (t) => {
  const f = await fixture(t, ["stroke"]);
  assert.equal((await f.preview(1)).text, "");
  await assert.rejects(f.collect(), {
    code: "SOURCE_UNAVAILABLE",
    status: 409,
  });
  await f.scan();
  const before = await f.collect();
  const batch = await f.create();
  await archiveOcr(f);
  assert.equal((await f.preview(1)).text, "Archived recognition.");
  assert.equal((await f.collect()).pages[0].text, "Archived recognition.");
  assert.deepEqual(await f.scan(), progress(1));
  assert.deepEqual(f.calls, [[1]]);
  assert.deepEqual(await f.collect(1, 1, batch.sources), before);
  assert.deepEqual((await f.own.read({ id: batch.id })).batch, batch);
});

async function withdraw(f) {
  const status = await f.call(
    ALICE,
    "/materials/lifecycle?materialVersionId=" + f.versionId,
  );
  assert.equal(status.status, 200);
  const { lifecycle } = await status.json();
  const withdrawn = await f.call(ALICE, "/materials/withdraw", {
    method: "POST",
    input: {
      contractVersion,
      operationId: randomUUID(),
      materialVersionId: f.versionId,
      expectedRevision: lifecycle.revision,
    },
  });
  assert.equal(withdrawn.status, 200, await withdrawn.clone().text());
}

test("D1: withdrawing the original during byte verification prevents page rendering", async (t) => {
  const f = await fixture(t, ["stroke"]);
  const verify = f.storagePort.verifyOriginal;
  f.storagePort.verifyOriginal = async (...args) => {
    const proof = await verify(...args);
    assert.ok(proof);
    await withdraw(f);
    return proof;
  };
  await assert.rejects(f.scan(), { code: "SOURCE_UNAVAILABLE" });
  assert.equal(f.verified.length, 1);
  assert.deepEqual(f.calls, []);
  assert.equal(
    await f.DB.prepare("SELECT count(*) AS n FROM exam_ocr_pages").first("n"),
    0,
  );
});

test("D1: another account, another course and a withdrawn upload cannot access cached or pending pages", async (t) => {
  const f = await fixture(t, ["stroke", "stroke"]);
  const another = randomUUID();
  await f.run(
    "INSERT INTO course_catalog VALUES(?,?)",
    another,
    JSON.stringify({
      ...COURSE,
      courseId: another,
      name: "Synthetic second course",
      code: "OTHER",
    }),
  );
  await f.scan(1, 1);
  const batch = await f.create();
  for (const [session, owner, course] of [
    [f.other, BOB, courseId],
    [f.own, ALICE, another],
  ]) {
    await assert.rejects(f.preview(1, session, course), denied);
    await assert.rejects(
      api.collect(f.DB, owner, { ...f.input(), courseId: course }),
      denied,
    );
    await assert.rejects(f.scan(1, 2, session, course), denied);
  }
  await assert.rejects(f.other.read({ id: batch.id }), { code: "NOT_FOUND" });
  await assert.rejects(f.scan(1, 3), { code: "INVALID_INPUT" });
  assert.equal(f.verified.length, 1);
  assert.deepEqual(f.calls, [[1]]);
  // Withdrawal races the renderer, after claiming a page but before the save.
  f.renderer.readText = async (_source, _pages, _signal, save) => {
    await withdraw(f);
    await save({ page: 2, pageCount: 2, text: "Must not be saved" });
  };
  await assert.rejects(f.scan(2, 2), { code: "SOURCE_UNAVAILABLE" });
  await assert.rejects(f.preview(1), denied);
  await assert.rejects(f.collect(), denied);
  await assert.rejects(f.own.read({ id: batch.id }), denied);
  assert.equal(
    await f.DB.prepare(
      "SELECT count(*) AS n FROM exam_ocr_pages WHERE page=2",
    ).first("n"),
    0,
  );
});

test("D1: the four-page window, blank page, duplicate request and interrupted response are resumable", async (t) => {
  const f = await fixture(t, Array(7).fill("stroke"));
  const calls = [];
  f.renderer.readText = async (_source, pages, _signal, save) => {
    calls.push([...pages]);
    if (calls.length === 1)
      assert.deepEqual(await f.scan(2, 7), progress(0, 0, 6, true));
    for (const page of pages) {
      if (page === 7 && calls.length === 2)
        throw Error("Synthetic renderer interruption");
      await save({
        page,
        pageCount: 7,
        text: page === 3 ? "  \n " : "  合 成 第 " + page + " 页 ",
      });
    }
  };
  assert.deepEqual(await f.scan(2, 7), progress(4, 3, 6));
  assert.deepEqual(await f.scan(3, 3), progress(1, 0));
  assert.equal((await f.preview(3)).text, "");
  await assert.rejects(f.collect(3, 3), {
    code: "SOURCE_UNAVAILABLE",
    status: 409,
  });
  await assert.rejects(f.scan(2, 7), /Synthetic renderer interruption/u);
  assert.equal((await f.preview(6)).text, "合成第 6 页");
  assert.deepEqual(await f.scan(2, 7), progress(6, 5));
  assert.deepEqual(await f.scan(2, 7), progress(6, 5));
  assert.deepEqual(calls, [[2, 3, 4, 5], [6, 7], [7]]);
  assert.deepEqual(
    (await f.collect()).pages.map((p) => p.page),
    [2, 4, 5, 6, 7],
  );
  assert.equal((await f.preview(1)).text, "");
});
test("scan accepts only server-resolved sources and bounded ascending page numbers", () => {
  const cmd = {
    action: "scan",
    contractVersion,
    courseId,
    versionId: randomUUID(),
    from: 1,
    to: 2000,
  };
  assert.deepEqual(api.scanExam.parse(cmd), cmd);
  for (const override of [
    { from: 0 },
    { to: 2001 },
    { from: 3, to: 2 },
    { from: 2.5 },
    { ownerId: BOB },
    { content: "fabricated" },
    { privateStorageKey: "not a client field" },
  ]) {
    assert.equal(
      api.scanExam.safeParse({ ...cmd, ...override }).success,
      false,
    );
  }
});

test("D1: unverifiable originals, malformed pages and cancellation release only unfinished work", async (t) => {
  const f = await fixture(t, ["stroke"]);
  const verify = f.storagePort.verifyOriginal;
  f.storagePort.verifyOriginal = async () => null;
  await assert.rejects(f.scan(), denied);
  assert.deepEqual(f.calls, []);
  f.storagePort.verifyOriginal = verify;
  const page = { page: 1, pageCount: 1, text: "Uncommitted text" };
  for (const [item, code] of [
    [null, "UNAVAILABLE"],
    [{ ...page, page: 2 }, "SOURCE_UNAVAILABLE"],
    [{ ...page, pageCount: 2 }, "SOURCE_UNAVAILABLE"],
    [{ ...page, text: "<script>blocked</script>" }, "UNSAFE_OUTPUT"],
    [{ ...page, text: "x".repeat(32001) }, "INVALID_INPUT"],
  ]) {
    f.renderer.readText = async (_src, _pages, _signal, save) => {
      if (item) await save(item);
    };
    await assert.rejects(f.scan(), { code });
    assert.equal((await f.preview(1)).text, "");
  }
  const stop = new AbortController();
  f.renderer.readText = async (_src, _pages, signal, save) => {
    stop.abort();
    assert.ok(signal.aborted);
    await save(page);
  };
  await assert.rejects(f.scan(1, 1, f.own, courseId, stop.signal), {
    code: "SOURCE_UNAVAILABLE",
  });
  // Simulate an expired writer resuming after another tab has recovered it.
  f.renderer.readText = async (_src, _pages, _signal, save) => {
    await f.run(
      "UPDATE exam_ocr_pages SET expires=0 WHERE owner_id=? AND version_id=? AND page=1",
      ALICE,
      f.versionId,
    );
    f.renderer.readText = async (_source, _pages, _signal, write) =>
      write({ ...page, text: "Recovery succeeded" });
    assert.deepEqual(await f.scan(), progress(1));
    await save(page);
  };
  await assert.rejects(f.scan(), { code: "SOURCE_UNAVAILABLE" });
  assert.equal((await f.preview(1)).text, "Recovery succeeded");
});

function createAllPages(f, to) {
  const input = f.input(1, to);
  input.sources[0].allPages = true;
  return f.own.write({
    action: "create",
    contractVersion,
    id: randomUUID(),
    input,
  });
}

test("D1: whole-file selection requires coverage of every page, not text on every page", async (t) => {
  const f = await fixture(t, ["text", "stroke", "vacuum"]);
  const request = { courseId, coverage: f.versionId };
  const coverage = async (checked, readable) =>
    assert.deepEqual(await f.own.read(request), {
      coverage: { total: 3, checked, readable },
    });
  await coverage(1, 1);
  await assert.rejects(f.other.read(request), denied);
  await assert.rejects(
    f.own.read({ ...request, courseId: randomUUID() }),
    denied,
  );
  const custom = await f.create();
  assert.equal(custom.sources[0].missing, 2);
  for (const to of [2, 4])
    await assert.rejects(createAllPages(f, to), {
      code: "SOURCE_UNAVAILABLE",
      reason: "file-range-0",
    });
  const pending = () =>
    assert.rejects(createAllPages(f), {
      code: "SOURCE_UNAVAILABLE",
      reason: "file-scan-0",
    });
  await pending();
  assert.deepEqual(f.verified, []);
  await f.scan(2, 2);
  await coverage(2, 2);
  await pending();
  f.renderer.readText = async (_source, pages, _signal, save) => {
    assert.deepEqual(pages, [3]);
    await save({ page: 3, pageCount: 3, text: " " });
  };
  await f.scan();
  await coverage(3, 2);
  const complete = await createAllPages(f);
  assert.equal(complete.sources[0].used, 2);
  assert.deepEqual((await f.own.read({ id: custom.id })).batch, custom);
  assert.deepEqual((await f.own.read({ id: complete.id })).batch, complete);
});

test("D1: typing a full or partial mixed PDF range requires explicit consent before skipping unread pages", async (t) => {
  const f = await fixture(t, ["text", "image", "text", "image"]);
  const write = (source) =>
    f.own.write({
      action: "create",
      contractVersion,
      id: randomUUID(),
      input: { ...f.input(), sources: [source] },
    });
  const base = { role: "course", versionId: f.versionId };
  for (const range of [
    { from: 1, to: 4 },
    { from: 2, to: 3 },
    { from: 3 },
    { to: 2 },
  ]) {
    await assert.rejects(write({ ...base, ...range }), {
      code: "SOURCE_UNAVAILABLE",
      reason: "file-scan-0",
    });
  }
  const coverage = () =>
    f.own.read({ courseId, coverage: f.versionId, from: 2, to: 3 });
  assert.deepEqual((await coverage()).coverage, {
    total: 2,
    checked: 1,
    readable: 1,
  });
  await assert.rejects(
    f.own.read({ courseId, coverage: f.versionId, from: 3, to: 5 }),
    { code: "INVALID_INPUT" },
  );
  const selected = { ...base, from: 2, to: 3 };
  const partial = await write({ ...selected, readableOnly: true });
  assert.equal(partial.sources[0].used, 1);
  assert.deepEqual(f.calls, []);
  await f.scan(2, 3);
  assert.deepEqual((await coverage()).coverage, {
    total: 2,
    checked: 2,
    readable: 2,
  });
  assert.equal((await write(selected)).sources[0].used, 2);
  assert.deepEqual((await f.own.read({ id: partial.id })).batch, partial);
  await assert.rejects(write({ ...base, from: 1, to: 4 }), {
    reason: "file-scan-0",
  });
  assert.deepEqual(f.calls, [[2]]);
});

test("D1: a completely empty file stays unavailable after a blank scan", async (t) => {
  const f = await fixture(t, ["vacuum"]);
  const empty = () =>
    assert.rejects(createAllPages(f), {
      code: "SOURCE_UNAVAILABLE",
      reason: "file-empty-0",
    });
  await empty();
  f.renderer.readText = async (_source, _pages, _signal, save) =>
    save({ page: 1, pageCount: 1, text: "" });
  await f.scan();
  assert.deepEqual(await f.own.read({ courseId, coverage: f.versionId }), {
    coverage: { total: 1, checked: 1, readable: 0 },
  });
  await empty();
});
