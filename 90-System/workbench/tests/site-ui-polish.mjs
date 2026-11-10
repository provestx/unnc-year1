import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("page transitions last 150-200ms and honor reduced motion", () => {
  const css = source("../app/globals.css");
  const transition = source("../components/workbench-page-transition.tsx");
  assert.match(css, /workbench-page-out 180ms/);
  assert.match(css, /workbench-page-in 180ms/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(transition, /duration: 180/);
  assert.match(transition, /prefers-reduced-motion: reduce/);
});

test("queue groups and completed-task lists open by default", () => {
  const queue = source("../app/intake/ProcessingQueue.tsx");
  const tasks = source("../app/tasks-view.tsx");
  assert.match(queue, /className="processing-group"[\s\S]*defaultOpen/);
  assert.doesNotMatch(queue, /defaultOpen=\{\s*filter !== "all"/);
  assert.match(tasks, /className="task-completed" open/);
});
