// Presentation only: stored offset timestamps stay intact; unzoned legacy
// task times and datetime-local edits follow the existing Beijing contract.
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const localTime = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/;
const offsetTime =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const formatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function validDay(value) {
  const day = new Date(value + "T00:00:00Z");
  return Number.isFinite(+day) && day.toISOString().slice(0, 10) === value;
}
export function taskDuePresentation(value) {
  if (typeof value !== "string" || !value || !validDay(value.slice(0, 10)))
    return null;
  if (dateOnly.test(value))
    return {
      date: value,
      month: value.slice(0, 7),
      time: "",
      input: value,
      allDay: true,
      display: value + " 全天",
      sortKey: value,
    };
  const iso = localTime.test(value)
    ? value.replace(" ", "T") + ":00+08:00"
    : offsetTime.test(value)
      ? value
      : null;
  if (!iso) return null;
  const instant = new Date(iso);
  if (!Number.isFinite(+instant)) return null;
  const parts = Object.fromEntries(
    formatter
      .formatToParts(instant)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  const date = `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`;
  const minute = `${parts.hour}:${parts.minute}`;
  const fractionDigits = iso
    .match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/)?.[1]
    .replace(/0+$/, "");
  const fraction = fractionDigits ? "." + fractionDigits : "";
  const time =
    parts.second !== "00" || fraction
      ? `${minute}:${parts.second}${fraction}`
      : minute;
  return {
    date,
    month: date.slice(0, 7),
    time,
    input: date + "T" + minute,
    allDay: false,
    display: date + " " + time,
    sortKey: date + "T" + time,
  };
}
export function taskDateKind(value) {
  return !value ? "none" : dateOnly.test(value) ? "date" : "time";
}
export function taskDateInput(value) {
  return taskDuePresentation(value)?.input ?? "";
}
export function taskDateFromEditor(value, kind, original) {
  // An untouched minute editor must not rewrite an ISO instant or discard its
  // seconds/fraction; submit excludes this exact original value from its patch.
  if (kind === taskDateKind(original) && value === taskDateInput(original))
    return original ?? null;
  if (kind === "none") return null;
  if (kind === "date") return value.slice(0, 10);
  if (kind !== "time") throw new Error("日期类型无效");
  if (!localTime.test(value)) throw new Error("请填写北京时间日期与具体时间");
  return value.replace("T", " ");
}
