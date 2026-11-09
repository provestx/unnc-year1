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
      "{name}，凌晨的PB也很安静。",
      "夜还没散，{name}。",
      "宿舍已经安静了，{name}。",
      "宁波夜里有点凉，{name}。",
      "{name}，今晚先歇一歇吧。",
      "这会儿图书馆的黑豆袋没人抢，{name}。",
    ],
    nameless: [
      "现在是深夜了。",
      "凌晨的PB也很安静。",
      "夜还没散。",
      "宿舍已经安静了。",
      "宁波夜里有点凉。",
      "今晚先歇一歇吧。",
      "这会儿图书馆的黑豆袋没人抢。",
    ],
  },
  morning: {
    named: [
      "{name}，在早上遇到你了！",
      "{name}，要赶早九吗？",
      "{name}，天亮了。",
      "早九不用急，{name}。",
      "早饭吃了吗，{name}？",
      "宁波早晨有点湿，{name}。",
      "Trent楼也刚醒，{name}。",
    ],
    nameless: [
      "在早上遇到你了！",
      "要赶早九吗？",
      "天亮了。",
      "早九不用急。",
      "早饭吃了吗？",
      "宁波早晨有点湿。",
      "Trent楼也刚醒。",
    ],
  },
  forenoon: {
    named: [
      "{name}，上午过得还好吗？",
      "这个上午见到你了，{name}。",
      "图书馆很安静，{name}。",
      "宁诺湖边风很轻，{name}。",
      "Moodle 不急，{name}。",
      "钟楼阳光过来了，{name}。",
    ],
    nameless: [
      "上午过得还好吗？",
      "这个上午见到你了。",
      "图书馆很安静。",
      "宁诺湖边风很轻。",
      "Moodle 不急。",
      "钟楼阳光过来了。",
    ],
  },
  noon: {
    named: [
      "吃午饭了吗，{name}？",
      "日正当中，{name}。",
      "食堂人有点多，{name}。",
      "{name}，慢慢吃就好。",
      "湖边歇一会儿，{name}。",
      "宁波中午有点晒，{name}。",
    ],
    nameless: [
      "吃午饭了吗？",
      "日正当中。",
      "食堂人有点多。",
      "慢慢吃就好。",
      "湖边歇一会儿。",
      "宁波中午有点晒。",
    ],
  },
  afternoon: {
    named: [
      "{name}，下午还顺利吗？",
      "这个下午见到你了，{name}。",
      "{name}，学累了湖边走走也好。",
      "钢琴楼下午很亮，{name}。",
      "图书馆也安静，{name}。",
    ],
    nameless: [
      "下午还顺利吗？",
      "这个下午见到你了。",
      "学累了湖边走走也好。",
      "钢琴楼下午很亮。",
      "图书馆也安静。",
    ],
  },
  dusk: {
    named: [
      "{name}，天快暗了。",
      "这个傍晚遇到你了，{name}。",
      "晚饭去万诺吗，{name}？",
      "{name}，IEB旁天色很好。",
      "宁波傍晚凉快了，{name}。",
      "PB灯陆续亮了，{name}。",
    ],
    nameless: [
      "天快暗了。",
      "这个傍晚遇到你了。",
      "晚饭去万诺吗？",
      "IEB旁天色很好。",
      "宁波傍晚凉快了。",
      "PB灯陆续亮了。",
    ],
  },
  evening: {
    named: [
      "{name}，晚上还好吗？",
      "这个晚上见到你了，{name}。",
      "{name}，宿舍里有什么思绪？",
      "Moodle 明天看也行，{name}。",
      "ddl 先放一放，{name}。",
      "你的夜色安静，{name}。",
    ],
    nameless: [
      "晚上还好吗？",
      "这个晚上见到你了。",
      "宿舍里有什么思绪？",
      "Moodle 明天看也行。",
      "ddl 先放一放。",
      "你的夜色安静。",
    ],
  },
  night: {
    named: [
      "现在是深夜了，{name}。",
      "{name}，夜很静。",
      "夜深了，{name}。",
      "{name}，今晚先休息吧。",
      "quiz明天再写，{name}。",
      "宁波夜风有点凉，{name}。",
      "明天再见面，{name}。",
    ],
    nameless: [
      "现在是深夜了。",
      "夜很静。",
      "夜深了。",
      "今晚先休息吧。",
      "quiz明天再写。",
      "宁波夜风有点凉。",
      "明天再见面。",
    ],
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

export function greetingPeriodForDate(date: Date): GreetingPeriod {
  return greetingPeriodForHour(date.getHours());
}

export function nextGreetingChangeAt(date: Date) {
  const hour = date.getHours();
  const bound = GREETING_PERIOD_BOUNDS.find(
    (item) => hour >= item.startHour && hour < item.endHour,
  );
  const next = new Date(date.getTime());
  next.setHours(bound?.endHour ?? 24, 0, 0, 0);
  if (next.getTime() <= date.getTime()) next.setTime(date.getTime() + 1);
  return next;
}

export function msUntilGreetingChange(date: Date) {
  return nextGreetingChangeAt(date).getTime() - date.getTime();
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
  const period = greetingPeriodForDate(date);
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
