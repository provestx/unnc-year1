// Isolated synthetic D1/public HTTP dataflow + actual TasksView React SSR.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  stage4Fixture,
  ALICE,
} from "../../../tests/fixtures/stage4-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const candidate = "4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05";
const sourcePaths = [
  "cloud/access/task-confirmation.ts",
  "cloud/site-tasks.ts",
  "cloud/accounts.ts",
  "cloud/handler.ts",
  "app/tasks-view.tsx",
  "lib/stage2-contracts.ts",
  "lib/workbench-state.mjs",
  "tests/fixtures/stage2-runtime-fixture.mjs",
  "tests/fixtures/stage3-runtime-fixture.mjs",
  "tests/fixtures/stage4-runtime-fixture.mjs",
  "package-lock.json",
];
const sha = (value) => createHash("sha256").update(value).digest("hex");
const provenance = {
  head: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: app,
    encoding: "utf8",
  }).trim(),
  status: execFileSync("git", ["status", "--porcelain"], {
    cwd: app,
    encoding: "utf8",
  }).trim(),
  node: process.version,
  candidate,
  sources: Object.fromEntries(
    sourcePaths.map((file) => [
      file,
      sha(fs.readFileSync(path.join(app, file))),
    ]),
  ),
};
provenance.matchesCandidate = Object.fromEntries(
  sourcePaths.map((file) => [
    file,
    sha(
      execFileSync(
        "git",
        ["show", candidate + ":90-System/workbench/" + file],
        { cwd: app },
      ),
    ) === provenance.sources[file],
  ]),
);
console.log("CALENDAR_PROVENANCE " + JSON.stringify(provenance));

test(
  "audit reproduction: confirmed UTC deadline renders under October despite Beijing November deadline",
  { timeout: 60000 },
  async (t) => {
    const f = await stage4Fixture(t, { runtime: "D1", modelMode: "synthetic" });
    const status = await f.upload(ALICE);
    const input = f.confirmation(status);
    assert.ok(input.tasks.length > 0);
    const title = "SYNTHETIC_UTC_MONTH_BOUNDARY";
    const due = "2026-10-31T18:00:00Z";
    input.tasks = [
      { ...input.tasks[0], title, deadline: { value: due, basis: "proposed" } },
    ];
    const confirmed = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(confirmed.status, 200);
    const receipt = await confirmed.json();
    assert.equal(receipt.taskIds.length, 1);
    const response = await f.call(ALICE, "/api/local/data");
    assert.equal(response.status, 200);
    const data = await response.json();
    const saved = data.tasks.find((task) => task.title === title);
    assert.ok(saved);
    assert.equal(saved.due, due);
    assert.equal(saved.id, receipt.taskIds[0]);

    const temp = fs.mkdtempSync(
      path.join(os.tmpdir(), "unnc-stage6-calendar-"),
    );
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    fs.symlinkSync(
      path.join(app, "node_modules"),
      path.join(temp, "node_modules"),
      "dir",
    );
    await build({
      absWorkingDir: app,
      stdin: {
        contents: `import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TasksView } from "./app/tasks-view.tsx";
import { locationDefaults } from "./lib/workbench-state.mjs";
export function renderCalendar(data, month) {
 return renderToStaticMarkup(createElement(TasksView, {
  data, onChanged(){}, navigate(){return true;},
  location: {...locationDefaults, view:"tasks", tview:"calendar", tshow:"all", month},
  stage2Access: {accountId:data.account.id, capabilities:["own:tasks:write"], async saveTask(){throw Error("SSR must not write");}}
 }));
}`,
        resolveDir: app,
        loader: "tsx",
      },
      outfile: path.join(temp, "calendar.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
      packages: "external",
      loader: { ".css": "empty" },
      metafile: true,
    });
    const { renderCalendar } = await import(
      pathToFileURL(path.join(temp, "calendar.mjs"))
    );
    const october = renderCalendar(data, "2026-10");
    const november = renderCalendar(data, "2026-11");
    const octoberCalendar = october
      .split('<div class="task-calendar">')[1]
      .split('<div class="task-agenda"')[0];
    const octoberDay31 = octoberCalendar.split(
      '<div class="calendar-day"><strong>31</strong>',
    )[1];
    assert.ok(octoberDay31.includes(title));
    assert.ok(octoberDay31.includes("18:00:00Z"));
    assert.ok(october.includes("10-31 · 本页"));
    assert.equal(november.includes(title), false);
    assert.ok(november.includes("本月没有匹配的截止任务。"));
    assert.ok(october.includes("按北京时间截止日期展示"));
    const beijingParts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(new Date(due))
        .filter((part) => part.type !== "literal")
        .map((part) => [part.type, part.value]),
    );
    const beijing = `${beijingParts.year}-${beijingParts.month}-${beijingParts.day}T${beijingParts.hour}:${beijingParts.minute}`;
    assert.equal(beijing, "2026-11-01T02:00");
    fs.writeFileSync(
      path.join(import.meta.dirname, "repro-calendar-october.html"),
      october,
    );
    fs.writeFileSync(
      path.join(import.meta.dirname, "repro-calendar-november.html"),
      november,
    );
    console.log(
      "CALENDAR_REPRODUCED " +
        JSON.stringify({
          runtime:
            "actual isolated Miniflare D1 + public Request/Response router + actual React TasksView SSR",
          confirmStatus: confirmed.status,
          dataStatus: response.status,
          taskId: saved.id,
          storedDue: saved.due,
          beijing,
          octoberTaskDay: 31,
          octoberDisplayedTime: "18:00:00Z",
          octoberAgenda: "10-31",
          novemberHasTask: false,
          browserExecuted: false,
          syntheticModelCalls: f.sendCount,
        }),
    );
  },
);
