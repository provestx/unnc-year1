import assert from "node:assert/strict";
import test from "node:test";
import {
  GREETING_LINES,
  GREETING_PERIOD_BOUNDS,
  greetingForLocalTime,
  greetingPeriodForDate,
  greetingPeriodForHour,
  localDateKey,
  msUntilGreetingChange,
  nextGreetingChangeAt,
  resolveGreetingName,
} from "../lib/today-greeting.ts";

process.env.TZ = "Asia/Shanghai";

const at = (hour, minute = 0) => new Date(2026, 10, 9, hour, minute, 0, 0);

function fillsNamed(period, line, name) {
  return GREETING_LINES[period].named.some(
    (template) => line === template.replaceAll("{name}", name),
  );
}
const PERIODS = GREETING_PERIOD_BOUNDS.map((bound) => bound.id);

test("period bounds follow local hours, including edges", () => {
  const expected = [
    [0, "predawn"],
    [4, "predawn"],
    [5, "morning"],
    [8, "morning"],
    [9, "forenoon"],
    [10, "forenoon"],
    [11, "noon"],
    [12, "noon"],
    [13, "afternoon"],
    [16, "afternoon"],
    [17, "dusk"],
    [18, "dusk"],
    [19, "evening"],
    [22, "evening"],
    [23, "night"],
  ];
  for (const [hour, period] of expected) {
    assert.equal(greetingPeriodForHour(hour), period, `hour ${hour}`);
    const line = greetingForLocalTime(at(hour), "Saliy");
    assert.equal(
      GREETING_LINES[period].named.some(
        (template) => line === template.replaceAll("{name}", "Saliy"),
      ),
      true,
      line,
    );
  }
  assert.equal(GREETING_PERIOD_BOUNDS.at(-1)?.endHour, 24);
  for (let hour = 0; hour < 24; hour += 1) {
    const bound = GREETING_PERIOD_BOUNDS.find(
      (item) => hour >= item.startHour && hour < item.endHour,
    );
    assert.equal(greetingPeriodForHour(hour), bound?.id, `hour ${hour}`);
  }
});

function dropName(template) {
  return template.replace("{name}，", "").replace("，{name}", "");
}

function collectPeriodLines(period, name) {
  const hour = GREETING_PERIOD_BOUNDS.find(
    (bound) => bound.id === period,
  ).startHour;
  const expected = GREETING_LINES[period][name ? "named" : "nameless"].length;
  const seen = new Set();
  for (let index = 0; seen.size < expected && index < 4000; index += 1) {
    seen.add(greetingForLocalTime(at(hour), name, `${period}-${index}`));
  }
  return seen;
}

test("each period keeps a complete named and nameless set", () => {
  const expectedCounts = {
    predawn: 7,
    morning: 7,
    forenoon: 6,
    noon: 6,
    afternoon: 5,
    dusk: 6,
    evening: 6,
    night: 7,
  };
  for (const period of PERIODS) {
    const { named, nameless } = GREETING_LINES[period];
    assert.equal(named.length, nameless.length, period);
    assert.equal(named.length, expectedCounts[period], period);
    assert.deepEqual(nameless, named.map(dropName));
    for (const [index, template] of named.entries()) {
      assert.match(template, /\{name\}/, `${period} named ${index}`);
      assert.match(template, /[。！？]$/, `${period} named ${index}`);
      assert.equal(
        template.includes("吗") ? /？$/.test(template) : true,
        true,
        template,
      );
    }
    for (const [index, template] of nameless.entries()) {
      assert.equal(
        template.includes("{name}"),
        false,
        `${period} nameless ${index}`,
      );
      assert.match(template, /[。！？]$/, `${period} nameless ${index}`);
      assert.equal(
        template.includes("吗") ? /？$/.test(template) : true,
        true,
        template,
      );
    }
    const namedSeen = collectPeriodLines(period, "Saliy");
    const namelessSeen = collectPeriodLines(period, null);
    assert.deepEqual(
      [...namedSeen].sort(),
      named.map((template) => template.replaceAll("{name}", "Saliy")).sort(),
    );
    assert.deepEqual([...namelessSeen].sort(), [...nameless].sort());
  }
  assert.equal(GREETING_LINES.morning.nameless[0], "在早上遇到你了！");
  assert.equal(GREETING_LINES.morning.named[0], "{name}，在早上遇到你了！");
  assert.equal(GREETING_LINES.evening.nameless.at(-1), "你的夜色安静。");
});

