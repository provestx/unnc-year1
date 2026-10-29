// Actual TasksView SSR plus its shared date presentation/editor projection.
// Synthetic tasks only; no browser, server, model or production connection.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import {
  taskDuePresentation,
  taskDateInput,
  taskDateFromEditor,
} from "../lib/task-due-time.mjs";
import { sitePatchValues } from "../lib/site-tasks.mjs";
import { apiDate } from "../lib/tasks.mjs";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
let temp, render;
before(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage7-calendar-"));
  fs.symlinkSync(
    path.join(app, "node_modules"),
    path.join(temp, "node_modules"),
    "dir",
  );
  await build({
    absWorkingDir: app,
    stdin: {
      resolveDir: app,
      loader: "tsx",
      contents: `
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {TasksView} from "./app/tasks-view.tsx";
import {locationDefaults} from "./lib/workbench-state.mjs";
export function render(tasks,month,mode="calendar") {
 const data={today:"2026-10-31",courses:[],tasks,userRole:"admin",storageMode:"cloud",taskSync:{authority:"website",schemaReady:true}};
 return renderToStaticMarkup(createElement(TasksView,{data,onChanged(){},navigate(){return true;},location:{...locationDefaults,view:"tasks",tview:mode,tshow:"all",month}}));
}`,
    },
    outfile: path.join(temp, "calendar.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    loader: { ".css": "empty" },
  });
  ({ render } = await import(pathToFileURL(path.join(temp, "calendar.mjs"))));
});
after(() => {
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
});
const task = (id, title, due, start = null) => ({
  id,
  title,
  due,
  start,
  type: "事务",
  completed: false,
  optional: false,
  course: null,
  courses: [],
  version: "synthetic-version",
  savedAt: null,
});
function calendar(html) {
  return html
    .split('<div class="task-calendar">')[1]
    .split('<div class="task-agenda"')[0];
}

