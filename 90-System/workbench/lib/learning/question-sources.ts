import type { SourceUnit } from "../stage2-contracts";

export type QuestionSourceRef = {
  page: number;
  unit?: SourceUnit;
};

const unitRank: Record<string, number> = {
  page: 0,
  slide: 1,
  image: 2,
  document: 3,
};

function sourceUnit(source: QuestionSourceRef): SourceUnit | "page" {
  return source.unit ?? "page";
}

function sourceKey(source: QuestionSourceRef) {
  return `${sourceUnit(source)}:${source.page}`;
}

export function uniqueQuestionSources(
  sources: readonly QuestionSourceRef[],
): QuestionSourceRef[] {
  const seen = new Set<string>();
  const unique: QuestionSourceRef[] = [];
  for (const source of sources) {
    const key = sourceKey(source);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(source);
  }
  unique.sort((left, right) => {
    const unitDiff =
      (unitRank[sourceUnit(left)] ?? 9) - (unitRank[sourceUnit(right)] ?? 9);
    return unitDiff || left.page - right.page;
  });
  return unique;
}

export function formatQuestionSource(source: QuestionSourceRef): string {
  if (source.unit === "slide") return `第 ${source.page} 张幻灯片`;
  if (source.unit === "document") return `文档单位 ${source.page}（非页码）`;
  if (source.unit === "image") return `第 ${source.page} 张图片`;
  if (source.unit === "page" || !source.unit) return `第 ${source.page} 页`;
  return `来源位置 ${source.page}`;
}

export function formatQuestionSourceList(
  sources: readonly QuestionSourceRef[],
): string {
  return uniqueQuestionSources(sources).map(formatQuestionSource).join("、");
}

export function uniqueSourcePages(
  sources: readonly QuestionSourceRef[],
): number[] {
  return [
    ...new Set(
      sources
        .filter((source) => source.unit === "page" || !source.unit)
        .map((source) => source.page),
    ),
  ].sort((left, right) => left - right);
}
