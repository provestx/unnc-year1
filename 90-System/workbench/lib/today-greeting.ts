export type GreetingPeriod =
  | "predawn"
  | "morning"
  | "forenoon"
  | "noon"
  | "afternoon"
  | "dusk"
  | "evening"
  | "night";

export type GreetingIdentity = {
  id?: unknown;
  username?: unknown;
  usernameDisplay?: unknown;
};

type GreetingLines = {
  named: readonly string[];
  nameless: readonly string[];
};

/** Half-open local-hour ranges. The last bound is 24. */
export const GREETING_PERIOD_BOUNDS: readonly {
  id: GreetingPeriod;
  startHour: number;
  endHour: number;
}[] = [
  { id: "predawn", startHour: 0, endHour: 5 },
  { id: "morning", startHour: 5, endHour: 9 },
  { id: "forenoon", startHour: 9, endHour: 11 },
  { id: "noon", startHour: 11, endHour: 13 },
  { id: "afternoon", startHour: 13, endHour: 17 },
  { id: "dusk", startHour: 17, endHour: 19 },
  { id: "evening", startHour: 19, endHour: 23 },
  { id: "night", startHour: 23, endHour: 24 },
];

export const GREETING_LINES: Record<GreetingPeriod, GreetingLines> = {
  predawn: {
    named: [
      "现在是深夜了，{name}。",
      "{name}，凌晨还很安静。",
      "夜还没散，{name}。",
    ],
    nameless: ["现在是深夜了。", "凌晨还很安静。", "夜还没散。"],
  },
  morning: {
    named: ["{name}，在早上遇到你了！", "早上好，{name}。", "{name}，天亮了。"],
    nameless: ["在早上遇到你了。", "早上好。", "天亮了。"],
  },
  forenoon: {
    named: [
      "上午好，{name}。",
      "{name}，上午过得还好吗。",
      "这个上午见到你了，{name}。",
    ],
    nameless: ["上午好。", "上午过得还好吗。", "这个上午见到你了。"],
  },
  noon: {
    named: ["吃午饭了吗，{name}。", "{name}，中午好。", "日正当中，{name}。"],
    nameless: ["吃午饭了吗。", "中午好。", "日正当中。"],
  },
  afternoon: {
    named: [
      "下午好，{name}。",
      "{name}，下午还顺利吗。",
      "这个下午见到你了，{name}。",
    ],
    nameless: ["下午好。", "下午还顺利吗。", "这个下午见到你了。"],
  },
  dusk: {
    named: [
      "傍晚好，{name}。",
      "{name}，天快暗了。",
      "这个傍晚遇到你了，{name}。",
    ],
    nameless: ["傍晚好。", "天快暗了。", "这个傍晚遇到你了。"],
  },
  evening: {
    named: [
      "晚上好，{name}。",
      "{name}，晚上还好吗。",
      "这个晚上见到你了，{name}。",
    ],
    nameless: ["晚上好。", "晚上还好吗。", "这个晚上见到你了。"],
  },
  night: {
    named: ["现在是深夜了，{name}。", "{name}，夜很静。", "夜深了，{name}。"],
    nameless: ["现在是深夜了。", "夜很静。", "夜深了。"],
  },
};

function looksLikeEmail(value: string) {
  return /@/.test(value) && !/\s/.test(value);
}

function cleanName(value: unknown) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name) return null;
  if (name === "undefined" || name === "null") return null;
  if (looksLikeEmail(name)) return null;
  return name;
}

export function resolveGreetingName(
  identity: GreetingIdentity | null | undefined,
) {
  return cleanName(identity?.usernameDisplay) ?? cleanName(identity?.username);
}

export function greetingPeriodForHour(hour: number): GreetingPeriod {
  const localHour = Math.floor(hour);
  for (const bound of GREETING_PERIOD_BOUNDS) {
    if (localHour >= bound.startHour && localHour < bound.endHour)
      return bound.id;
  }
  return "night";
}

export function localDateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function fnv1a(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pickLine(
  lines: readonly string[],
  dateKey: string,
  period: GreetingPeriod,
  userKey: string,
) {
  return lines[fnv1a(`${dateKey}|${period}|${userKey}`) % lines.length]!;
}

function fillName(line: string, name: string) {
  return line.replaceAll("{name}", name);
}

export function greetingForLocalTime(
  date: Date,
  name: string | null | undefined,
  userKey = "",
) {
  const period = greetingPeriodForHour(date.getHours());
  const lines = GREETING_LINES[period];
  const resolved = cleanName(name);
  const key = userKey.trim() || resolved || "";
  if (resolved)
    return fillName(
      pickLine(lines.named, localDateKey(date), period, key),
      resolved,
    );
  return pickLine(lines.nameless, localDateKey(date), period, key);
}
