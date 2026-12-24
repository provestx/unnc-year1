import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("page transitions last 120ms and honor reduced motion", () => {
  const css = source("../app/globals.css");
  const transition = source("../components/workbench-page-transition.tsx");
  assert.match(css, /workbench-page-out 120ms/);
  assert.match(css, /workbench-page-in 120ms/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(transition, /duration: 120/);
  assert.match(transition, /prefers-reduced-motion: reduce/);
});

test("queue groups and completed-task lists open by default", () => {
  const queue = source("../app/intake/ProcessingQueue.tsx");
  const tasks = source("../app/tasks-view.tsx");
  assert.match(
    queue,
    /className="processing-group"[\s\S]*open=\{\s*group\.id === "active"\s*\? activeGroupOpen\s*:\s*\(groupOpenOverrides\[group.id\] \?\? true\)/,
  );
  assert.match(queue, /useAutoExpandOnActive\(\s*activeCount,\s*true,/);
  assert.match(tasks, /className="task-completed" open/);
});

test("queue status filters count all matching courses and filenames, including the current upload", () => {
  const queue = source("../app/intake/ProcessingQueue.tsx");
  assert.match(queue, /queueSummaryCounts\(scopedItems\)/);
  assert.match(queue, /items: visible.filter\(isCurrent\)/);
  assert.match(
    queue,
    /items.some\(isCurrent\) &&\s*!visible.some\(isCurrent\)/,
  );
  assert.match(queue, /processing-summary/);
});

test("page shell keeps height and skips flash on reduced motion", () => {
  const css = source("../app/globals.css");
  assert.match(css, /min-height: min\(72vh, 56rem\)/);
  assert.match(css, /::view-transition-group\(workbench-page\)/);
  assert.match(css, /\.control-icon \{[\s\S]*flex: 0 0 16px/);
});
