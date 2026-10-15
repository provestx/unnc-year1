import { sha256, uuid } from "../stage2-contracts";
import { IntakeError } from "../intake/errors";

export type VersionSummary = {
  materialVersionId: string;
  courseId: string;
  serverSha256: string;
  title: string;
  pageCount: number;
};
export type VersionSuggestion = Pick<
  VersionSummary,
  "materialVersionId" | "title" | "pageCount"
> & {
  kind: "exact_bytes" | "compare_revision";
  grantsReadAccess: false;
  requiresServerVerification: true;
};
const title = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
// Server-owned metadata input only. This helper produces comparison suggestions,
// never a merge, receipt, qualification or content read. The caller must limit
// candidates to metadata the current account is allowed to see.
export function suggestVersionCandidates(
  subject: Omit<VersionSummary, "materialVersionId" | "pageCount">,
  candidates: readonly VersionSummary[],
): readonly VersionSuggestion[] {
  if (
    !uuid.safeParse(subject.courseId).success ||
    !sha256.safeParse(subject.serverSha256).success ||
    typeof subject.title !== "string" ||
    subject.title.length > 200 ||
    candidates.length > 100
  )
    throw new IntakeError("INVALID_INPUT");
  const seen = new Set<string>();
  const suggestions: VersionSuggestion[] = [];
  for (const candidate of candidates) {
    if (
      !uuid.safeParse(candidate.materialVersionId).success ||
      !uuid.safeParse(candidate.courseId).success ||
      !sha256.safeParse(candidate.serverSha256).success ||
      typeof candidate.title !== "string" ||
      candidate.title.length > 200 ||
      !Number.isInteger(candidate.pageCount) ||
      candidate.pageCount < 1 ||
      candidate.pageCount > 2000 ||
      seen.has(candidate.materialVersionId)
    )
      throw new IntakeError("INVALID_INPUT");
    seen.add(candidate.materialVersionId);
    if (candidate.courseId !== subject.courseId) continue;
    const exact = candidate.serverSha256 === subject.serverSha256;
    if (
      !exact &&
      (!title(subject.title) || title(subject.title) !== title(candidate.title))
    )
      continue;
    suggestions.push({
      materialVersionId: candidate.materialVersionId,
      title: candidate.title,
      pageCount: candidate.pageCount,
      kind: exact ? "exact_bytes" : "compare_revision",
      grantsReadAccess: false,
      requiresServerVerification: true,
    });
  }
  return suggestions.sort(
    (a, b) =>
      Number(a.kind !== "exact_bytes") - Number(b.kind !== "exact_bytes"),
  );
}
