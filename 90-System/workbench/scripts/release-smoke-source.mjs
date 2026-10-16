// The dedicated release account uploads this original sample through real APIs.
import { randomUUID } from "node:crypto";
const contractVersion = "unnc-stage2-v1";
// Reruns recover the exact original source after an interrupted response.
// Change upload together with the PDF bytes if the sample itself ever changes.
const smokeSourceOperations = Object.freeze({
  course: "4d37279a-315d-45b2-9532-2d6bc2facf45",
  upload: "03c2db6f-fcf2-42d2-9f3f-b481e7c50ed4",
});
// A real, original academic sample. The production parser reads these PDF text
// objects; no fixture rows, fabricated clean proof or other user's text is used.
export function smokeSourcePdf() {
  const lines = [
    "Opportunity cost and scarcity",
    "Scarcity means that available resources are limited relative to human wants.",
    "Choosing one use of a scarce resource prevents its use for another purpose.",
    "Opportunity cost is the value of the next best alternative that is forgone.",
    "It measures the benefit of the best rejected option, rather than every option.",
    "For example, an hour spent studying cannot also be spent working for a wage.",
    "The forgone wage can therefore be an opportunity cost of the study hour.",
  ];
  const stream = `BT /F1 12 Tf 40 760 Td ${lines.map((line, index) => `${index ? "0 -22 Td " : ""}(${line}) Tj`).join("\n")} ET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

export async function prepareSmokeSource({
  json,
  call,
  accountId,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const catalog = await json("/api/local/v2/courses");
  const course =
    catalog.courses?.find((item) => item.code === "RELEASESMOKE") ??
    (
      await json("/api/local/v2/courses", {
        contractVersion,
        operationId: smokeSourceOperations.course,
        name: "发布冒烟专用课程",
        code: "RELEASESMOKE",
        academicYear: "2026-2027",
        term: "other",
      })
    ).course;
  if (!course?.courseId)
    throw new Error("Smoke course creation did not read back");
  const form = new FormData();
  form.set("contractVersion", contractVersion);
  form.set("operationId", smokeSourceOperations.upload);
  form.set("filename", "release-smoke.pdf");
  form.set(
    "file",
    new Blob([smokeSourcePdf()], { type: "application/pdf" }),
    "release-smoke.pdf",
  );
  const uploaded = await call("/api/local/v2/intake/upload", form);
  if (!uploaded.ok)
    throw new Error(`Smoke source upload failed: HTTP ${uploaded.status}`);
  let state = await uploaded.json();
  for (
    let attempt = 0;
    attempt < 30 &&
    !state.failure &&
    !["unknown", "failed", "cancelled"].includes(state.modelJob?.state) &&
    (["staged", "validating", "parsing"].includes(state.state) ||
      (state.state === "awaiting_confirmation" &&
        !state.draft &&
        ["queued", "running"].includes(state.modelJob?.state)));
    attempt++
  ) {
    await wait(2000);
    state = await json(
      `/api/local/v2/intake/status?intakeId=${encodeURIComponent(state.intakeId)}`,
    );
  }
  if (state.receipt?.accountId !== accountId)
    throw new Error(
      "Smoke source parsing did not produce this account's verified upload",
    );
  if (
    state.failure ||
    ["unknown", "failed", "cancelled"].includes(state.modelJob?.state)
  )
    throw new Error("Smoke source real recognition did not complete");
  if (state.state === "committed" && state.receipt.materialVersionId) {
    const existing = await json(
      `/api/local/v2/materials/initial-questions?materialVersionId=${encodeURIComponent(state.receipt.materialVersionId)}`,
    );
    if (!existing?.questions?.length)
      throw new Error("Existing smoke source has no verified questions");
    return existing;
  }
  if (state.state !== "awaiting_confirmation")
    throw new Error("Smoke source parsing did not complete");
  // Production already queues recognition after parsing. Never start another
  // model operation while that request is running or its outcome is uncertain.
  if (!state.draft)
    throw new Error("Smoke source real recognition did not complete");
  const saved = await json("/api/local/v2/intake/confirm", {
    contractVersion,
    operationId: randomUUID(),
    intakeId: state.intakeId,
    expectedRevision: state.revision,
    draftRevision: state.draft.revision,
    classification: {
      ...state.draft.value.classification,
      courseId: course.courseId,
      academicYear: course.academicYear,
      term: course.term,
    },
    tasks: [],
  });
  if (!saved.saved || !saved.materialVersionId)
    throw new Error("Smoke source confirmation did not save");
  const set = await json(
    `/api/local/v2/materials/initial-questions?materialVersionId=${encodeURIComponent(saved.materialVersionId)}`,
  );
  if (!set?.questions?.length)
    throw new Error("Confirmed smoke source has no verified initial questions");
  return set;
}
