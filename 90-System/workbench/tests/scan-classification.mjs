import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("scan classification restores only same-page OCR typography, and removes unsupported claims without losing the scan", async (t) => {
  const { validateScanDraft: validate } = await stage2Api(t, {
    additionalExports:
      'export {validateScanDraft} from "./cloud/intake/scan-draft.ts";',
  });
  const input = {
    intakeId: crypto.randomUUID(),
    courses: [],
    document: {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 104,
      visualPageCount: 8,
    },
    extractedPages: [5, 6].map((page) => ({ page, unit: "page", text: "" })),
    visualBatch: { parentOperationId: crypto.randomUUID(), index: 2 },
  };
  const source = "示例：自 然\n风光（夏） +15 km";
  const raw = {
    visualPages: [
      { page: 5, unit: "page", text: source },
      { page: 6, unit: "page", text: "另一页" },
    ],
    draft: {
      schemaVersion: "unnc-stage2-v1",
      classification: {
        courseId: null,
        academicYear: null,
        term: null,
        officialWeek: null,
        materialType: "lecture",
        title: "Proposed",
        confidence: "high",
        evidence: [{ page: 5, unit: "page", excerpt: "示例:自然风光(夏)" }],
      },
      tasks: [],
      warnings: [],
      recallQuestions: [
        {
          prompt: "Which season?",
          sources: [{ page: 5, unit: "page", excerpt: "夏" }],
        },
      ],
    },
  };
  const quote = raw.draft.classification.evidence[0];
  const restored = await validate(raw, input);
  assert.equal(
    restored.draft.classification.evidence[0].excerpt,
    "示例：自 然\n风光（夏）",
  );
  assert.equal(quote.excerpt, "示例:自然风光(夏)");
  assert.deepEqual(await validate(restored, input), restored);
  for (const excerpt of [
    "另一页",
    "示例:自然风光(夏) -15 km",
    "示例:自然风光(夏) +16 km",
    "invented",
  ]) {
    quote.excerpt = excerpt;
    const checked = await validate(raw, input);
    assert.deepEqual(checked.visualPages, raw.visualPages);
    assert.equal(checked.draft.classification.confidence, "low");
    assert.notEqual(checked.draft.classification.title, "Proposed");
    assert.deepEqual(checked.draft.classification.evidence, []);
    assert.equal(checked.draft.recallQuestions.length, 1);
    assert.ok(checked.draft.warnings.some((w) => w.includes("分类依据")));
    assert.deepEqual(await validate(checked, input), checked);
  }
  for (const bad of [
    { courseSuggestion: null },
    { courseSuggestion: "unverified" },
    { materialType: "unlisted" },
    { title: "" },
  ]) {
    const copy = structuredClone(raw);
    Object.assign(copy.draft.classification, bad);
    const checked = await validate(copy, input);
    assert.equal(checked.draft.classification.courseId, null);
    assert.equal(checked.draft.classification.courseSuggestion, undefined);
    assert.equal(checked.draft.classification.confidence, "low");
    assert.ok(checked.draft.warnings.some((w) => w.includes("分类信息")));
    assert.deepEqual(checked.visualPages, raw.visualPages);
    assert.equal(checked.draft.recallQuestions.length, 1);
  }
  for (const change of [
    (r) => (r.draft.classification.evidence[0].page = 7),
    (r) =>
      r.draft.classification.evidence.push({
        page: 7,
        unit: "page",
        excerpt: "x",
      }),
    (r) => (r.draft.classification.evidence[0].unit = "slide"),
    (r) => {
      r.draft.tasks = null;
      r.draft.warnings = null;
      r.draft.classification = null;
    },
  ]) {
    const copy = structuredClone(raw);
    change(copy);
    const kept = await validate(copy, input);
    assert.deepEqual(kept.visualPages, raw.visualPages);
    assert.deepEqual(kept.draft.classification.evidence, []);
    assert.equal(kept.draft.classification.confidence, "low");
    assert.deepEqual(await validate(kept, input), kept);
  }
  const rejected = (e) => e.code === "UNSAFE_OUTPUT";
  for (const change of [
    (r) => (r.visualPages[0].text = "<script>test</script>"),
    (r) =>
      (r.draft.classification.evidence[0].excerpt = "<script>test</script>"),
    (r) => (r.draft.schemaVersion = "other"),
    (r) => (r.visualPages[0].page = 7),
    (r) => (r.visualPages[0].unit = "slide"),
    (r) => r.visualPages.reverse(),
  ]) {
    const copy = structuredClone(raw);
    change(copy);
    await assert.rejects(validate(copy, input), rejected);
  }
  await assert.rejects(
    validate(raw, { ...input, archivedOcrRevisionId: crypto.randomUUID() }),
    rejected,
  );
  const text = structuredClone(input);
  text.extractedPages[0].text = source;
  await assert.rejects(validate(raw, text), rejected);
  raw.draft.recallQuestions[0].sources[0].excerpt = "invented";
  assert.equal((await validate(raw, input)).draft.recallQuestions, undefined);
});

