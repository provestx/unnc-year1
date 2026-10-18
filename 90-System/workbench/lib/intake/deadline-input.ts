export type DeadlineFields = { date: string; time: string; offset: string };
export const DEFAULT_DEADLINE_OFFSET = "+08:00";

// Numeric UTC offsets make the chosen timezone explicit. They do not silently
// apply the browser's timezone or daylight-saving rules to a material deadline.
export function deadlineFields(value: string | null): DeadlineFields {
  // Incomplete private edits must also participate in the draft fingerprint.
  // This form is never valid for a selected task's confirmation payload.
  const partial = value?.match(
    /^(\d{4}-\d{2}-\d{2})?\|([0-9:.]*)\|([+-]\d{2}:\d{2})$/,
  );
  if (partial)
    return { date: partial[1] ?? "", time: partial[2], offset: partial[3] };
  const match = value?.match(
    /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:\d{2})$/,
  );
  return match
    ? {
        date: match[1],
        time: match[2],
        offset: match[3] === "Z" ? "+00:00" : match[3],
      }
    : { date: "", time: "", offset: DEFAULT_DEADLINE_OFFSET };
}

export function deadlineValue(fields: DeadlineFields): string | null {
  if (!fields.date || !fields.time) return null;
  const time = fields.time.length === 5 ? fields.time + ":00" : fields.time;
  const value = `${fields.date}T${time}${fields.offset}`;
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?[+-]\d{2}:\d{2}$/.test(
      value,
    )
  )
    return null;
  const [year, month, day] = fields.date.split("-").map(Number);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  const [hours, minutes, seconds] = time.split(":").map(Number);
  if (
    year < 100 ||
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day ||
    hours > 23 ||
    minutes > 59 ||
    seconds >= 60
  )
    return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

export const deadlineOffsets = Array.from({ length: 105 }, (_, index) => {
  const minutes = index * 15 - 12 * 60;
  const absolute = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
});

export function deadlineEditValue(fields: DeadlineFields): string {
  return (
    deadlineValue(fields) ?? `${fields.date}|${fields.time}|${fields.offset}`
  );
}
