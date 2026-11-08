import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { passwordPdf } from "./fixtures/pdf-passive-samples.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";
import {
  fixtureSchema,
  sqliteD1,
  principal,
  course,
  source,
  draft,
  pdfBytes,
  memoryStorage,
  taskAdapter,
  aliceId,
  bobId,
} from "./stage2-intake-storage-helper.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-intake-lifecycle-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
for (const [entry, name] of [
  ["cloud/intake/service.ts", "service"],
  ["cloud/intake/repository.ts", "repo"],
  ["lib/intake/validation.ts", "validation"],
])
  await build({
    ...(name === "service"
      ? {
          stdin: {
            contents:
              'export * from "./cloud/intake/service.ts"; export {createPdfDocumentParser,createIntakeDocumentParser} from "./lib/intake/parsing.ts"; export {readPrivateOriginalSnapshot} from "./cloud/learning/private-source.ts"; export {ModelNotSentError} from "./lib/intake/errors.ts"; export {validateDraftInput} from "./lib/intake/validation.ts";',
            resolveDir: app,
            loader: "ts",
          },
        }
      : { entryPoints: [path.join(app, entry)] }),
    outfile: path.join(temp, name + ".mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["pdfjs-dist/legacy/build/pdf.mjs"],
  });
const {
  IntakeService,
  createPdfDocumentParser,
  createIntakeDocumentParser,
  readPrivateOriginalSnapshot,
  ModelNotSentError,
  validateDraftInput,
} = await import(pathToFileURL(path.join(temp, "service.mjs")));
const { IntakeRepository } = await import(
  pathToFileURL(path.join(temp, "repo.mjs"))
);
const { draftValidator } = await import(
  pathToFileURL(path.join(temp, "validation.mjs"))
);
let d1, repo, storage, service, calls, clock, provider, parser, tasks;
function create(overrides = {}) {
  return new IntakeService({
    repository: repo,
    storage,
    parser,
    provider,
    validator: draftValidator,
    tasks,
    taskChecks: (plan) => tasks.checks(plan),
    now: () => clock,
    ...overrides,
  });
}
beforeEach(() => {
  d1 = sqliteD1();
  d1.db.exec(fixtureSchema);
  d1.db
    .prepare("INSERT INTO course_catalog VALUES(?,?)")
    .run(course.courseId, JSON.stringify(course));
  repo = new IntakeRepository(d1);
  storage = memoryStorage();
  clock = new Date("2026-10-12T12:00:00Z");
  calls = 0;
  provider = {
    provider: "deepseek",
    mode: "synthetic",
    async classify() {
      calls++;
      return draft();
    },
  };
  parser = {
    async parse() {
      return {
        mediaType: "application/pdf",
        pages: [{ page: 1, text: source }],
      };
    },
  };
  tasks = taskAdapter(d1.db);
  service = create();
});
afterEach(() => d1.db.close());
const operation = (status) => ({
  contractVersion: "unnc-stage2-v1",
  operationId: crypto.randomUUID(),
  expectedRevision: status.revision,
  intakeId: status.intakeId,
});
async function ready(who = principal(), bytes = pdfBytes) {
  const s = await service.upload(who, {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes,
  });
  await service.process({
    intakeId: s.intakeId,
    revision: s.revision,
    attempt: s.attempt,
  });
  return service.status(who, s.intakeId);
}
async function drafted(who = principal(), bytes) {
  return service.draft(who, operation(await ready(who, bytes)));
}
const confirmation = (s) => ({
  ...operation(s),
  draftRevision: s.draft?.revision || s.revision,
  classification: s.draft?.value.classification || draft(false).classification,
  tasks: s.draft?.value.tasks || [],
});

test("long DOCX remains one document unit through upload, manual archive and private source read", async () => {
  const { zipSync, strToU8 } = require("fflate");
  const content = "Synthetic course content. ".repeat(3500);
  const parts = {
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="root" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${content}</w:t></w:r></w:p></w:body></w:document>`,
  };
  const bytes = zipSync(
    Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)])),
    { level: 0 },
  );
  parser = createIntakeDocumentParser();
  service = create();
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "课程 workbook.docx",
    bytes,
  });
  await service.process({
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: uploaded.attempt,
  });
  const ready = await service.status(principal(), uploaded.intakeId);
  assert.equal(ready.state, "awaiting_confirmation");
  assert.equal(ready.document.sourceUnit, "document");
  const result = await service.confirm(principal(), {
    ...operation(ready),
    draftRevision: ready.revision,
    classification: { ...draft(false).classification, evidence: [] },
    tasks: [],
  });
  assert.equal(result.saved, true);
  d1.db.exec(
    "CREATE TABLE material_display_names(owner_id TEXT, version_id TEXT, display_name TEXT)",
  );
  const snapshot = await readPrivateOriginalSnapshot(
    d1,
    aliceId,
    result.materialVersionId,
  );
  assert.equal(snapshot.pages[0].text, content.trim());
  assert.equal(snapshot.pages[0].unit, "document");
  assert.equal(
    await readPrivateOriginalSnapshot(d1, bobId, result.materialVersionId),
    null,
  );

  provider.classify = async () => ({
    ...draft(false),
    classification: { ...draft(false).classification, evidence: [] },
  });
  const next = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "课程 workbook.docx",
    bytes,
  });
  await service.process({
    intakeId: next.intakeId,
    revision: next.revision,
    attempt: next.attempt,
  });
  const prepared = await service.status(principal(), next.intakeId);
  const recognized = await service.draft(principal(), operation(prepared));
  assert.equal(recognized.modelJob.state, "complete");
  const archived = await service.confirm(principal(), confirmation(recognized));
  const recognizedSource = await readPrivateOriginalSnapshot(
    d1,
    aliceId,
    archived.materialVersionId,
  );
  assert.equal(recognizedSource.pages[0].text, content.trim());
});

test("parsed source total remains bounded and rejected original is retained", async () => {
  let length = 1_000_000;
  parser = {
    async parse() {
      return {
        mediaType: "application/pdf",
        pages: [{ page: 1, text: "x".repeat(length) }],
      };
    },
  };
  service = create();
  const atLimit = await ready();
  assert.equal(atLimit.state, "awaiting_confirmation");
  length++;
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "large.pdf",
    bytes: pdfBytes,
  });
  await service.process({
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: uploaded.attempt,
  });
  const status = await service.status(principal(), uploaded.intakeId);
  assert.equal(status.state, "failed");
  assert.equal(status.failure.code, "INVALID_INPUT");
  const record = await repo.load(uploaded.intakeId);
  assert.deepEqual(record.failureDiagnostic, {
    revision: status.revision,
    reason: "parsed_characters",
  });
  assert.deepEqual(
    await storage.get(record.original.privateStorageKey),
    pdfBytes,
  );
});

test("ordinary scan with no prepared images retains its original for manual confirmation without calling a model", async () => {
  let option;
  service = create({
    autoDraft: true,
    parser: {
      async parse(_bytes, _filename, options) {
        option = options.allowEmptyPdf;
        return { mediaType: "application/pdf", pages: [{ page: 1, text: "" }] };
      },
    },
  });
  const status = await ready();
  assert.equal(option, true);
  assert.equal(status.state, "awaiting_confirmation");
  assert.equal(status.modelJob, undefined);
  const record = await repo.load(status.intakeId);
  assert.ok(
    record.sourceWarnings.includes("PDF 没有可用文字，可归档后补做识别。"),
  );
  assert.equal(calls, 0);
  const selection = confirmation(status);
  selection.classification.evidence = [];
  selection.tasks = [];
  const saved = await service.confirm(principal(), selection);
  assert.equal(saved.saved, true);
  assert.deepEqual(
    await storage.get(record.original.privateStorageKey),
    pdfBytes,
  );
  assert.equal(calls, 0);
});

test("confirmation remains available when unrelated catalog courses exceed the model candidate limit", async () => {
  const recognized = await drafted();
  const insert = d1.db.prepare("INSERT INTO course_catalog VALUES(?,?)");
  for (let i = 0; i < 201; i++) {
    const courseId = crypto.randomUUID();
    insert.run(courseId, JSON.stringify({ ...course, courseId }));
  }
  const receipt = await service.confirm(principal(), confirmation(recognized));
  assert.equal(receipt.saved, true);
});

test("server parses a text PDF when the client supplies no screenshots", async () => {
  parser = createIntakeDocumentParser({
    loadPdfJs: () =>
      import(
        pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href
      ),
  });
  service = create();
  const status = await ready(principal(), textPdf());
  assert.equal(status.state, "awaiting_confirmation");
  const record = await repo.load(status.intakeId);
  assert.match(record.pages[0].text, /SYNTHETIC_SOURCE_ONLY/);
  assert.equal(calls, 0);
});

test("staging is private, receipt follows validation, confirmation atomically writes material and own tasks", async () => {
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  });
  assert.equal(uploaded.state, "staged");
  assert.equal(uploaded.receipt, null);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    0,
  );
  await service.process({
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: 0,
  });
  const parsed = await service.status(principal(), uploaded.intakeId);
  assert.equal(parsed.state, "awaiting_confirmation");
  assert.equal(parsed.receipt.materialVersionId, null);
  const s = await service.draft(principal(), operation(parsed));
  const result = await service.confirm(principal(), confirmation(s));
  assert.equal(result.saved, true);
  assert.equal("contributor" in result, false);
  assert.equal(result.taskIds.length, 1);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_task_links").get().n,
    1,
  );
  assert.equal((await repo.load(s.intakeId)).status.state, "committed");
  assert.equal(
    (await repo.version(result.materialVersionId)).manifest.pages[0].state,
    "blocked",
  );
});

test("visual draft recognition text and evidence persist together; original image stays private and unchanged", async () => {
  const bytes = Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1,
    0, 0, 63, 0, 1, 255, 217,
  ]);
  const pages = [{ page: 1, unit: "image", text: source }],
    visual = draft();
  visual.classification.evidence.forEach((e) => (e.unit = "image"));
  visual.tasks.forEach((task) =>
    task.evidence.forEach((e) => (e.unit = "image")),
  );
  service = create({
    parser: {
      async parse() {
        return {
          mediaType: "image/jpeg",
          sourceUnit: "image",
          pages: [{ page: 1, unit: "image", text: "" }],
        };
      },
    },
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        calls++;
        return { visualPages: pages, draft: visual };
      },
    },
  });
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.jpeg",
    bytes,
  });
  await service.process({
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: 0,
  });
  const parsed = await service.status(principal(), uploaded.intakeId);
  assert.equal((await repo.load(uploaded.intakeId)).pages[0].text, "");
  const result = await service.draft(principal(), operation(parsed));
  const record = await repo.load(uploaded.intakeId);
  assert.deepEqual(record.pages, pages);
  assert.deepEqual(record.draft.value, visual);
  assert.deepEqual(result.draft.value, visual);
  assert.deepEqual(await storage.get(record.original.privateStorageKey), bytes);
  assert.equal(calls, 1);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    0,
  );
  assert.equal(
    (await service.confirm(principal(), confirmation(result))).saved,
    true,
  );
});
test("pre-identity denial performs no storage, parsing, model or database mutation", async () => {
  const preview = {
    kind: "preview",
    accountId: null,
    dataOwner: null,
    username: "preview",
    role: "preview",
    capabilities: [],
    grantRevision: null,
  };
  await assert.rejects(
    service.upload(preview, {
      operationId: crypto.randomUUID(),
      filename: "synthetic.pdf",
      bytes: pdfBytes,
    }),
    { code: "FORBIDDEN" },
  );
  assert.equal(storage.objects.size, 0);
  assert.equal(calls, 0);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_intakes").get().n,
    0,
  );
});
test("cross-owner status, draft, cancel and confirm remain denied even for a new administrator", async () => {
  const s = await ready();
  const other = {
    ...principal(bobId),
    role: "administrator",
    capabilities: [...principal(bobId).capabilities, "business:body:read"],
  };
  for (const work of [
    () => service.status(other, s.intakeId),
    () => service.draft(other, operation(s)),
    () => service.cancel(other, operation(s)),
    () => service.confirm(other, confirmation(s)),
  ])
    await assert.rejects(work(), { code: "NOT_FOUND" });
  assert.equal(calls, 0);
});
test("upload stream enforces real bytes and caps, spoofed extension/type and client hash are rejected", async () => {
  const s = await service.uploadStream(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    stream: new ReadableStream({
      start(c) {
        c.enqueue(pdfBytes.slice(0, 9));
        c.enqueue(pdfBytes.slice(9));
        c.close();
      },
    }),
  });
  assert.equal(s.receipt, null);
  for (const input of [
    { filename: "image.png", bytes: pdfBytes },
    { filename: "../sample.pdf", bytes: pdfBytes },
    { filename: "sample.pdf", bytes: pdfBytes, serverSha256: "0".repeat(64) },
    { filename: "sample.pdf", bytes: new Uint8Array(20 * 1024 * 1024 + 1) },
  ])
    await assert.rejects(
      service.upload(principal(), {
        operationId: crypto.randomUUID(),
        ...input,
      }),
      { code: "INVALID_INPUT" },
    );
});
test("unreadable and password-locked PDF bytes never acquire a source receipt or invoke a model", async () => {
  const pdfjs = await import(
    pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs"))
  );
  service = create({
    parser: createPdfDocumentParser({ loadPdfJs: async () => pdfjs }),
  });
  for (const [bytes, expected] of [
    [new TextEncoder().encode("PNG"), "INVALID_INPUT"],
    [passwordPdf, "PDF_PASSWORD_REQUIRED"],
  ]) {
    const uploaded = await service.upload(principal(), {
      operationId: crypto.randomUUID(),
      filename: "untrusted.pdf",
      bytes,
    });
    assert.equal(uploaded.receipt, null);
    await service.process({
      intakeId: uploaded.intakeId,
      revision: uploaded.revision,
      attempt: uploaded.attempt,
    });
    const failed = await service.status(principal(), uploaded.intakeId);
    assert.equal(failed.failure.code, expected);
    assert.equal(failed.receipt, null);
    assert.equal(failed.draft, null);
    await assert.rejects(service.draft(principal(), operation(failed)));
  }
  assert.equal(calls, 0);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    0,
  );
});
test("same upload operation replays stable status and changed bytes conflict, with no duplicate original", async () => {
  const input = {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  };
  const [a, b] = await Promise.all([
    service.upload(principal(), input),
    service.upload(principal(), input),
  ]);
  assert.deepEqual(a, b);
  assert.equal(storage.objects.size, 1);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_originals").get().n,
    1,
  );
  await assert.rejects(
    service.upload(principal(), {
      ...input,
      bytes: new TextEncoder().encode("%PDF-1.7\nDIFFERENT"),
    }),
    { code: "IDEMPOTENCY_CONFLICT" },
  );
});
test("capacity-blocking legacy uploads are all discoverable by the same pending projection without writes", async () => {
  const uploaded = [];
  for (let index = 0; index < 20; index++)
    uploaded.push(
      await service.upload(principal(), {
        operationId: crypto.randomUUID(),
        filename: `old-pending-${index}.pdf`,
        bytes: pdfBytes,
      }),
    );
  await service.upload(principal(bobId), {
    operationId: crypto.randomUUID(),
    filename: "FOREIGN.pdf",
    bytes: pdfBytes,
  });
  assert.equal(
    (await repo.usage(aliceId, "2026-10-12", clock.toISOString())).active,
    20,
  );
  assert.equal((await service.queue(principal())).items.length, 0);
  await assert.rejects(
    service.upload(principal(), {
      operationId: crypto.randomUUID(),
      filename: "new.pdf",
      bytes: pdfBytes,
    }),
    {
      code: "USAGE_LIMIT",
      diagnostic: { reason: "ACTIVE_INTAKES", stage: "preflight" },
    },
  );
  const before = d1.db.prepare("SELECT total_changes() n").get().n;
  const seen = [];
  let cursor;
  do {
    const page = await service.pending(principal(), {
      limit: 7,
      ...(cursor ? { cursor } : {}),
    });
    seen.push(...page.items.map((item) => item.intakeId));
    assert.ok(
      page.items.every(
        (item) => item.state === "staged" && item.course === null,
      ),
    );
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(seen.sort(), uploaded.map((item) => item.intakeId).sort());
  assert.equal(new Set(seen).size, 20);
  assert.equal((await service.pending(principal(bobId))).items.length, 1);
  assert.equal(d1.db.prepare("SELECT total_changes() n").get().n, before);
  assert.equal(calls, 0);
});

test("twenty pending uploads are race-safe, overflow leaves no original, and full-queue replay stays idempotent", async () => {
  const inputs = Array.from({ length: 21 }, () => ({
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  }));
  const results = await Promise.allSettled(
    inputs.map((input) => service.upload(principal(), input)),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    20,
  );
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.diagnostic?.reason, "ACTIVE_INTAKES");
  assert.ok(
    (rejected[0].reason.code === "USAGE_LIMIT" &&
      rejected[0].reason.status === 429 &&
      rejected[0].reason.diagnostic.stage === "preflight") ||
      (rejected[0].reason.code === "UNAVAILABLE" &&
        rejected[0].reason.status === 503 &&
        rejected[0].reason.diagnostic.stage === "after_write_failure"),
  );
  assert.equal(storage.objects.size, 20);
  for (const table of [
    "material_intakes",
    "material_originals",
    "material_intake_operations",
  ])
    assert.equal(
      d1.db.prepare(`SELECT count(*) n FROM ${table}`).get().n,
      20,
      table,
    );
  assert.deepEqual(
    { ...(await repo.usage(aliceId, "2026-10-12", clock.toISOString())) },
    {
      active: 20,
      executing: 0,
      bytes: pdfBytes.length * 20,
    },
  );
  // A definite full-queue refusal writes nothing; an accepted operation still
  // replays its original receipt before the admission check, even at capacity.
  await assert.rejects(
    service.upload(principal(), {
      ...inputs[0],
      operationId: crypto.randomUUID(),
    }),
    {
      code: "USAGE_LIMIT",
      status: 429,
      diagnostic: { reason: "ACTIVE_INTAKES", stage: "preflight" },
    },
  );
  const acceptedIndex = results.findIndex(
    (result) => result.status === "fulfilled",
  );
  assert.deepEqual(
    await service.upload(principal(), inputs[acceptedIndex]),
    results[acceptedIndex].value,
  );
  assert.equal(storage.objects.size, 20);
  assert.equal(calls, 0);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_intake_operations").get().n,
    20,
  );
});
test("large-upload reservations remain accounted for while daily upload bytes are uncapped", async () => {
  d1.db.exec("CREATE TABLE auth_users(id TEXT PRIMARY KEY)");
  d1.db.prepare("INSERT INTO auth_users(id) VALUES(?)").run(aliceId);
  d1.db.exec(
    fs.readFileSync(
      path.join(app, "cloud/migrations/stage2-drafts/0024-large-upload.sql"),
      "utf8",
    ),
  );
  const operationId = crypto.randomUUID(),
    revision = crypto.randomUUID(),
    hash = "a".repeat(64);
  const payload = {
    ownerId: aliceId,
    operationId,
    requestHash: hash,
    revision,
    state: "uploading",
    createdAt: clock.toISOString(),
    byteLength: 104_857_600,
  };
  d1.db
    .prepare(
      "INSERT INTO material_large_upload_operations(owner_id,operation_id,request_hash,revision,state,payload) VALUES(?,?,?,?,?,?)",
    )
    .run(
      aliceId,
      operationId,
      hash,
      revision,
      payload.state,
      JSON.stringify(payload),
    );
  repo = new IntakeRepository(d1, { largeUploads: true });
  service = create();
  assert.equal(
    (await repo.usage(aliceId, "2026-10-12", clock.toISOString())).bytes,
    104_857_600,
  );
  const actualUsage = repo.usage.bind(repo);
  const firstInput = {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  };
  const first = await service.upload(principal(), firstInput);
  assert.equal(first.state, "staged");
  repo.usage = async () => ({ active: 0, executing: 0, bytes: 0 });
  const second = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  });
  assert.equal(second.state, "staged");
  assert.deepEqual(await service.upload(principal(), firstInput), first);
  assert.equal(
    d1.db.prepare("SELECT count(*) AS n FROM material_intakes").get().n,
    2,
  );
  assert.equal(
    (await actualUsage(aliceId, "2026-10-12", clock.toISOString())).bytes,
    104_857_600 + 2 * pdfBytes.byteLength,
  );
  assert.equal(calls, 0);
});
test("disabled/unsafe drafts never display or become tasks; validated manual zero-task confirm works", async () => {
  provider = {
    provider: "deepseek",
    mode: "disabled",
    async classify() {
      throw Object.assign(new Error("secret-provider-body"), {
        code: "MODEL_DISABLED",
      });
    },
  };
  service = create();
  const readyStatus = await ready();
  const failed = await service.draft(principal(), operation(readyStatus));
  assert.equal(failed.draft, null);
  assert.equal(JSON.stringify(failed).includes("secret-provider-body"), false);
  assert.equal(calls, 0);
  const result = await service.confirm(principal(), confirmation(failed));
  assert.deepEqual(result.taskIds, []);
});
test("picture-only slides retain the original for manual archive without a model call", async () => {
  const { zipSync, strToU8 } = require("fflate");
  const content =
    "http://schemas.openxmlformats.org/package/2006/content-types";
  const rel = "http://schemas.openxmlformats.org/package/2006/relationships";
  const officeRel =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const presentation =
    "http://schemas.openxmlformats.org/presentationml/2006/main";
  const parts = {
    "[Content_Types].xml": `<Types xmlns="${content}"><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${rel}"><Relationship Id="root" Type="${officeRel}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    "ppt/presentation.xml": `<p:presentation xmlns:p="${presentation}" xmlns:r="${officeRel}"><p:sldIdLst><p:sldId id="100" r:id="one"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships xmlns="${rel}"><Relationship Id="one" Type="${officeRel}/slide" Target="slides/slide1.xml"/></Relationships>`,
    "ppt/slides/slide1.xml": `<p:sld xmlns:p="${presentation}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${officeRel}"><p:cSld><p:spTree><p:pic><p:blipFill><a:blip r:embed="img"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": `<Relationships xmlns="${rel}"><Relationship Id="img" Type="${officeRel}/image" Target="../media/image1.png"/></Relationships>`,
    "ppt/media/image1.png": Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
        "base64",
      ),
    ),
  };
  const bytes = zipSync(
    Object.fromEntries(
      Object.entries(parts).map(([name, value]) => [
        name,
        typeof value === "string" ? strToU8(value) : value,
      ]),
    ),
    { level: 0 },
  );
  parser = createIntakeDocumentParser();
  service = create();
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pptx",
    bytes,
  });
  await service.process({
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: uploaded.attempt,
  });
  const ready = await service.status(principal(), uploaded.intakeId);
  assert.equal(ready.state, "awaiting_confirmation");
  assert.equal(ready.document.sourceUnit, "slide");
  const failed = await service.draft(principal(), operation(ready));
  assert.equal(failed.modelJob.state, "failed");
  assert.equal(calls, 0);
  const input = confirmation(failed);
  input.classification.evidence = [];
  const result = await service.confirm(principal(), input);
  assert.equal(result.saved, true);
  assert.deepEqual(result.taskIds, []);
  const stored = await repo.load(failed.intakeId);
  assert.equal(stored.pages[0].text, "");
  assert.match(stored.sourceWarnings[0], /幻灯片图片未识别/);
});
test("PDF text annotations remain separate and owner-scoped through archive", async () => {
  const annotations = {
    version: 1,
    entries: [{ page: 1, text: "Synthetic margin note." }],
    handwritingPages: [1],
    partial: false,
  };
  parser = {
    async parse() {
      return {
        mediaType: "application/pdf",
        sourceUnit: "page",
        pages: [{ page: 1, unit: "page", text: source }],
        pdfAnnotations: annotations,
      };
    },
  };
  service = create();
  const readyStatus = await ready();
  assert.deepEqual(
    await service.pdfAnnotations(principal(), readyStatus.intakeId),
    annotations,
  );
  await assert.rejects(
    service.pdfAnnotations(principal(bobId), readyStatus.intakeId),
  );
  const receipt = await service.confirm(principal(), confirmation(readyStatus));
  d1.db.exec(
    "CREATE TABLE material_display_names(owner_id TEXT,version_id TEXT,display_name TEXT)",
  );
  assert.deepEqual(
    await service.materialPdfAnnotations(
      principal(),
      receipt.materialVersionId,
    ),
    annotations,
  );
  await assert.rejects(
    service.materialPdfAnnotations(principal(bobId), receipt.materialVersionId),
  );
  const stored = await repo.load(readyStatus.intakeId);
  assert.equal(stored.pages[0].text, source);
  assert.equal(stored.pages[0].text.includes("Synthetic margin note."), false);
});
test("legacy archived PDF comments are read from the original without rewriting its historic source", async () => {
  const readyStatus = await ready();
  const receipt = await service.confirm(principal(), confirmation(readyStatus));
  d1.db.exec(
    "CREATE TABLE material_display_names(owner_id TEXT,version_id TEXT,display_name TEXT)",
  );
  const before = await readPrivateOriginalSnapshot(
    d1,
    aliceId,
    receipt.materialVersionId,
  );
  const originalPayload = (
    await d1
      .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
      .bind(readyStatus.intakeId)
      .first()
  ).payload;
  const annotations = {
    version: 1,
    entries: [{ page: 1, text: "Legacy synthetic margin note." }],
    handwritingPages: [1],
    partial: false,
  };
  parser.parse = async () => ({
    mediaType: "application/pdf",
    sourceUnit: "page",
    pages: [{ page: 1, unit: "page", text: source }],
    pdfAnnotations: annotations,
  });
  assert.deepEqual(
    await service.materialPdfAnnotations(
      principal(),
      receipt.materialVersionId,
    ),
    annotations,
  );
  const after = await readPrivateOriginalSnapshot(
    d1,
    aliceId,
    receipt.materialVersionId,
  );
  assert.equal(after.sourceDigest, before.sourceDigest);
  assert.equal(
    (
      await d1
        .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
        .bind(readyStatus.intakeId)
        .first()
    ).payload,
    originalPayload,
  );
});
test("large parsed source rejected by recognition can still be manually archived without tasks", async () => {
  parser.parse = async () => ({
    mediaType: "application/pdf",
    pages: Array.from({ length: 148 }, (_, i) => ({
      page: i + 1,
      text: "x".repeat(i === 147 ? 993 : 1082),
    })),
  });
  provider.classify = async (input) => {
    try {
      validateDraftInput(input);
    } catch (error) {
      throw new ModelNotSentError(
        error.code,
        error.status,
        false,
        error.failureReason,
      );
    }
    calls++;
    return draft();
  };
  const parsed = await ready();
  assert.equal(parsed.state, "awaiting_confirmation");
  const failed = await service.draft(principal(), operation(parsed));
  assert.equal(failed.failure.code, "INVALID_INPUT");
  assert.equal(failed.failure.retryable, false);
  assert.deepEqual((await repo.load(failed.intakeId)).failureDiagnostic, {
    revision: failed.revision,
    reason: "source_characters",
  });
  assert.equal(failed.draft, null);
  assert.equal(calls, 0);
  const input = confirmation(failed);
  input.classification.evidence = [];
  const result = await service.confirm(principal(), input);
  assert.equal(result.saved, true);
  assert.deepEqual(result.taskIds, []);
  assert.equal((await repo.load(failed.intakeId)).status.state, "committed");
});
test("draft operation replays without model call and concurrent new operation is fenced", async () => {
  let unblock;
  provider.classify = async () => {
    calls++;
    await new Promise((r) => {
      unblock = r;
    });
    return draft();
  };
  const s = await ready();
  const op = operation(s);
  const first = service.draft(principal(), op);
  while (!unblock) await new Promise((r) => setImmediate(r));
  const busy = await service.status(principal(), s.intakeId);
  await assert.rejects(service.draft(principal(), operation(busy)), {
    code: "REVISION_CONFLICT",
  });
  assert.equal((await service.draft(principal(), op)).draft, null);
  assert.equal(calls, 1);
  unblock();
  const complete = await first;
  assert.deepEqual(await service.draft(principal(), op), complete);
  assert.equal(calls, 1);
});
test("cancel fences a late parser; resume revalidates bytes instead of restoring old draft", async () => {
  let unblock;
  parser.parse = async () => {
    await new Promise((r) => {
      unblock = r;
    });
    return { mediaType: "application/pdf", pages: [{ page: 1, text: source }] };
  };
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  });
  const processing = service.process({
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: 0,
  });
  while (!unblock) await new Promise((r) => setImmediate(r));
  const parsing = await service.status(principal(), uploaded.intakeId);
  const cancelled = await service.cancel(principal(), operation(parsing));
  unblock();
  assert.equal(await processing, false);
  assert.equal(
    (await service.status(principal(), uploaded.intakeId)).state,
    "cancelled",
  );
  const resumed = await service.resume(principal(), operation(cancelled));
  assert.equal(resumed.state, "validating");
  assert.equal(resumed.draft, null);
  assert.equal(resumed.receipt, null);
  parser.parse = async () => ({
    mediaType: "application/pdf",
    pages: [{ page: 1, text: source }],
  });
  assert.equal(
    await service.process({
      intakeId: resumed.intakeId,
      revision: resumed.revision,
      attempt: resumed.attempt,
    }),
    true,
  );
});
test("JPEG with video retains the original and records static-frame coverage", async () => {
  const still = Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1,
    0, 0, 63, 0, 1, 255, 217,
  ]);
  const bytes = Uint8Array.from(
    Buffer.concat([
      Buffer.from(still),
      Buffer.from([
        0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0,
      ]),
      Buffer.from([0, 0, 0, 12, 109, 100, 97, 116, 1, 2, 3, 4]),
    ]),
  );
  parser.parse = (...args) =>
    createIntakeDocumentParser({ deferImageRecognition: true }).parse(...args);
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.jpg",
    bytes,
  });
  assert.equal(
    await service.process({
      intakeId: uploaded.intakeId,
      revision: uploaded.revision,
      attempt: uploaded.attempt,
    }),
    true,
  );
  const record = await repo.load(uploaded.intakeId);
  assert.deepEqual(await storage.get(record.original.privateStorageKey), bytes);
  assert.deepEqual(record.sourceWarnings, [
    "动态图像仅使用静态默认画面，请对照原件。",
  ]);
  assert.equal(record.status.document.sourceUnit, "image");
});
test("animated PNG upload retains the original and records static-frame coverage", async () => {
  const bytes = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAEACgAAWn8w0AAAAA1JREFUeJxj+M/A8B8ABQAB/4mZPR0AAAAaZmNUTAAAAAEAAAABAAAAAQAAAAAAAAAAAAEACgAAwQzaBAAAABFmZEFUAAAAAnicY2Bg+P8fAAMCAf/1e6XXAAAAAElFTkSuQmCC",
      "base64",
    ),
  );
  parser.parse = (...args) =>
    createIntakeDocumentParser({ deferImageRecognition: true }).parse(...args);
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.png",
    bytes,
  });
  assert.equal(
    await service.process({
      intakeId: uploaded.intakeId,
      revision: uploaded.revision,
      attempt: uploaded.attempt,
    }),
    true,
  );
  const record = await repo.load(uploaded.intakeId);
  assert.deepEqual(await storage.get(record.original.privateStorageKey), bytes);
  assert.deepEqual(record.sourceWarnings, [
    "动态图像仅使用静态默认画面，请对照原件。",
  ]);
  assert.equal(record.status.document.sourceUnit, "image");
});
test("explicit recovery after temporary parser exhaustion starts a new bounded parse cycle", async () => {
  parser.parse = async () => {
    throw Error("synthetic temporary failure");
  };
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  });
  await service.process({
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: uploaded.attempt,
  });
  const failed = await repo.load(uploaded.intakeId);
  failed.parseAttempts = 3;
  d1.db
    .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .run(JSON.stringify(failed), uploaded.intakeId);
  const resumed = await service.resume(principal(), operation(failed.status));
  assert.equal((await repo.load(uploaded.intakeId)).parseAttempts, 0);
  parser.parse = async () => ({
    mediaType: "application/pdf",
    pages: [{ page: 1, text: source }],
  });
  assert.equal(
    await service.process({
      intakeId: resumed.intakeId,
      revision: resumed.revision,
      attempt: resumed.attempt,
    }),
    true,
  );
});
test("explicit resume permits another bounded parse after prior format rejection", async () => {
  parser.parse = async () => {
    throw Error("synthetic parser failure");
  };
  const uploaded = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    bytes: pdfBytes,
  });
  await service.process({
    intakeId: uploaded.intakeId,
    revision: uploaded.revision,
    attempt: uploaded.attempt,
  });
  const failed = await repo.load(uploaded.intakeId);
  failed.parseAttempts = 3;
  failed.status.failure = { code: "INVALID_INPUT", retryable: false };
  d1.db
    .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .run(JSON.stringify(failed), uploaded.intakeId);
  const resumed = await service.resume(principal(), operation(failed.status));
  assert.equal((await repo.load(uploaded.intakeId)).parseAttempts, 0);
  parser.parse = async () => ({
    mediaType: "application/pdf",
    pages: [{ page: 1, text: source }],
  });
  assert.equal(
    await service.process({
      intakeId: resumed.intakeId,
      revision: resumed.revision,
      attempt: resumed.attempt,
    }),
    true,
  );
});
test("cancel fences a late model and cannot commit; stale cancel replay stays the original receipt", async () => {
  let unblock;
  provider.classify = async () => {
    calls++;
    await new Promise((r) => {
      unblock = r;
    });
    return draft();
  };
  const s = await ready();
  const modeling = service.draft(principal(), operation(s));
  while (!unblock) await new Promise((r) => setImmediate(r));
  const cancelInput = operation(await service.status(principal(), s.intakeId));
  const cancelled = await service.cancel(principal(), cancelInput);
  unblock();
  await assert.rejects(modeling, { code: "REVISION_CONFLICT" });
  await assert.rejects(service.confirm(principal(), confirmation(cancelled)), {
    code: "REVISION_CONFLICT",
  });
  await service.resume(principal(), operation(cancelled));
  assert.deepEqual(await service.cancel(principal(), cancelInput), cancelled);
});
test("same confirmation operation survives lost response and simultaneous replay, different request conflicts", async () => {
  const s = await drafted(),
    input = confirmation(s);
  const results = await Promise.all([
    service.confirm(principal(), input),
    service.confirm(principal(), input),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(await service.confirm(principal(), input), results[0]);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    1,
  );
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_contributors").get().n,
    0,
  );
  await assert.rejects(service.confirm(principal(), { ...input, tasks: [] }), {
    code: "IDEMPOTENCY_CONFLICT",
  });
});
test("same bytes across owners create independent versions and private originals", async () => {
  const a = await drafted(principal(aliceId)),
    b = await drafted(principal(bobId));
  const [ra, rb] = await Promise.all([
    service.confirm(principal(aliceId), confirmation(a)),
    service.confirm(principal(bobId), confirmation(b)),
  ]);
  assert.notEqual(ra.materialVersionId, rb.materialVersionId);
  assert.equal("contributor" in ra, false);
  assert.equal("contributor" in rb, false);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    2,
  );
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_originals").get().n,
    2,
  );
  assert.notEqual(a.receipt.originalId, b.receipt.originalId);
  assert.equal(
    (await repo.receipt(bobId, rb.materialVersionId)).accountId,
    bobId,
  );
});
test("same filename and near bytes do not merge versions or transfer eligibility", async () => {
  const a = await drafted(),
    b = await drafted(
      principal(bobId),
      new TextEncoder().encode("%PDF-1.7\nSYNTHETIC_PDF_ONLY_DIFFERENT\n%%EOF"),
    );
  const ra = await service.confirm(principal(), confirmation(a)),
    rb = await service.confirm(principal(bobId), confirmation(b));
  assert.notEqual(ra.materialVersionId, rb.materialVersionId);
  assert.equal(await repo.receipt(bobId, ra.materialVersionId), null);
});
test("zero-row task CAS and failing batch roll back intake, receipt, version and contribution", async () => {
  const s = await drafted();
  d1.db
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .run(
      "site-tasks:" + aliceId,
      JSON.stringify({ revision: "existing-task-version", tasks: [] }),
    );
  tasks = taskAdapter(d1.db, { stale: true });
  service = create();
  await assert.rejects(service.confirm(principal(), confirmation(s)), {
    code: "UNAVAILABLE",
  });
  assert.equal(
    (await repo.load(s.intakeId)).status.state,
    "awaiting_confirmation",
  );
  for (const table of [
    "material_versions",
    "material_contributors",
    "material_task_links",
  ])
    assert.equal(d1.db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0);
  assert.equal(
    d1.db
      .prepare(
        "SELECT count(*) n FROM material_upload_receipts WHERE committed_at IS NOT NULL",
      )
      .get().n,
    0,
  );
});
test("missing in-batch task assertions is fail-closed before any commit", async () => {
  const s = await drafted();
  service = create({ taskChecks: undefined });
  await assert.rejects(service.confirm(principal(), confirmation(s)), {
    code: "UNAVAILABLE",
  });
  assert.equal(
    (await repo.load(s.intakeId)).status.state,
    "awaiting_confirmation",
  );
});
test("reclaim defaults dry-run, only synthetic expired staging is removed; formal original survives", async () => {
  const pending = await ready(),
    committed = await drafted();
  const receipt = await service.confirm(principal(), confirmation(committed));
  const formal = await repo.original(
    (await repo.receipt(aliceId, receipt.materialVersionId)).originalId,
  );
  clock = new Date("2026-10-20T12:00:00Z");
  assert.deepEqual(await service.reclaim(), [pending.intakeId]);
  assert.equal(storage.deletes, 0);
  await service.reclaim(false);
  assert.equal((await repo.load(pending.intakeId)).status.state, "reclaimed");
  assert.ok(await storage.get(formal.original.privateStorageKey));
  assert.equal((await repo.load(committed.intakeId)).status.state, "committed");
  await assert.rejects(
    service.resume(
      principal(),
      operation(await service.status(principal(), pending.intakeId)),
    ),
    { code: "REVISION_CONFLICT" },
  );
});
test("cleanup failure preserves reclaim_pending and retries without resurrecting draft", async () => {
  const pending = await ready();
  clock = new Date("2026-10-20T12:00:00Z");
  const remove = storage.remove;
  storage.remove = async () => {
    throw new Error("synthetic delete unavailable");
  };
  await service.reclaim(false);
  assert.equal(
    (await repo.load(pending.intakeId)).status.state,
    "reclaim_pending",
  );
  storage.remove = remove;
  await service.reclaim(false);
  assert.equal((await repo.load(pending.intakeId)).status.state, "reclaimed");
  assert.equal((await repo.load(pending.intakeId)).status.draft, null);
});
test("failed database create and failed immediate object deletion retain a durable cleanup intent", async () => {
  const batch = d1.batch,
    remove = storage.remove;
  d1.batch = async () => {
    throw new Error("synthetic database unavailable");
  };
  storage.remove = async () => {
    throw new Error("synthetic delete unavailable");
  };
  await assert.rejects(
    service.upload(principal(), {
      operationId: crypto.randomUUID(),
      filename: "synthetic.pdf",
      bytes: pdfBytes,
    }),
    { code: "UNAVAILABLE" },
  );
  assert.equal(storage.objects.size, 1);
  assert.equal(
    d1.db
      .prepare(
        "SELECT count(*) n FROM material_intake_artifacts WHERE state='cleanup_pending' AND intake_id IS NULL",
      )
      .get().n,
    1,
  );
  d1.batch = batch;
  storage.remove = remove;
  await service.reclaim(false);
  assert.equal(storage.objects.size, 0);
  assert.equal(
    d1.db
      .prepare(
        "SELECT count(*) n FROM material_intake_artifacts WHERE state='reclaimed'",
      )
      .get().n,
    1,
  );
});
test("status projects an expired running draft as uncertain without writes, model calls or settling its reservation", async () => {
  const s = await ready();
  const record = await repo.load(s.intakeId);
  record.workDeadline = "2026-10-12T12:02:00.000Z";
  record.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "running",
    revision: s.revision,
    attempt: s.attempt,
  };
  const payload = JSON.stringify(record);
  d1.db
    .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .run(payload, s.intakeId);
  const reservation = JSON.stringify({ state: "dispatch_intent", sent: true });
  d1.db
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .run("synthetic-held-model-reservation", reservation);
  const writes = d1.db.prepare("SELECT total_changes() n").get().n;
  assert.deepEqual(
    await service.status(principal(), s.intakeId),
    record.status,
  );
  clock = new Date(record.workDeadline);
  const projected = await service.status(principal(), s.intakeId);
  assert.deepEqual(projected, {
    ...record.status,
    modelJob: { ...record.status.modelJob, state: "unknown" },
    failure: { code: "UNAVAILABLE", retryable: false },
  });
  assert.deepEqual(await service.status(principal(), s.intakeId), projected);
  projected.modelJob.state = "cancelled";
  assert.equal(
    (await service.status(principal(), s.intakeId)).modelJob.state,
    "unknown",
  );
  assert.equal(
    d1.db
      .prepare("SELECT payload FROM material_intakes WHERE intake_id=?")
      .get(s.intakeId).payload,
    payload,
  );
  assert.equal(
    d1.db
      .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .get("synthetic-held-model-reservation").payload,
    reservation,
  );
  assert.equal(d1.db.prepare("SELECT total_changes() n").get().n, writes);
  assert.equal(calls, 0);
  await assert.rejects(service.status(principal(bobId), s.intakeId), {
    code: "NOT_FOUND",
  });
});
test("live intake preparation not-sent stays retryable without marking UNKNOWN or starting an automatic retry", async () => {
  provider.mode = "approved_live";
  provider.classify = async () => {
    calls++;
    throw new ModelNotSentError();
  };
  const initial = await ready();
  const input = operation(initial);
  const failed = await service.draft(principal(), input);
  assert.equal(failed.state, "awaiting_confirmation");
  assert.equal(failed.modelJob.state, "failed");
  assert.deepEqual(failed.failure, { code: "UNAVAILABLE", retryable: true });
  assert.equal(failed.draft, null);
  assert.deepEqual(failed.receipt, initial.receipt);
  assert.equal((await repo.load(initial.intakeId)).workDeadline, null);
  assert.deepEqual(await service.draft(principal(), input), failed);
  assert.equal(calls, 1, "receipt replay cannot start a new attempt");
  provider.classify = async () => {
    calls++;
    return draft();
  };
  const completed = await service.draft(principal(), operation(failed));
  assert.equal(completed.modelJob.state, "complete");
  assert.ok(completed.draft);
  assert.equal(calls, 2, "only the explicit new operation retries");
});

test("expired model claim is explicitly recovered without retry or resurrection from a late result", async () => {
  let unblock;
  provider.classify = async () => {
    calls++;
    await new Promise((r) => {
      unblock = r;
    });
    return draft();
  };
  const s = await ready(),
    input = operation(s),
    modeling = service.draft(principal(), input);
  while (!unblock) await new Promise((r) => setImmediate(r));
  clock = new Date("2026-10-12T12:03:00Z");
  assert.deepEqual(await service.recoverExpiredWork(), [s.intakeId]);
  const projected = await service.status(principal(), s.intakeId);
  assert.equal(projected.modelJob.state, "unknown");
  assert.deepEqual(projected.failure, {
    code: "UNAVAILABLE",
    retryable: false,
  });
  assert.equal((await repo.load(s.intakeId)).status.modelJob.state, "running");
  await service.recoverExpiredWork(false);
  const recovered = await service.status(principal(), s.intakeId);
  assert.equal(recovered.failure.code, "UNAVAILABLE");
  assert.equal(recovered.draft, null);
  assert.deepEqual(await service.draft(principal(), input), recovered);
  assert.equal(calls, 1);
  unblock();
  await assert.rejects(modeling, { code: "REVISION_CONFLICT" });
  assert.deepEqual(await service.status(principal(), s.intakeId), recovered);
});
test("corrupted persisted status cannot leak private keys or malformed drafts", async () => {
  const s = await ready();
  const row = await repo.load(s.intakeId);
  row.status.draft = {
    revision: "bad",
    value: { privateStorageKey: "DO_NOT_EXPOSE_PRIVATE_KEY" },
  };
  d1.db
    .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .run(JSON.stringify(row), s.intakeId);
  await assert.rejects(service.status(principal(), s.intakeId), {
    code: "UNAVAILABLE",
  });
});
test("unsafe model result is never exposed, persisted as a draft, or committed as tasks", async () => {
  provider.classify = async () => ({
    ...draft(),
    privateStorageKey: "RAW_UNSAFE_PROVIDER_OUTPUT",
  });
  const s = await ready(),
    result = await service.draft(principal(), operation(s));
  assert.equal(result.draft, null);
  assert.equal(result.failure.code, "UNSAFE_OUTPUT");
  assert.equal(
    JSON.stringify(result).includes("RAW_UNSAFE_PROVIDER_OUTPUT"),
    false,
  );
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    0,
  );
});
test("expired temporary intake cannot invoke the provider or become formal", async () => {
  const s = await ready();
  clock = new Date(s.retentionUntil);
  await assert.rejects(service.draft(principal(), operation(s)), {
    code: "RECLAIMED",
  });
  await assert.rejects(service.confirm(principal(), confirmation(s)), {
    code: "RECLAIMED",
  });
  assert.equal(calls, 0);
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    0,
  );
  assert.equal(
    (await repo.load(s.intakeId)).status.state,
    "awaiting_confirmation",
  );
});
test("a shape-valid persisted receipt cannot replace its original hash or identity", async () => {
  const s = await drafted(),
    row = await repo.load(s.intakeId);
  row.status.receipt.serverSha256 = "0".repeat(64);
  d1.db
    .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .run(JSON.stringify(row), s.intakeId);
  await assert.rejects(service.confirm(principal(), confirmation(s)), {
    code: "UNAVAILABLE",
  });
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    0,
  );
});
test("a corrupted exact-version payload cannot bind a new upload to a different course", async () => {
  const first = await service.confirm(
    principal(),
    confirmation(await drafted()),
  );
  const s = await drafted(principal(bobId));
  const stored = await repo.version(first.materialVersionId);
  stored.version.courseId = crypto.randomUUID();
  d1.db
    .prepare("UPDATE material_versions SET payload=? WHERE version_id=?")
    .run(JSON.stringify(stored), first.materialVersionId);
  const independent = await service.confirm(principal(bobId), confirmation(s));
  assert.notEqual(independent.materialVersionId, first.materialVersionId);
  assert.equal(
    (await repo.version(independent.materialVersionId)).version.courseId,
    course.courseId,
  );
  assert.equal((await repo.load(s.intakeId)).status.state, "committed");
});
test("confirmation archives only its own original and publishes no shared clean manifest", async () => {
  const result = await service.confirm(
    principal(),
    confirmation(await drafted()),
  );
  const version = await repo.version(result.materialVersionId);
  assert.equal(version.initial, null);
  assert.ok(
    version.manifest.pages.every(
      (page) => page.state === "blocked" && page.cleanRef === null,
    ),
  );
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_initial_questions").get().n,
    0,
  );
});
test("confirmation crossing the retention deadline fails before any formal write", async () => {
  const s = await drafted();
  const prepare = tasks.prepare.bind(tasks);
  tasks.prepare = async (...args) => {
    const plan = await prepare(...args);
    clock = new Date(s.retentionUntil);
    return plan;
  };
  service = create();
  await assert.rejects(service.confirm(principal(), confirmation(s)), {
    code: "RECLAIMED",
  });
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_versions").get().n,
    0,
  );
  assert.equal(
    d1.db.prepare("SELECT count(*) n FROM material_task_links").get().n,
    0,
  );
  assert.equal(
    (await repo.load(s.intakeId)).status.state,
    "awaiting_confirmation",
  );
});
