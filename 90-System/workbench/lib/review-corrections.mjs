export const correctionFields = [
  "verdict",
  "coreError",
  "substantive",
  "nextStem",
  "correctionNote",
];
export function correctReview(item, fix) {
  const bad = Object.keys(fix).filter((k) => !correctionFields.includes(k));
  if (bad.length) throw new Error("不允许更正的字段：" + bad.join("、"));
  if (fix.verdict && !["正确", "部分正确", "错误"].includes(fix.verdict))
    throw new Error("判定无效");
  if (!item.cloudOriginal)
    item.cloudOriginal = {
      verdict: item.verdict,
      next: item.next,
      substantive: item.substantive,
      coreError: item.coreError,
      nextStem: item.nextStem,
      nextQuestions: item.nextQuestions,
    };
  if (["nextStem", "verdict"].some((k) => Object.hasOwn(fix, k))) {
    delete item.nextQuestions;
    delete item.nextQuestionsSource;
  }
  Object.assign(item, fix);
  return item;
}
