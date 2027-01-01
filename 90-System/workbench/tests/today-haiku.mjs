import test from "node:test";
import assert from "node:assert/strict";
import { haikuForLocalTime } from "../lib/today-haiku.ts";

test("all sixteen seasonal periods retain the 1000 three-line poems", () => {
  const poems = [];
  for (const [month, season] of [..."冬冬春春春夏夏夏秋秋秋冬"].entries()) {
    for (const [hour, period] of [
      [0, "深夜"],
      [5, "早晨"],
      [11, "中午"],
      [17, "傍晚"],
      [21, "深夜"],
    ]) {
      const selected = haikuForLocalTime(new Date(2026, month, 1, hour));
      assert.equal(selected.season, season);
      assert.equal(selected.period, period);
      if (hour && month % 3 === 2) poems.push(...selected.poems);
      if (hour) {
        const before = haikuForLocalTime(
          new Date(2026, month, 1, hour - 1, 59),
        );
        assert.notEqual(before.period, period);
      }
    }
  }
  assert.equal(poems.length, 1000);
  for (const poem of poems)
    assert.deepEqual(
      poem.split(" ").map((line) => line.length),
      [5, 7, 5],
    );
});
test("selection follows local days through the new year", () => {
  const evening = haikuForLocalTime(new Date(2026, 11, 31, 21));
  assert.equal(
    haikuForLocalTime(new Date(2026, 11, 31, 23, 59)).index,
    evening.index,
  );
  assert.equal(
    haikuForLocalTime(new Date(2027, 0, 1, 0)).index,
    (evening.index + 1) % evening.poems.length,
  );
});
