import type { UploadQueueItem } from "../stage2-contracts";

// Coverage reports parser/input facts only; blank pages may be intentional and
// provided screenshots do not prove that the model successfully read them.
export function intakeCoverageMessage(
  coverage: UploadQueueItem["coverage"],
  generateExercises = true,
): string | null {
  if (!coverage || generateExercises === false) return null;
  if (
    coverage.visualPagesProvided !== null &&
    coverage.visualPagesProvided < coverage.totalPages
  )
    return `只提供了前 ${coverage.visualPagesProvided} 页截图供识别；其余页面未提供截图，请在原件可用时查看。`;
  if (coverage.textLayerEmptyPages !== null && coverage.textLayerEmptyPages > 0)
    return `${coverage.textLayerEmptyPages} 页没有提取到文字，可能是空白页或图片页，请在原件可用时查看。`;
  return null;
}
