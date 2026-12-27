import { examOriginal, pageStatus, scannedText } from "./ocr";
import { requestHash } from "../../lib/intake/primitives";
import { LearningError } from "../../lib/learning/domain";
import { IntakeError } from "../../lib/intake/errors";
import type { Batch, Inputs } from "../../lib/exams/contract";
import type { Page } from "./generate";
import { sourcePrefix } from "./citations";

export async function preview(
  db: D1Database,
  owner: string,
  course: string,
  id: string,
  page = 1,
) {
  const s = await examOriginal(db, owner, course, id);
  const p = s.pages[page - 1];
  if (!p) throw new IntakeError("INVALID_INPUT", 422);
  return {
    title: s.snapshot.title,
    page,
    unit: p.unit ?? s.snapshot.version.sourceUnit ?? "page",
    // This explicit single-page preview stays with the owner. Only collect()
    // limits the excerpts submitted to the model.
    text:
      !p.text.trim() && s.pdf
        ? ((await scannedText(db, s, [page])).get(page) ?? p.text)
        : p.text,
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
    function unavailable(issue: "missing" | "range" | "empty" | "scan"): never {
      throw new LearningError(
        "SOURCE_UNAVAILABLE",
        issue === "missing" ? 403 : 409,
        false,
        false,
        { reason: "file-" + issue + "-" + index },
      );
    }
    const frozen = pinned?.[index];
    const s = await examOriginal(
      db,
      owner,
      input.courseId,
      source.versionId,
      frozen?.scan?.archived,
    ).catch((err) => {
      if (
        (err instanceof IntakeError || err instanceof LearningError) &&
        err.code === "SOURCE_UNAVAILABLE"
      )
        unavailable("missing");
      throw err;
    });
    if (
      (source.to ?? source.from ?? 1) > s.pages.length ||
      (source.allPages && (source.from !== 1 || source.to !== s.pages.length))
    )
      unavailable("range");
    const range = s.pages.slice((source.from ?? 1) - 1, source.to);
    // Read existing packages against exactly their original page set. Later
    // scans, even of previously blank pages in this range, cannot alter it.
    const supplemental = new Set(frozen?.scan?.pages);
    if (!frozen && s.pdf && range.some((p) => !p.text.trim())) {
      const { index, pending, readable } = await pageStatus(
        db,
        s,
        source.from ?? 1,
        source.to ?? s.pages.length,
      );
      // Explicit page selections need full coverage or a separate choice to
      // skip unread pages. Blank fields still mean "use existing text".
      const explicit = source.from !== undefined || source.to !== undefined;
      if (explicit && !source.readableOnly && pending.length && readable)
        unavailable("scan");
      for (const p of range) {
        if (!p.text.trim() && index?.get(p.page)?.readable)
          supplemental.add(p.page);
      }
    }
    const present = range.filter(
      (p) => p.text.trim() || supplemental.has(p.page),
    );
    if (!present.length) unavailable("empty");
    const count = Math.min(
      present.length,
      Math.floor(limit / (source.allPages ? 200 : 250)),
    );
    // Spend short pages' unused allowance on longer ones, preserving
    // the source order and never increasing the per-file prompt budget.
    const chosenPages = Array.from(
      { length: count },
      (_, i) =>
        present[
          count === 1 ? 0 : Math.round((i * (present.length - 1)) / (count - 1))
        ],
    );
    const ids = chosenPages
      .map((p) => p.page)
      .filter((n) => supplemental.has(n));
    const textByPage = await scannedText(db, s, ids);
    if (ids.some((n) => !textByPage.get(n))) unavailable("missing");
    const scan = supplemental.size
      ? { pages: [...supplemental], archived: s.archived }
      : undefined;
    const digest = await requestHash({
      version: source.versionId,
      hash: s.snapshot.version.serverSha256,
      pages: s.pages,
      ...(scan ? { scan, text: ids.map((n) => textByPage.get(n)) } : {}),
    });
    if (frozen && frozen.digest !== digest) unavailable("missing");
    const chosen = chosenPages.map((p) => ({
      p,
      text: (textByPage.get(p.page) ?? p.text).trim().replace(/\s+/g, " "),
    }));
    let budget = limit,
      size = limit;
    for (const [i, len] of chosen
      .map((c) => c.text.length)
      .sort((a, b) => a - b)
      .entries()) {
      size = Math.floor(budget / (count - i));
      if (len >= size) break;
      budget -= len;
    }
    let partial = count < present.length;
    let used = 0;
    for (const { p, text } of chosen) {
      if (text.length > size) partial = true;
      const excerpt = sourcePrefix(text, size);
      if (!excerpt) continue;
      used++;
      pages.push({
        source: index + 1,
        role: source.role,
        page: p.page,
        unit: p.unit ?? s.snapshot.version.sourceUnit ?? "page",
        text: excerpt,
      });
    }
    if (!used) unavailable("empty");
    sources.push({
      title: s.snapshot.title,
      digest,
      ...(scan ? { scan } : {}),
      used,
      total: range.length,
      missing: range.length - present.length,
      partial,
    });
  }
  return { sources, pages };
}
