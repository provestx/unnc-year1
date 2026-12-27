// New review arrangements require a date. Existing tasks may still be
// moved to the undated list in the separate task editor.
export function reviewDateIssue(date: string, today: string) {
  const parsed = new Date(`${date}T00:00:00Z`);
  return !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(+parsed) ||
    parsed.toISOString().slice(0, 10) !== date ||
    date < today
    ? "请选择北京时间今天或之后的日期。"
    : "";
}
