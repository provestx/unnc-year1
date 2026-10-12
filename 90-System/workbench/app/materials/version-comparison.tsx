"use client";
import type { VersionSuggestion } from "../../lib/materials/candidates";

export function VersionComparison({
  candidates,
  onCompare,
}: {
  candidates: readonly VersionSuggestion[];
  onCompare: (id: string) => void;
}) {
  if (!candidates.length) return null;
  return (
    <section aria-label="课件版本对照">
      <p>发现相关课件，请核对版本。</p>
      <ul>
        {candidates.map((candidate) => (
          <li key={candidate.materialVersionId}>
            <span>
              {candidate.title} · {candidate.pageCount} 页 ·{" "}
              {candidate.kind === "exact_bytes"
                ? "相同文件候选"
                : "同名版本候选"}
            </span>
            <button
              type="button"
              onClick={() => onCompare(candidate.materialVersionId)}
            >
              查看对照
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