test("plain OCR keeps literal punctuation and empty pages but rejects ambiguous page mapping", async (t) => {
  const { parsePlainScan, validateTranscription } = await stage2Api(t, {
    additionalExports:
      'export {parsePlainScan} from "./cloud/model-response.ts";export {validateTranscription} from "./cloud/intake/scan-draft.ts";',
  });
  const input = {
    intakeId: crypto.randomUUID(),
    courses: [],
    document: {
      mediaType: "application/pdf", sourceUnit: "page", unitCount: 104, visualPageCount: 8,
    },
    extractedPages: [9, 10].map((page) => ({ page, unit: "page", text: "" })),
    visualBatch: { parentOperationId: crypto.randomUUID(), index: 4 },
  };
  const decode = async (raw) => validateTranscription(parsePlainScan(raw), input);
  const text = '原文 "quoted" \\unescaped\n{"x": "a"b"}';
  const result = await decode(`[PAGE 9]\r\n${text}\r\n[PAGE 10]`);
  assert.deepEqual(result.visualPages.map(p => p.text), [text, ""]);
  for (const raw of [
    "unmarked", "preamble\n[PAGE 9]\n[PAGE 10]", "[PAGE 9]",
    "[PAGE 9]\n[PAGE 9]", "[PAGE 10]\n[PAGE 9]",
    "[PAGE 9]\n[PAGE 10]\n[PAGE 11]", "[PAGE 9]\n<script>x</script>\n[PAGE 10]",
  ]) await assert.rejects(decode(raw), (e) => e.code === "UNSAFE_OUTPUT");
});

test("a single image retains verified text without importing unsupported suggestions", async (t) => {
  const { validateScanDraft: validate } = await stage2Api(t, {
    additionalExports:
      'export {validateScanDraft} from "./cloud/intake/scan-draft.ts";',
  });
  const input = {
    intakeId: crypto.randomUUID(),
    courses: [],
    document: { mediaType: "image/png", sourceUnit: "image", unitCount: 1 },
    extractedPages: [{ page: 1, unit: "image", text: "" }],
  };
  const raw = {
    visualPages: [{ page: 1, unit: "image", text: "Synthetic textbook" }],
    draft: {
      schemaVersion: "unnc-stage2-v1",
      classification: null,
      tasks: null,
    },
  };
  const kept = await validate(raw, input);
  assert.deepEqual(kept.visualPages, raw.visualPages);
  assert.equal(kept.draft.classification.confidence, "low");
  assert.equal(kept.draft.classification.courseId, null);
  assert.deepEqual(kept.draft.tasks, []);
  assert.deepEqual(await validate(kept, input), kept);
  for (const patch of [
    { page: 2 },
    { unit: "page" },
    { text: "<script>unsafe</script>" },
  ]) {
    await assert.rejects(
      validate(
        {
          ...raw,
          visualPages: [{ ...raw.visualPages[0], ...patch }],
        },
        input,
      ),
      { code: "UNSAFE_OUTPUT" },
    );
  }
  await assert.rejects(
    validate(raw, { ...input, archivedOcrRevisionId: crypto.randomUUID() }),
    { code: "UNSAFE_OUTPUT" },
  );
});