test("actual React calendar/agenda/list put accepted UTC month-boundary task on Beijing November 1 at 02:00", () => {
  const original = "2026-10-31T18:00:00Z";
  const tasks = [
    task(
      "site_boundary",
      "SYNTHETIC_UTC_MONTH_BOUNDARY",
      original,
      "2026-10-31T17:00:00Z",
    ),
    task("site_all_day", "SYNTHETIC_ALL_DAY_OCTOBER", "2026-10-31"),
    task("site_late", "SYNTHETIC_LATE_NOVEMBER", "2026-11-01T03:00:00+08:00"),
    task("site_nov_all_day", "SYNTHETIC_ALL_DAY_NOVEMBER", "2026-11-01"),
  ];
  const snapshot = structuredClone(tasks);
  const october = render(tasks, "2026-10");
  const november = render(tasks, "2026-11");
  assert.equal(october.includes("SYNTHETIC_UTC_MONTH_BOUNDARY"), false);
  assert.ok(october.includes("SYNTHETIC_ALL_DAY_OCTOBER"));
  const firstDay = calendar(november)
    .split('<div class="calendar-day"><strong>1</strong>')[1]
    .split('<div class="calendar-day"><strong>2</strong>')[0];
  assert.ok(firstDay.includes("SYNTHETIC_UTC_MONTH_BOUNDARY"));
  assert.ok(firstDay.includes("<span>02:00</span>"));
  assert.ok(
    firstDay.indexOf("SYNTHETIC_ALL_DAY_NOVEMBER") <
      firstDay.indexOf("SYNTHETIC_UTC_MONTH_BOUNDARY"),
  );
  assert.ok(november.includes("11-01 · 本页"));
  const agenda = november.split('<div class="task-agenda"')[1];
  assert.ok(
    agenda.indexOf("SYNTHETIC_ALL_DAY_NOVEMBER") <
      agenda.indexOf("SYNTHETIC_UTC_MONTH_BOUNDARY"),
  );
  assert.ok(
    agenda.indexOf("SYNTHETIC_UTC_MONTH_BOUNDARY") <
      agenda.indexOf("SYNTHETIC_LATE_NOVEMBER"),
  );
  assert.ok(november.includes("2026-11-01 02:00"));
  // Start dates now live in the quick-detail dialog, covered in browser/task-management.
  assert.equal(november.includes("SYNTHETIC_ALL_DAY_OCTOBER"), false);
  assert.equal(november.includes("18:00:00Z"), false);
  assert.ok(render(tasks, "2026-11", "list").includes("2026-11-01 02:00"));
  assert.deepEqual(
    tasks,
    snapshot,
    "presentation never changes stored instants or all-day dates",
  );
});
test("offsets cross Beijing day/year consistently while all-day and legacy minute times retain their meanings", () => {
  for (const [value, expected] of [
    ["2026-12-31T18:00:00Z", "2027-01-01T02:00"],
    ["2026-11-01T00:30:00+14:00", "2026-10-31T18:30"],
    ["2026-10-31T23:30:00-04:00", "2026-11-01T11:30"],
    ["2026-11-01T00:00:00+08:00", "2026-11-01T00:00"],
    ["2026-11-01 02:00", "2026-11-01T02:00"],
    ["2026-11-01", "2026-11-01"],
  ]) {
    assert.equal(taskDateInput(value), expected);
    assert.equal(taskDuePresentation(value).date, expected.slice(0, 10));
    assert.equal(taskDuePresentation(value).month, expected.slice(0, 7));
  }
  assert.equal(taskDuePresentation("2026-11-01").allDay, true);
  assert.equal(taskDuePresentation("2026-11-01 02:00").allDay, false);
  assert.equal(taskDuePresentation("2026-02-30"), null);
  assert.equal(taskDuePresentation(null), null);
});
test("editing preserves unchanged ISO precision and uses the existing Beijing save contract for actual changes", () => {
  const original = "2026-10-31T18:00:30.125Z";
  assert.equal(taskDuePresentation(original).time, "02:00:30.125");
  assert.equal(taskDateInput(original), "2026-11-01T02:00");
  assert.equal(
    taskDateFromEditor(taskDateInput(original), "time", original),
    original,
  );
  const changed = taskDateFromEditor("2026-11-01T03:45", "time", original);
  const patch = sitePatchValues({ due: changed }, []);
  assert.equal(patch.due, "2026-11-01 03:45");
  assert.equal(
    Date.parse(apiDate(patch.due)),
    Date.parse("2026-10-31T19:45:00Z"),
  );
  assert.equal(
    taskDateFromEditor("2026-11-01", "date", original),
    "2026-11-01",
  );
  assert.equal(taskDateFromEditor("", "none", original), null);
  assert.equal(
    taskDateFromEditor("2026-11-01", "date", "2026-11-01"),
    "2026-11-01",
  );
  assert.throws(
    () => taskDateFromEditor("2026-11-01", "time", "2026-11-01"),
    /具体时间/,
  );
  const finer = "2026-10-31T18:00:00.000125Z";
  assert.equal(taskDuePresentation(finer).time, "02:00:00.000125");
  assert.equal(taskDateFromEditor(taskDateInput(finer), "time", finer), finer);
});
test("the same accepted deadline and legacy local time project identically in different host timezones", () => {
  const script = `import {taskDuePresentation} from ${JSON.stringify(pathToFileURL(path.join(app, "lib/task-due-time.mjs")).href)};console.log(JSON.stringify(["2026-10-31T18:00:00Z","2026-11-01 02:00","2026-11-01"].map(taskDuePresentation)));`;
  const outputs = ["UTC", "Asia/Shanghai", "America/Los_Angeles"].map((TZ) => {
    const env = { ...process.env, TZ };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { env, encoding: "utf8", timeout: 5000 },
    );
    assert.equal(child.error, undefined);
    assert.equal(child.signal, null);
    assert.equal(child.status, 0, child.stderr);
    return child.stdout;
  });
  assert.equal(outputs[1], outputs[0]);
  assert.equal(outputs[2], outputs[0]);
});
