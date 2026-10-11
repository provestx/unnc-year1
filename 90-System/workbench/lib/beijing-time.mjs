// Beijing-time helpers shared by the cloud Worker, the local workbench and
// grading, so "today", the 7-day window and overdue checks cannot drift apart.
const DAY_PARTS = {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
};
/** @param {Date} [d] @returns {string} YYYY-MM-DD in Asia/Shanghai */
export function chinaDate(d = new Date()) {
  try {
    const s = new Intl.DateTimeFormat("sv-SE", DAY_PARTS).format(d);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  } catch {}
  return new Intl.DateTimeFormat("en-CA", DAY_PARTS).format(d);
}
/** AGENTS.md: "7 天内" is today through today+6 (Beijing dates). */
export function weekWindow(now = new Date()) {
  const today = chinaDate(now);
  return {
    today,
    end: chinaDate(
      new Date(Date.parse(today + "T12:00:00+08:00") + 6 * 86400000),
    ),
  };
}
/** A date-only due is overdue after its day ends; a timed due after its minute. */
export function isOverdue(due, now = new Date()) {
  if (!due) return false;
  if (due.length === 10) return due < chinaDate(now);
  return (
    new Date(due.replace(" ", "T") + ":00+08:00").getTime() < now.getTime()
  );
}
/**
 * @param {{completed?: boolean, due?: string | null}} task
 * @param {{today: string, end: string}} window
 */
export function taskTiming(task, { today, end }, now = new Date()) {
  const day = task.due ? task.due.slice(0, 10) : "";
  return {
    overdue: !task.completed && isOverdue(task.due, now),
    withinWeek: !task.completed && !!day && day >= today && day <= end,
  };
}