test("Asia/Shanghai wall times land in the campus periods", () => {
  assert.equal(at(22, 14).getTimezoneOffset(), -480);
  const cases = [
    ["00:30", "predawn"],
    ["06:30", "morning"],
    ["08:00", "morning"],
    ["11:30", "noon"],
    ["14:00", "afternoon"],
    ["17:30", "dusk"],
    ["19:00", "evening"],
    ["22:14", "evening"],
    ["23:30", "night"],
  ];
  for (const [clock, period] of cases) {
    const [hour, minute] = clock.split(":").map(Number);
    const date = at(hour, minute);
    assert.equal(date.getHours(), hour, clock);
    assert.equal(date.getMinutes(), minute, clock);
    assert.equal(greetingPeriodForHour(hour), period, clock);
    assert.equal(greetingPeriodForDate(date), period, clock);
    const line = greetingForLocalTime(date, "provest", "acct-provest");
    assert.equal(fillsNamed(period, line, "provest"), true, `${clock} ${line}`);
    assert.equal(
      line.includes("上午") && period !== "forenoon",
      false,
      `${clock} ${line}`,
    );
  }
  const beijingNight = new Date("2026-11-09T14:14:00.000Z");
  assert.equal(beijingNight.getHours(), 22);
  assert.equal(greetingPeriodForDate(beijingNight), "evening");
  assert.equal(greetingPeriodForHour(beijingNight.getUTCHours()), "afternoon");
  const eveningLine = greetingForLocalTime(
    beijingNight,
    "provest",
    "acct-provest",
  );
  assert.equal(
    fillsNamed("evening", eveningLine, "provest"),
    true,
    eveningLine,
  );
  assert.equal(
    fillsNamed("forenoon", eveningLine, "provest"),
    false,
    eveningLine,
  );
});

test("the same local date, account and period keep one greeting", () => {
  const first = greetingForLocalTime(at(12, 1), "Jenny", "user-jenny");
  const again = greetingForLocalTime(at(12, 59), "Jenny", "user-jenny");
  assert.equal(first, again);
  assert.match(first, /Jenny/);
  const nextDay = greetingForLocalTime(
    new Date(2026, 10, 10, 12, 1, 0, 0),
    "Jenny",
    "user-jenny",
  );
  const otherUser = greetingForLocalTime(at(12, 1), "Jenny", "user-other");
  const laterPeriod = greetingForLocalTime(at(22, 14), "Jenny", "user-jenny");
  assert.equal(typeof nextDay, "string");
  assert.equal(typeof otherUser, "string");
  assert.notEqual(laterPeriod, first);
  assert.equal(fillsNamed("evening", laterPeriod, "Jenny"), true, laterPeriod);
  assert.equal(localDateKey(at(23, 59)), "2026-11-09");
  assert.equal(localDateKey(new Date(2026, 10, 10, 0, 0, 0, 0)), "2026-11-10");
});

test("the next local period boundary is when the greeting may change", () => {
  const evening = nextGreetingChangeAt(at(22, 14));
  assert.equal(localDateKey(evening), "2026-11-09");
  assert.equal(evening.getHours(), 23);
  assert.equal(evening.getMinutes(), 0);
  assert.equal(
    msUntilGreetingChange(at(22, 14)),
    evening.getTime() - at(22, 14).getTime(),
  );
  const night = nextGreetingChangeAt(at(23, 30));
  assert.equal(localDateKey(night), "2026-11-10");
  assert.equal(night.getHours(), 0);
  const midnight = nextGreetingChangeAt(
    new Date(2026, 10, 9, 23, 59, 59, 500),
  );
  assert.equal(localDateKey(midnight), "2026-11-10");
  assert.equal(midnight.getHours(), 0);
  assert.equal(midnight.getMinutes(), 0);
  assert.ok(msUntilGreetingChange(new Date(2026, 10, 9, 23, 59, 59, 500)) > 0);
  assert.equal(msUntilGreetingChange(new Date(2026, 10, 9, 23, 59, 59, 500)), 500);
  const predawn = nextGreetingChangeAt(at(0, 0));
  assert.equal(localDateKey(predawn), "2026-11-09");
  assert.equal(predawn.getHours(), 5);
  const morning = nextGreetingChangeAt(at(8, 0));
  assert.equal(morning.getHours(), 9);
  const exactNight = nextGreetingChangeAt(at(23, 0));
  assert.equal(localDateKey(exactNight), "2026-11-10");
  assert.equal(exactNight.getHours(), 0);
  assert.ok(msUntilGreetingChange(at(22, 14)) > 0);
});

test("missing names fall back without undefined or email", () => {
  assert.equal(resolveGreetingName(null), null);
  assert.equal(resolveGreetingName({}), null);
  assert.equal(resolveGreetingName({ username: "undefined" }), null);
  assert.equal(resolveGreetingName({ username: "null" }), null);
  assert.equal(
    resolveGreetingName({ username: "jenny@nottingham.edu.cn" }),
    null,
  );
  assert.equal(
    resolveGreetingName({ id: "acct-1", username: "undefined" }),
    null,
  );
  assert.equal(
    resolveGreetingName({
      usernameDisplay: "Jenny",
      username: "jenny_acc",
    }),
    "Jenny",
  );
  assert.equal(resolveGreetingName({ username: "  jenny_acc  " }), "jenny_acc");
  const nameless = greetingForLocalTime(at(23), null);
  assert.doesNotMatch(nameless, /undefined|null|@/);
  assert.equal(
    GREETING_LINES.night.nameless.includes(nameless),
    true,
    nameless,
  );
  const injected = greetingForLocalTime(at(12), "<img src=x onerror=alert(1)>");
  assert.match(injected, /<img src=x onerror=alert\(1\)>/);
  assert.equal(localDateKey(at(0)), "2026-11-09");
});
