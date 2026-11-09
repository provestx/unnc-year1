import assert from "node:assert/strict";
import test from "node:test";
import {
  GREETING_LINES,
  GREETING_PERIOD_BOUNDS,
  greetingForLocalTime,
  greetingPeriodForHour,
  localDateKey,
  resolveGreetingName,
} from "../lib/today-greeting.ts";

const at = (hour, minute = 0) => new Date(2026, 10, 9, hour, minute, 0, 0);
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

test("the same day and user keep one greeting", () => {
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
  assert.equal(typeof nextDay, "string");
  assert.equal(typeof otherUser, "string");
  assert.equal(localDateKey(at(23, 59)), "2026-11-09");
  assert.equal(localDateKey(new Date(2026, 10, 10, 0, 0, 0, 0)), "2026-11-10");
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
