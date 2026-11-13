import { after, beforeEach, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mixedPdfPages } from "./fixtures/synthetic-large-pdf.mjs";
import {
  fixtureSchema,
  sqliteD1,
  principal,
  course,
  pdfBytes,
  memoryStorage,
  taskAdapter,
} from "./stage2-intake-storage-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-text-parse-resume-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export {IntakeService} from "./cloud/intake/service.ts"; export {IntakeError} from "./lib/intake/errors.ts"; export {createIntakeDocumentParser} from "./lib/intake/parsing.ts"; export * from "./cloud/intake/text-parse-progress.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "service.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["pdfjs-dist/legacy/build/pdf.mjs"],
});
await build({
  entryPoints: [path.join(app, "cloud/intake/repository.ts")],
  outfile: path.join(temp, "repo.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
await build({
  entryPoints: [path.join(app, "lib/intake/validation.ts")],
  outfile: path.join(temp, "validation.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  IntakeService,
  IntakeError,
  createIntakeDocumentParser,
  nextTextParseWindow,
  appendParsedPages,
  fillParsedWindow,
  compatibleTextParse,
  TEXT_PARSE_WINDOW_PAGES,
  TEXT_PARSE_LOADED_WINDOW_PAGES,
  TEXT_PARSE_CHECKPOINT_PAGES,
  pendingTextParsePublish,
} = await import(pathToFileURL(path.join(temp, "service.mjs")));
const { IntakeRepository } = await import(
  pathToFileURL(path.join(temp, "repo.mjs"))
);
const { draftValidator } = await import(
  pathToFileURL(path.join(temp, "validation.mjs"))
);

const TOTAL = 24;
let d1, repo, storage, service, clock, parser, tasks, windows, parserDelayMs;

function pagesFor(first, last) {
  return Array.from({ length: last - first + 1 }, (_, index) => ({
    page: first + index,
    text: `synthetic-page-${first + index}`,
  }));
}

function create(overrides = {}) {
  return new IntakeService({
    repository: repo,
    storage,
    parser,
    provider: {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("model must not run");
      },
    },
    validator: draftValidator,
    tasks,
    taskChecks: (plan) => tasks.checks(plan),
    now: () => clock,
    autoDraft: false,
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
  windows = [];
  parserDelayMs = 0;
  parser = {
    async parse(_bytes, filename, options) {
      assert.match(filename, /\.pdf$/i);
      const first = options?.pageRange?.first ?? 1;
      const last = Math.min(options?.pageRange?.last ?? TOTAL, TOTAL);
      windows.push({ first, last });
      if (parserDelayMs) clock = new Date(clock.getTime() + parserDelayMs);
      return {
        mediaType: "application/pdf",
        sourceUnit: "page",
        pageCount: TOTAL,
        pages: pagesFor(first, last),
      };
    },
  };
  tasks = taskAdapter(d1.db);
  service = create();
});
afterEach(() => d1.db.close());

async function uploaded() {
  return service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "lecture.pdf",
    bytes: pdfBytes,
  });
}

test("text parse window helper does not overlap or skip pages", () => {
  assert.deepEqual(nextTextParseWindow(0, 24), { first: 1, last: 8 });
  assert.deepEqual(nextTextParseWindow(8, 24), { first: 9, last: 16 });
  assert.deepEqual(nextTextParseWindow(16, 24), { first: 17, last: 24 });
  assert.equal(nextTextParseWindow(24, 24), null);
  assert.equal(TEXT_PARSE_WINDOW_PAGES, 8);
  assert.equal(TEXT_PARSE_LOADED_WINDOW_PAGES, 32);
  assert.equal(TEXT_PARSE_CHECKPOINT_PAGES, 32);
  assert.deepEqual(nextTextParseWindow(0, 769, 32), { first: 1, last: 32 });
  assert.deepEqual(nextTextParseWindow(768, 769, 8), { first: 769, last: 769 });
  assert.equal(nextTextParseWindow(769, 769, 8), null);
  assert.deepEqual(
    appendParsedPages(pagesFor(1, 8), pagesFor(9, 16), 9).map(
      (page) => page.page,
    ),
    Array.from({ length: 16 }, (_, index) => index + 1),
  );
  assert.equal(appendParsedPages(pagesFor(1, 8), pagesFor(9, 16), 8), null);
});

test("a 200-page synthetic PDF finishes after many windowed rounds without duplicate writes", async () => {
  const total = 200;
  parser = {
    async parse(_bytes, filename, options) {
      assert.match(filename, /\.pdf$/i);
      const first = options?.pageRange?.first ?? 1;
      const last = Math.min(options?.pageRange?.last ?? total, total);
      windows.push({ first, last });
      clock = new Date(clock.getTime() + 30);
      return {
        mediaType: "application/pdf",
        sourceUnit: "page",
        pageCount: total,
        pages: Array.from({ length: last - first + 1 }, (_, index) => ({
          page: first + index,
          text: `p${first + index}`,
        })),
      };
    },
  };
  service = create({ parseTimeoutMs: 40 });
  const status = await uploaded();
  let current = await repo.load(status.intakeId);
  let rounds = 0;
  while (current.status.state !== "awaiting_confirmation") {
    rounds += 1;
    assert.ok(rounds <= 30);
    assert.equal(
      await service.process({
        intakeId: current.status.intakeId,
        revision: current.status.revision,
        attempt: current.status.attempt,
      }),
      true,
    );
    current = await repo.load(status.intakeId);
  }
  assert.ok(rounds >= 3);
  assert.equal(current.pages.length, total);
  assert.equal(new Set(current.pages.map((page) => page.page)).size, total);
  assert.equal(current.textParse, undefined);
  assert.ok(windows.length >= Math.ceil(total / 8));
  for (let i = 1; i < windows.length; i++)
    assert.ok(windows[i].first > windows[i - 1].last);
});

test("a 24-page PDF is parsed in page windows and finishes without a model call", async () => {
  const status = await uploaded();
  assert.equal(
    await service.process({
      intakeId: status.intakeId,
      revision: status.revision,
      attempt: status.attempt,
    }),
    true,
  );
  const ready = await service.status(principal(), status.intakeId);
  assert.equal(ready.state, "awaiting_confirmation");
  assert.equal(ready.document.unitCount, TOTAL);
  assert.equal(ready.parseProgress, undefined);
  const record = await repo.load(status.intakeId);
  assert.equal(record.pages.length, TOTAL);
  assert.equal(record.textParse, undefined);
  assert.deepEqual(
    record.pages.map((page) => page.page),
    Array.from({ length: TOTAL }, (_, index) => index + 1),
  );
  assert.ok(windows.length >= 3);
  assert.deepEqual(windows[0], { first: 1, last: 8 });
  assert.deepEqual(windows[1], { first: 9, last: 16 });
});

test("a time-budgeted round stores a checkpoint and the next round continues without duplicate pages", async () => {
  parserDelayMs = 30;
  service = create({ parseTimeoutMs: 40 });
  const status = await uploaded();
  assert.equal(
    await service.process({
      intakeId: status.intakeId,
      revision: status.revision,
      attempt: status.attempt,
    }),
    true,
  );
  const mid = await repo.load(status.intakeId);
  assert.equal(mid.status.state, "parsing");
  assert.equal(mid.textParse.totalPages, TOTAL);
  assert.ok(mid.pages.length > 0);
  assert.ok(mid.pages.length < TOTAL);
  assert.deepEqual(
    mid.pages.map((page) => page.page),
    Array.from({ length: mid.pages.length }, (_, index) => index + 1),
  );
  const snapshot = await service.status(principal(), status.intakeId);
  assert.deepEqual(snapshot.parseProgress, {
    parsedPages: mid.pages.length,
    totalPages: TOTAL,
    ready: true,
  });
  assert.deepEqual(
    (await service.status(principal(), status.intakeId, true)).parseProgress,
    snapshot.parseProgress,
  );
  const firstWindows = windows.length;
  windows = [];
  assert.equal(
    await service.process({
      intakeId: mid.status.intakeId,
      revision: mid.status.revision,
      attempt: mid.status.attempt,
    }),
    true,
  );
  const later = await repo.load(status.intakeId);
  assert.ok(later.pages.length >= mid.pages.length);
  assert.deepEqual(
    later.pages.map((page) => page.page),
    Array.from({ length: later.pages.length }, (_, index) => index + 1),
  );
  assert.ok(windows.every((window) => window.first === mid.pages.length + 1));
  assert.equal(firstWindows, 1);
  while ((await repo.load(status.intakeId)).status.state === "parsing") {
    const current = await repo.load(status.intakeId);
    assert.equal(
      await service.process({
        intakeId: current.status.intakeId,
        revision: current.status.revision,
        attempt: current.status.attempt,
      }),
      true,
    );
  }
  const done = await repo.load(status.intakeId);
  assert.equal(done.status.state, "awaiting_confirmation");
  assert.equal(done.pages.length, TOTAL);
  assert.equal(new Set(done.pages.map((page) => page.page)).size, TOTAL);
});

test("parser_timeout with no committed pages is still a real failure", async () => {
  parser = {
    async parse() {
      throw new IntakeError("UNAVAILABLE", 503, true, "parser_timeout");
    },
  };
  service = create();
  const status = await uploaded();
  await service.process({
    intakeId: status.intakeId,
    revision: status.revision,
    attempt: status.attempt,
  });
  const failed = await repo.load(status.intakeId);
  assert.equal(failed.status.state, "failed");
  assert.equal(failed.failureDiagnostic.reason, "parser_timeout");
  assert.equal(failed.pages.length, 0);
});

test("service resumes a real multi-page PDF across time-budgeted rounds", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const bytes = mixedPdfPages(24);
  const inner = createIntakeDocumentParser({
    loadPdfJs: async () => pdfjs,
  });
  parser = {
    async parse(source, filename, options) {
      windows.push({
        first: options?.pageRange?.first ?? 1,
        last: options?.pageRange?.last ?? 24,
      });
      clock = new Date(clock.getTime() + 30);
      return inner.parse(source, filename, {
        ...options,
        allowEmptyPdf: true,
      });
    },
  };
  service = create({ parseTimeoutMs: 40 });
  const status = await service.upload(principal(), {
    operationId: crypto.randomUUID(),
    filename: "synthetic-lecture.pdf",
    bytes,
  });
  await service.process({
    intakeId: status.intakeId,
    revision: status.revision,
    attempt: status.attempt,
  });
  const mid = await repo.load(status.intakeId);
  assert.equal(mid.status.state, "parsing");
  assert.ok(mid.pages.length > 0 && mid.pages.length < 24);
  assert.equal(mid.textParse.totalPages, 24);
  while ((await repo.load(status.intakeId)).status.state === "parsing") {
    const current = await repo.load(status.intakeId);
    await service.process({
      intakeId: current.status.intakeId,
      revision: current.status.revision,
      attempt: current.status.attempt,
    });
  }
  const done = await repo.load(status.intakeId);
  assert.equal(done.status.state, "awaiting_confirmation");
  assert.equal(done.pages.length, 24);
  assert.equal(new Set(done.pages.map((page) => page.page)).size, 24);
  assert.ok(windows.length >= 3);
});

test("real PDF.js honors a page window and reports the full page count", async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const bytes = mixedPdfPages(40);
  const parser = createIntakeDocumentParser({
    loadPdfJs: async () => pdfjs,
  });
  const first = await parser.parse(bytes, "synthetic.pdf", {
    allowEmptyPdf: true,
    pageRange: { first: 1, last: 8 },
  });
  assert.equal(first.pageCount, 40);
  assert.equal(first.pages.length, 8);
  assert.deepEqual(
    first.pages.map((page) => page.page),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  const second = await parser.parse(bytes, "synthetic.pdf", {
    allowEmptyPdf: true,
    pageRange: { first: 9, last: 16 },
  });
  assert.equal(second.pageCount, 40);
  assert.deepEqual(
    second.pages.map((page) => page.page),
    [9, 10, 11, 12, 13, 14, 15, 16],
  );
});

function draftOp(intakeId) {
  return {
    actorId: principal().accountId,
    route: "/intake/draft",
    operationId: crypto.randomUUID(),
    requestHash: "ab".repeat(32),
    state: "pending",
    receipt: null,
    intakeId,
  };
}

test("a parsing checkpoint continues when the caller sends a draft operation", async () => {
  parserDelayMs = 30;
  service = create({ parseTimeoutMs: 40 });
  const status = await uploaded();
  assert.equal(
    await service.process({
      intakeId: status.intakeId,
      revision: status.revision,
      attempt: status.attempt,
    }),
    true,
  );
  const mid = await repo.load(status.intakeId);
  assert.equal(mid.status.state, "parsing");
  assert.equal(
    await service.process(
      {
        intakeId: mid.status.intakeId,
        revision: mid.status.revision,
        attempt: mid.status.attempt,
      },
      draftOp(mid.status.intakeId),
    ),
    true,
  );
  const later = await repo.load(status.intakeId);
  assert.notEqual(later.status.state, "failed");
  assert.ok(later.pages.length >= mid.pages.length);
  assert.deepEqual(
    later.pages.map((page) => page.page),
    Array.from({ length: later.pages.length }, (_, index) => index + 1),
  );
});

test("two overlapping resumes of the same checkpoint do not duplicate pages", async () => {
  parserDelayMs = 30;
  service = create({ parseTimeoutMs: 40 });
  const status = await uploaded();
  await service.process({
    intakeId: status.intakeId,
    revision: status.revision,
    attempt: status.attempt,
  });
  const mid = await repo.load(status.intakeId);
  const job = {
    intakeId: mid.status.intakeId,
    revision: mid.status.revision,
    attempt: mid.status.attempt,
  };
  const results = await Promise.all([
    service.process(job, draftOp(mid.status.intakeId)),
    service.process(job, draftOp(mid.status.intakeId)),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  const later = await repo.load(status.intakeId);
  assert.notEqual(later.status.state, "failed");
  assert.equal(new Set(later.pages.map((page) => page.page)).size, later.pages.length);
  assert.deepEqual(
    later.pages.map((page) => page.page),
    Array.from({ length: later.pages.length }, (_, index) => index + 1),
  );
});

test("a multi-page window timeout retries one page instead of failing the upload", async () => {
  parser = {
    async parse(_bytes, filename, options) {
      assert.match(filename, /\.pdf$/i);
      const first = options?.pageRange?.first ?? 1;
      const last = Math.min(options?.pageRange?.last ?? TOTAL, TOTAL);
      windows.push({ first, last });
      if (last > first)
        throw new IntakeError("UNAVAILABLE", 503, true, "parser_timeout");
      return {
        mediaType: "application/pdf",
        sourceUnit: "page",
        pageCount: TOTAL,
        pages: pagesFor(first, last),
      };
    },
  };
  service = create();
  const status = await uploaded();
  assert.equal(
    await service.process({
      intakeId: status.intakeId,
      revision: status.revision,
      attempt: status.attempt,
    }),
    true,
  );
  const done = await repo.load(status.intakeId);
  assert.equal(done.status.state, "awaiting_confirmation");
  assert.equal(done.pages.length, TOTAL);
  assert.ok(windows.some((window) => window.first === 1 && window.last === 8));
  assert.ok(windows.some((window) => window.first === 1 && window.last === 1));
});

test("a later single page that never finishes fails instead of looping", async () => {
  let phase = "fill";
  parser = {
    async parse(_bytes, filename, options) {
      assert.match(filename, /\.pdf$/i);
      const first = options?.pageRange?.first ?? 1;
      const last = Math.min(options?.pageRange?.last ?? TOTAL, TOTAL);
      windows.push({ first, last });
      clock = new Date(clock.getTime() + 30);
      if (phase === "stuck")
        throw new IntakeError("UNAVAILABLE", 503, true, "parser_timeout");
      return {
        mediaType: "application/pdf",
        sourceUnit: "page",
        pageCount: TOTAL,
        pages: pagesFor(first, last),
      };
    },
  };
  service = create({ parseTimeoutMs: 40 });
  const status = await uploaded();
  await service.process({
    intakeId: status.intakeId,
    revision: status.revision,
    attempt: status.attempt,
  });
  const mid = await repo.load(status.intakeId);
  assert.equal(mid.status.state, "parsing");
  assert.ok(mid.pages.length > 0);
  phase = "stuck";
  const before = windows.length;
  await service.process({
    intakeId: mid.status.intakeId,
    revision: mid.status.revision,
    attempt: mid.status.attempt,
  });
  const failed = await repo.load(status.intakeId);
  assert.equal(failed.status.state, "failed");
  assert.equal(failed.failureDiagnostic.reason, "parser_timeout");
  assert.equal(failed.pages.length, mid.pages.length);
  assert.ok(windows.length - before <= 3);
});

test("a complete 769-page checkpoint publishes without rereading pages", async () => {
  const total = 769;
  parser = {
    async parse() {
      throw new Error("complete checkpoint must not reopen the PDF");
    },
  };
  service = create();
  const status = await uploaded();
  const staged = await repo.load(status.intakeId);
  const validating = structuredClone(staged);
  validating.status = {
    ...staged.status,
    state: "validating",
    revision: crypto.randomUUID(),
  };
  assert.equal(await repo.change(staged, validating), true);
  const parsing = structuredClone(validating);
  parsing.status = {
    ...validating.status,
    state: "parsing",
    revision: crypto.randomUUID(),
  };
  parsing.pages = Array.from({ length: total }, (_, index) => ({
    page: index + 1,
    text: `p${index + 1}`,
  }));
  parsing.textParse = {
    version: 1,
    originalSha256: validating.original.serverSha256,
    totalPages: total,
  };
  parsing.workDeadline = new Date(clock.getTime() - 1000).toISOString();
  assert.equal(await repo.change(validating, parsing), true);
  const record = await repo.load(status.intakeId);
  assert.equal(pendingTextParsePublish(record), true);
  const before = windows.length;
  assert.equal(
    await service.process({
      intakeId: record.status.intakeId,
      revision: record.status.revision,
      attempt: record.status.attempt,
    }),
    true,
  );
  const done = await repo.load(status.intakeId);
  assert.equal(done.status.state, "awaiting_confirmation");
  assert.equal(done.pages.length, total);
  assert.equal(windows.length, before);
});

test("parser_timeout after a checkpoint resumes stored pages instead of restarting", async () => {
  let phase = "first";
  parser = {
    async parse(_bytes, filename, options) {
      const first = options?.pageRange?.first ?? 1;
      const last = Math.min(options?.pageRange?.last ?? TOTAL, TOTAL);
      windows.push({ first, last });
      if (phase === "fail")
        throw new IntakeError("UNAVAILABLE", 503, true, "parser_timeout");
      clock = new Date(clock.getTime() + 30);
      return {
        mediaType: "application/pdf",
        sourceUnit: "page",
        pageCount: TOTAL,
        pages: pagesFor(first, last),
      };
    },
  };
  service = create({ parseTimeoutMs: 40 });
  const status = await uploaded();
  await service.process({
    intakeId: status.intakeId,
    revision: status.revision,
    attempt: status.attempt,
  });
  const mid = await repo.load(status.intakeId);
  assert.ok(mid.pages.length > 0 && mid.pages.length < TOTAL);
  phase = "fail";
  await service.process({
    intakeId: mid.status.intakeId,
    revision: mid.status.revision,
    attempt: mid.status.attempt,
  });
  const failed = await repo.load(status.intakeId);
  assert.equal(failed.status.state, "failed");
  assert.equal(failed.pages.length, mid.pages.length);
  phase = "resume";
  windows = [];
  const continued = await service.resume(principal(), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: failed.status.intakeId,
    expectedRevision: failed.status.revision,
  });
  assert.equal(continued.state, "validating");
  assert.equal(
    await service.process({
      intakeId: continued.intakeId,
      revision: continued.revision,
      attempt: continued.attempt,
    }),
    true,
  );
  const resumed = await repo.load(status.intakeId);
  assert.notEqual(resumed.status.state, "failed");
  assert.ok(resumed.pages.length >= failed.pages.length);
  assert.ok(windows.every((window) => window.first === failed.pages.length + 1));
});

test("legacy unitCount checkpoints and empty last windows still complete original-only PDFs", async () => {
  assert.deepEqual(
    fillParsedWindow([{ page: 450, text: "tail", unit: "page" }], 448, 450).map(
      (page) => page.page,
    ),
    [448, 449, 450],
  );
  const total = 12;
  parser = {
    async parse(_bytes, filename, options) {
      const first = options?.pageRange?.first ?? 1;
      const last = Math.min(options?.pageRange?.last ?? total, total);
      windows.push({ first, last });
      if (first >= 11)
        return {
          mediaType: "application/pdf",
          sourceUnit: "page",
          pageCount: total,
          pages: [],
        };
      return {
        mediaType: "application/pdf",
        sourceUnit: "page",
        pageCount: total,
        pages: pagesFor(first, Math.min(last, 10)),
      };
    },
  };
  service = create();
  const status = await uploaded();
  const record = await repo.load(status.intakeId);
  record.autoProcess = {
    version: 1,
    authorizationRevision: crypto.randomUUID(),
    grantRevision: "grant",
    courseId: course.courseId,
    courseName: course.name,
    generateExercises: false,
    requestedAt: record.uploadedAt,
    uploadOperationId: crypto.randomUUID(),
    uploadRequestHash: "a".repeat(64),
    sourceSha256: record.original.serverSha256,
    parseOperationId: crypto.randomUUID(),
    archiveOperationId: crypto.randomUUID(),
    revokedAt: null,
    reviewRequired: true,
    state: "processing",
    stage: "parse",
    errorCode: null,
    lease: null,
  };
  record.pages = pagesFor(1, 10);
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: total,
  };
  delete record.textParse;
  await repo.change(await repo.load(status.intakeId), record);
  assert.equal(compatibleTextParse(record)?.totalPages, total);
  assert.equal(
    await service.process({
      intakeId: record.status.intakeId,
      revision: record.status.revision,
      attempt: record.status.attempt,
    }),
    true,
  );
  const ready = await repo.load(status.intakeId);
  assert.equal(ready.status.state, "awaiting_confirmation");
  assert.equal(ready.pages.length, total);
  assert.equal(ready.pages[10].text, "");
  assert.equal(ready.pages[11].text, "");
  assert.equal(ready.emptyPageCount, 2);
  assert.match(
    ready.sourceWarnings.join("\n"),
    /PDF 页面文字提取失败（第 11、12 页）/,
  );
  assert.equal(ready.largePdfPreparation, undefined);
});

test("a full page set left in parsing without textParse still publishes instead of reading past the end", async () => {
  parser = {
    async parse() {
      throw new Error("complete pages must not reopen the PDF");
    },
  };
  service = create();
  const status = await uploaded();
  const staged = await repo.load(status.intakeId);
  const validating = structuredClone(staged);
  validating.status = {
    ...staged.status,
    state: "validating",
    revision: crypto.randomUUID(),
  };
  assert.equal(await repo.change(staged, validating), true);
  const parsing = structuredClone(validating);
  parsing.status = {
    ...validating.status,
    state: "parsing",
    revision: crypto.randomUUID(),
  };
  parsing.pages = pagesFor(1, TOTAL);
  parsing.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: TOTAL,
  };
  delete parsing.textParse;
  parsing.workDeadline = null;
  assert.equal(await repo.change(validating, parsing), true);
  assert.equal(compatibleTextParse(parsing)?.totalPages, TOTAL);
  assert.equal(pendingTextParsePublish(parsing), true);
  assert.equal(
    await service.process({
      intakeId: parsing.status.intakeId,
      revision: parsing.status.revision,
      attempt: parsing.status.attempt,
    }),
    true,
  );
  const done = await repo.load(status.intakeId);
  assert.equal(done.status.state, "awaiting_confirmation");
  assert.equal(done.pages.length, TOTAL);
  assert.equal(windows.length, 0);
});

test("exercise path does not fill unread last-window pages as complete blanks", async () => {
  const total = 12;
  parser = {
    async parse(_bytes, filename, options) {
      const first = options?.pageRange?.first ?? 1;
      const last = Math.min(options?.pageRange?.last ?? total, total);
      windows.push({ first, last });
      if (first >= 11)
        return {
          mediaType: "application/pdf",
          sourceUnit: "page",
          pageCount: total,
          pages: [],
        };
      return {
        mediaType: "application/pdf",
        sourceUnit: "page",
        pageCount: total,
        pages: pagesFor(first, Math.min(last, 10)),
      };
    },
  };
  service = create();
  const status = await uploaded();
  const record = await repo.load(status.intakeId);
  record.autoProcess = {
    version: 1,
    authorizationRevision: crypto.randomUUID(),
    grantRevision: "grant",
    courseId: course.courseId,
    courseName: course.name,
    generateExercises: true,
    requestedAt: record.uploadedAt,
    uploadOperationId: crypto.randomUUID(),
    uploadRequestHash: "a".repeat(64),
    sourceSha256: record.original.serverSha256,
    parseOperationId: crypto.randomUUID(),
    archiveOperationId: crypto.randomUUID(),
    revokedAt: null,
    reviewRequired: true,
    state: "processing",
    stage: "parse",
    errorCode: null,
    lease: null,
  };
  record.pages = pagesFor(1, 10);
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: total,
  };
  record.textParse = {
    version: 1,
    originalSha256: record.original.serverSha256,
    totalPages: total,
  };
  await repo.change(await repo.load(status.intakeId), record);
  assert.equal(
    await service.process({
      intakeId: record.status.intakeId,
      revision: record.status.revision,
      attempt: record.status.attempt,
    }),
    true,
  );
  const latest = await repo.load(status.intakeId);
  assert.equal(latest.status.state, "failed");
  assert.equal(latest.pages.length, 10);
  assert.equal(
    latest.pages.filter((page) => !page.text.trim()).length,
    0,
  );
});
