import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("wide pages keep a broader max-width and readable report prose", () => {
  const report = read("../app/learning/grading-report.css");
  const status = read("../app/account/status-view.css");
  const course = read("../app/course-workspace.css");
  const paper = read("../app/paper-workbench.css");
  const page = read("../app/page.tsx");
  const stage = read("../app/stage2-workspace.css");
  const globals = read("../app/globals.css");
  assert.match(report, /max-width:\s*1240px/);
  assert.match(report, /max-width:\s*68ch/);
  assert.doesNotMatch(report, /max-width:\s*960px/);
  assert.match(status, /max-width:\s*1280px/);
  assert.match(course, /max-width:\s*1400px/);
  assert.match(paper, /workspace:not\(\.today-page\)/);
  assert.match(page, /view === "today"[\s\S]*today-page/);
  assert.match(stage, /repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(globals, /\.file-list \{[\s\S]*grid-template-columns/);
});

test("today calendar spacing is left unchanged", () => {
  const today = read("../app/today-workspace.css");
  assert.match(
    today,
    /\.today-workspace \{[\s\S]*grid-template-columns: minmax\(0, 1\.65fr\) minmax\(260px, 0\.85fr\);[\s\S]*gap: 30px 40px;/,
  );
});

test("task archive copy and practice launch stay in the UI source", () => {
  const tasks = read("../app/tasks-view.tsx");
  const materials = read("../app/stage2-workspace.tsx");
  const followup = read("../app/learning/NativeFollowupPanel.tsx");
  assert.match(tasks, /已归档（\$\{archivedCount\}）/);
  assert.match(tasks, /t\.archived \? "恢复" : "归档"/);
  assert.doesNotMatch(tasks, /: "删除"/);
  assert.match(materials, /练习本资料/);
  assert.match(followup, /下一题/);
});
