// New plans carry an ordered mark vector. Read explicit constraints on older
// plans too, including a typed edit to the instructions after analysis.
type Layout = {
  type: string;
  instructions: string;
  choice: boolean;
  marks: number;
  partMarks?: number[];
  optionCount?: number;
};
const counts: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};
const number = (s: string) => counts[s] ?? Number(s);
function constraints(s: Layout) {
  const text = (s.type + " " + s.instructions).normalize("NFKC").toLowerCase();
  const countText =
    text.match(
      /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s*[- ]?\s*(?:\d{1,3}[- ]marks?\s+)?(?:sub[- ]?(?:questions?|parts?)|parts?)\b/,
    )?.[1] ??
    text.match(
      /(\d{1,2}|[一二两三四五六七八九十])\s*(?:个|道)?\s*(?:小问|分问|小题|问(?!题))/,
    )?.[1];
  const count = countText ? number(countText) : undefined;
  const equal = text.match(
    /(?:\b(\d{1,3})[- ]marks?\s+(?:sub[- ]?(?:questions?|parts?)|parts?)\b|\b(\d{1,3})\s*marks?\s+each\b|每(?:个|道)?(?:小问|分问|小题|问)\s*(\d{1,3})\s*分)/,
  );
  if (equal && count && count <= 15)
    return {
      count,
      marks: Array(count).fill(
        Number(equal[1] ?? equal[2] ?? equal[3]),
      ) as number[],
    };
  // Bracketed awards, labelled awards and explicit lists. Avoid treating
  // dates, word limits, coordinates, or arbitrary prose as a mark allocation.
  const list =
    text.match(
      /(?:^|[^\d.])(\d{1,3}(?:\s*\+\s*\d{1,3}){1,14})(?![\d.])/,
    )?.[1] ??
    text.match(
      /(?:parts?|sub[- ]?questions?|marks?|worth|分值|分配|分别|两问|小问|小题|共\d+问)[\s:为]*(\d{1,3}(?:\s*(?:[,、/]|and|及|和)\s*\d{1,3}){1,14})\s*(?:marks?\b|分|$)/,
    )?.[1];
  if (list) return { count, marks: list.match(/\d+/g)!.map(Number) };
  const awards = [
    ...text.matchAll(
      /(?:\[(\d{1,3})\]|\((\d{1,3})\)|(?:^|[^\d.])(\d{1,3})\s*(?:marks?\b|分(?!钟)))/g,
    ),
  ].map((m) => Number(m[1] ?? m[2] ?? m[3]));
  if (awards.length > 1) {
    if (awards.length > 2 && awards[0] === s.marks) awards.shift();
    if (awards.length > 2 && awards.at(-1) === s.marks) awards.pop();
    return { count, marks: awards };
  }
  return { count, marks: undefined };
}
export function sectionParts(s: Layout) {
  return s.partMarks?.length ? s.partMarks : constraints(s).marks;
}
export function validLayout(s: Layout) {
  const { count, marks } = constraints(s);
  const parts = sectionParts(s);
  if (s.choice) return !parts && !count;
  if (
    s.optionCount !== undefined ||
    (count !== undefined && (count < 1 || count > 15 || count > s.marks))
  )
    return false;
  return (
    !parts ||
    (parts.length <= 15 &&
      parts.every((v) => Number.isInteger(v) && v > 0) &&
      parts.reduce((a, b) => a + b, 0) === s.marks &&
      (!count || parts.length === count) &&
      (!marks ||
        (parts.length === marks.length &&
          marks.every((v, i) => v === parts[i]))))
  );
}
export function matchesLayout(s: Layout, actual: number[], options: number) {
  if (
    !validLayout(s) ||
    s.choice !== options > 0 ||
    (s.optionCount !== undefined && options !== s.optionCount)
  )
    return false;
  const parts = sectionParts(s);
  const count = parts?.length ?? constraints(s).count;
  return (
    (count === undefined || actual.length === count) &&
    actual.reduce((a, b) => a + b, 0) === s.marks &&
    (!parts || parts.every((n, i) => n === actual[i]))
  );
}
