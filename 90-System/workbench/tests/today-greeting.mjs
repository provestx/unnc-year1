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
  assert.equal(localDateKey(at(0)), "2026-11-09");
});
