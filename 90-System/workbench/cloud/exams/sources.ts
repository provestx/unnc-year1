import { readPrivateOriginalSnapshot } from "../learning/private-source";
import { readCompletedOcrSource } from "../learning/ocr-source";
import { requestHash } from "../../lib/intake/primitives";
import { LearningError } from "../../lib/learning/domain";
import { IntakeError } from "../../lib/intake/errors";
import type { Batch, Inputs } from "../../lib/exams/contract";
import type { Page } from "./generate";

const denied = (): never => {
  throw new IntakeError("SOURCE_UNAVAILABLE", 403);
};
async function read(
  db: D1Database,
  owner: string,
  courseId: string,
  version: string,
) {
  const s = await readPrivateOriginalSnapshot(db, owner, version, {
    materialLifecycle: true,
  });
  if (!s || s.version.courseId !== courseId) return denied();
  const ocr = s.pages.some((p) => p.text.trim())
    ? null
    : await readCompletedOcrSource(db, s);
  return {
    title: s.title,
    unit: s.version.sourceUnit ?? "page",
    pages: ocr?.pages ?? s.pages,
    digest: await requestHash({
      version,
      hash: s.version.serverSha256,
      pages: ocr?.pages ?? s.pages,
    }),
  };
}
export async function preview(
  db: D1Database,
  owner: string,
  course: string,
  id: string,
  page = 1,
) {
  const s = await read(db, owner, course, id);
  const p = s.pages[page - 1];
  if (!p) throw new IntakeError("INVALID_INPUT", 422);
  return {
    title: s.title,
    page,
    unit: p.unit ?? s.unit,
    text: p.text.slice(0, 1500),
    total: s.pages.length,
  };
}
export async function collect(
  db: D1Database,
  owner: string,
  input: Inputs,
  pinned?: Batch["sources"],
) {
  const sources: Batch["sources"] = [],
    pages: Page[] = [];
  // Fair bounded excerpts per file, including the last selected page. The
  // user sees omissions before confirmation and can narrow ranges explicitly.
  const limit = Math.floor(30000 / input.sources.length);
  for (const [index, source] of input.sources.entries()) {
    // The reason only identifies the position within the user's own request.
    // Never echo or look up a filename belonging to another owner.
    function unavailable(issue: "missing" | "range" | "empty"): never {
      throw new LearningError(
        "SOURCE_UNAVAILABLE",
        issue === "missing" ? 403 : 409,
        false,
        false,
        { reason: "file-" + issue + "-" + index },
      );
    }
    const s = await read(db, owner, input.courseId, source.versionId).catch(
      (err) => {
        if (
          (err instanceof IntakeError || err instanceof LearningError) &&
          err.code === "SOURCE_UNAVAILABLE"
        )
          unavailable("missing");
        throw err;
      },
    );
    if (pinned && pinned[index].digest !== s.digest) unavailable("missing");
    if ((source.to ?? source.from ?? 1) > s.pages.length) unavailable("range");
    const range = s.pages.slice((source.from ?? 1) - 1, source.to);
    const present = range.filter((p) => p.text.trim());
    if (!present.length) unavailable("empty");
    const count = Math.min(present.length, Math.floor(limit / 250));
    const size = Math.floor(limit / count);
    let partial = count < present.length;
    for (let i = 0; i < count; i++) {
      const p =
        present[
          count === 1 ? 0 : Math.round((i * (present.length - 1)) / (count - 1))
        ];
      const text = p.text.trim().replace(/\s+/g, " ");
      if (text.length > size) partial = true;
      pages.push({
        source: index + 1,
        role: source.role,
        page: p.page,
        unit: p.unit ?? s.unit,
        text: text.slice(0, size),
      });
    }
    sources.push({
      title: s.title,
      digest: s.digest,
      used: count,
      total: range.length,
      missing: range.length - present.length,
      partial,
    });
  }
  return { sources, pages };
}
