// Date helpers and historical snapshot relation mapping; no external requests.
export const fields = [
  "title",
  "due",
  "start",
  "courseIds",
  "completed",
  "type",
  "optional",
];
export const notionId = (v = "") =>
  String(v)
    .replaceAll("-", "")
    .toLowerCase()
    .match(/[a-f0-9]{32}/)?.[0] || "";
export const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function localDate(value) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value.replace(" ", "T"));
  if (isNaN(+d)) return null;
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}
export function validDate(value) {
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(value)
  )
    throw new Error("日期须为北京时间日期或日期与时间");
  const iso =
    value.length === 10
      ? value + "T00:00:00+08:00"
      : value.replace(" ", "T") + ":00+08:00";
  if (
    isNaN(Date.parse(iso)) ||
    localDate(iso) !== (value.length === 10 ? value + " 00:00" : value)
  )
    throw new Error("日期无效");
  return value;
}
export const apiDate = (v) =>
  v ? (v.length === 10 ? v : v.replace(" ", "T") + ":00+08:00") : null;
export function relationIds(row) {
  let ids = row.courseIds ?? row.courseRelation ?? row["课程"];
  if (typeof ids === "string") {
    try {
      ids = JSON.parse(ids);
    } catch {
      ids = [];
    }
  }
  return Array.isArray(ids)
    ? ids
        .map((v) => notionId(typeof v === "object" ? v.id : v))
        .filter(Boolean)
        .sort()
    : [];
}
export function courseFor(ids, courses) {
  return courses
    .filter((c) => ids.includes(notionId(c.notion || "")))
    .map((c) => c.id);
}
