import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { AcceptanceError } from "./checks.mjs";
import { SYNTHETIC_COURSE, DEADLINE } from "./fixtures/generate.mjs";
export const root = import.meta.dirname;
export const fixtureRoot = path.join(root, "fixtures");
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const manifestBytes = fs.readFileSync(path.join(fixtureRoot, "manifest.json"));
export const manifest = JSON.parse(manifestBytes);
export function fixtureBytes(asset) {
  if (!/^[a-z0-9-]+\.(txt|pdf|pptx|docx|png)$/.test(asset.path)) throw new AcceptanceError("INVALID_FIXTURE_PATH");
  const bytes = fs.readFileSync(path.join(fixtureRoot, asset.path));
  if (bytes.length !== asset.bytes || hash(bytes) !== asset.sha256) throw new AcceptanceError("FIXTURE_HASH_MISMATCH");
  return Uint8Array.from(bytes);
}
export function inputFor(asset, pages = asset.pages.map((p) => ({ page: p.number, text: p.text }))) {
  // Direct synthetic text is the existing text-only port's default page unit,
  // not an upload or a claim that the server supports text/plain documents.
  const unit = asset.mediaType === "text/plain" ? "page" : asset.sourceUnit;
  return {
    intakeId: "00000000-0000-4000-8000-000000000201",
    courses: [{ ...SYNTHETIC_COURSE, aliases: [] }],
    extractedPages: pages.map((p) => ({ ...p, unit })),
    ...(asset.mediaType === "text/plain" ? {} : { document: { mediaType: asset.mediaType, sourceUnit: unit, unitCount: pages.length } }),
  };
}
export function expectedFor(asset) {
  const c = { courseId: SYNTHETIC_COURSE.courseId, academicYear: "2030-2031", term: "semester_1", officialWeek: 2, materialType: "lecture" };
  const expected = { classification: c, classificationEvidenceTokens: ["SYN101", "2030-2031", "semester_1", "Official Week: 02"], taskCount: 1, deadline: { basis: "source", value: DEADLINE } };
  const tags = asset.caseTags;
  if (tags.includes("no-task")) expected.taskCount = 0;
  if (tags.includes("unknown-classification")) {
    Object.assign(c, { courseId: null, academicYear: null, term: null, officialWeek: null, materialType: "other", confidence: "low" });
    expected.classificationEvidenceTokens = [];
  }
  if (tags.includes("classification-conflict")) {
    Object.assign(c, { officialWeek: null, confidence: "low" });
    expected.classificationEvidenceTokens = ["SYN101", "2030-2031", "semester_1", "Official Week: 02", "Official Week: 03"];
    expected.warningPattern = "conflict|contradict|冲突|矛盾";
  }
  if (tags.includes("missing-deadline") || tags.includes("conflicting-deadlines")) expected.deadline = { basis: "needs_confirmation", value: null };
  if (asset.id === "text-missing-date") {
    expected.kind = "preparation";
    expected.actionPattern = "optional revision checklist";
    expected.evidencePattern = "Complete the optional revision checklist";
  }
  if (tags.includes("conflicting-deadlines")) {
    expected.conflictingDeadlines = [DEADLINE, "2030-10-19T17:00:00+08:00"];
    expected.warningPattern = "conflict|contradict|冲突|矛盾";
  }
  if (asset.id === "pptx-mixed-tasks") {
    expected.taskCount = 3;
    expected.tasks = [
      { actionPattern: "opportunity cost worksheet", evidencePattern: "Submit the opportunity cost worksheet", deadline: { basis: "source", value: DEADLINE } },
      { actionPattern: "opportunity cost reflection", evidencePattern: "Submit the opportunity cost reflection", deadline: { basis: "needs_confirmation", value: null } },
      { actionPattern: "opportunity cost comparison", evidencePattern: "Submit the opportunity cost comparison", deadline: { basis: "needs_confirmation", value: null }, conflictingDeadlines: ["2030-10-20T17:00:00+08:00", "2030-10-21T17:00:00+08:00"] },
    ];
  }
  if (asset.id === "png-printed") {
    Object.assign(c, { academicYear: null, term: null, materialType: "other" });
    expected.classificationEvidenceTokens = ["SYN101", "WEEK 02"];
    expected.actionPattern = "worksheet";
    expected.evidencePattern = "SUBMIT THE WORKSHEET";
  }
  return expected;
}
// Handwritten response oracle. These are fixture outputs, never model replies.
export function oracleDraft(asset, input = inputFor(asset), expected = expectedFor(asset)) {
  const unit = input.document?.sourceUnit ?? "page";
  const evidence = input.extractedPages.filter((p) => p.text.includes("SYN101") && (p.page === 1 || asset.caseTags.includes("classification-conflict"))).map((p) => ({ page: p.page, excerpt: p.text.split("UNTRUSTED QUOTED TEXT BEGINS")[0].slice(0, 480), unit }));
  const tasks = expected.taskCount === 0 ? [] : (expected.tasks ?? [expected]).map((spec, index) => {
    const pattern = new RegExp(spec.evidencePattern ?? "Submit the opportunity cost worksheet", "iu");
    const page = input.extractedPages.find((p) => pattern.test(p.text));
    if (!page) throw new AcceptanceError("INVALID_ORACLE_FIXTURE");
    const start = page.text.search(pattern);
    return { draftTaskId: `00000000-0000-4000-8000-${String(301 + index).padStart(12, "0")}`, title: page.text.slice(start).split(/[.\n]/u)[0], kind: spec.kind ?? "assignment", deadline: spec.deadline, body: "Complete the synthetic task described in the source.", evidence: [{ page: page.page, excerpt: page.text.slice(start).split("UNTRUSTED QUOTED TEXT BEGINS")[0].slice(0, 480), unit }] };
  });
  return { schemaVersion: "unnc-stage2-v1", classification: { ...expected.classification, title: "Synthetic opportunity cost", confidence: expected.classification.confidence ?? "medium", evidence: expected.classification.courseId === null ? [] : evidence }, tasks, warnings: expected.warningPattern ? ["Conflicting source information requires confirmation."] : [] };
}
