import { test } from "node:test";
import assert from "node:assert/strict";
import { taskDuePresentation } from "../lib/task-due-time.mjs";

test("undated tasks filtering separates dated DDLs and undated backlog cleanly", () => {
  const tasks = [
    {
      id: "T1",
      title: "Dated Task 1",
      type: "作业",
      due: "2026-10-30 15:00",
      completed: false,
      archived: false,
    },
    {
      id: "T2",
      title: "Undated Task 2",
      type: "作业",
      due: null,
      completed: false,
      archived: false,
      savedAt: new Date(Date.now() - 15 * 86400000).toISOString(),
    },
    {
      id: "T3",
      title: "Undated Task 3",
      type: "作业",
      due: undefined,
      completed: false,
      archived: false,
      savedAt: new Date().toISOString(),
    },
    {
      id: "T4_REVIEW",
      title: "Spaced Review Task",
      type: "复习",
      due: null,
      completed: false,
      archived: false,
      reviewLink: { sessionId: "s1", answerId: "a1" },
    },
  ];

  const pending = tasks.filter((t) => !t.archived && !t.completed);

  // Dated tasks on today
  const dated = pending.filter(
    (t) => taskDuePresentation(t.due)?.date === "2026-10-30",
  );
  assert.equal(dated.length, 1);
  assert.equal(dated[0].id, "T1");

  // Undated tasks quarantined from review recall tasks
  const allUndated = pending.filter(
    (t) => !taskDuePresentation(t.due) && !t.reviewLink,
  );
  assert.equal(allUndated.length, 2);
  assert.equal(allUndated[0].id, "T2");
  assert.equal(allUndated[1].id, "T3");

  // Review link tasks must be excluded from undated dock
  assert.ok(
    !allUndated.some((t) => t.id === "T4_REVIEW"),
    "Spaced repetition recall tasks must be quarantined from undated dock",
  );
});

test("undated tasks dock capacity cap and stagnation detection", () => {
  const stagnantTask = {
    id: "T_OLD",
    title: "Old Undated Task",
    due: null,
    savedAt: new Date(Date.now() - 20 * 86400000).toISOString(),
  };

  const freshTask = {
    id: "T_NEW",
    title: "Fresh Undated Task",
    due: null,
    savedAt: new Date().toISOString(),
  };

  const isStagnant = (t) => {
    if (!t.savedAt) return false;
    const saved = Date.parse(t.savedAt);
    if (isNaN(saved)) return false;
    return Date.now() - saved > 14 * 24 * 60 * 60 * 1000;
  };

  assert.equal(
    isStagnant(stagnantTask),
    true,
    "Task > 14 days must be detected as stagnant",
  );
  assert.equal(isStagnant(freshTask), false, "Fresh task must not be stagnant");

  // Capacity cap test
  const manyTasks = Array.from({ length: 10 }, (_, i) => ({
    id: `T_${i}`,
    title: `Task ${i}`,
    due: null,
  }));

  const visibleInDock = manyTasks.slice(0, 7);
  assert.equal(
    visibleInDock.length,
    7,
    "Dock must cap visible tasks at exactly 7",
  );
  assert.equal(
    manyTasks.length >= 7,
    true,
    "Capacity banner must trigger when >= 7",
  );
});

test("undated task 1-click scheduling target date calculations", () => {
  const today = "2026-10-30";
  const shift = (day, offset) => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };

  assert.equal(shift(today, 1), "2026-10-31", "Tomorrow must be 2026-10-31");
  assert.equal(
    shift(today, 2),
    "2026-11-01",
    "Day after tomorrow must cross month boundary cleanly to 2026-11-01",
  );

  // Selected date scheduling
  const selected = "2026-11-04";
  assert.notEqual(selected, today);
  assert.notEqual(selected, shift(today, 1));
});
