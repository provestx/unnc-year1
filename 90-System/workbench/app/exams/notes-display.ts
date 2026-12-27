import type { Batch, Chapter } from "../../lib/exams/contract";
import { unitName } from "./client";

// Keep the full first citation and all quotations and page numbers. A second
// filename line can otherwise push the review reminder onto a page of its own.
export function chapterDisplay(batch: Batch, chapter?: Chapter) {
  const seen = new Set<number>();
  const references = chapter?.concepts.map(({ refs }) =>
    refs.map(({ source, page, unit, excerpt }) => {
      const first = !seen.has(source);
      seen.add(source);
      const label =
        batch.sources.length === 1
          ? first
            ? batch.sources[0].title
            : "同一资料"
          : "资料 " +
            source +
            (first ? " · " + batch.sources[source - 1].title : "");
      return {
        id: "exam-source-" + source,
        first,
        label,
        location: unitName(unit, page),
        excerpt,
      };
    }),
  );
  const gaps = chapter?.gaps?.trim();
  const unknown = batch.plan?.unknown?.trim();
  const warnings: [string, string][] = [];
  // Keep separate caveats, including case-sensitive quantities, verbatim.
  if (gaps && gaps === unknown) warnings.push(["资料未说明，请先核实", gaps]);
  else {
    if (gaps) warnings.push(["缺少依据", gaps]);
    if (unknown) warnings.push(["待核实", unknown]);
  }
  return { references, warnings };
}
