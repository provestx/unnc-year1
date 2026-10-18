// Actual CoursesView SSR with synthetic native and legacy snapshot data.
// No production, database, network, model or browser is used.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  accountId = "11111111-1111-4111-8111-111111111111",
  courseId = "22222222-2222-4222-8222-222222222222";
let temp, render;
before(async () => {
  temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-course-snapshot-display-"),
  );
  fs.symlinkSync(
    path.join(app, "node_modules"),
    path.join(temp, "node_modules"),
  );
  await build({
    absWorkingDir: app,
    stdin: {
      resolveDir: app,
      loader: "tsx",
      contents: `
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {CoursesView} from "./app/courses-view.tsx";
import {locationDefaults} from "./lib/workbench-state.mjs";
export function render(data, principal, course, tab="materials") {
 return renderToStaticMarkup(createElement(CoursesView, {
   data, principal, navigate(){return true;},
   location:{...locationDefaults,view:"courses",course,ctab:tab}
 }));
}`,
    },
    outfile: path.join(temp, "render.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    loader: { ".css": "empty" },
  });
  ({ render } = await import(pathToFileURL(path.join(temp, "render.mjs"))));
});
after(() => {
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
});
const course = (files = [], due = 0) => ({
  id: courseId,
  name: "Synthetic course",
  code: "SYN",
  semester: "2026-2027",
  dir: "",
  notion: null,
  files,
  questions: 0,
  due,
  mastery: {},
});
const data = (courses, native = true) => ({
  courses,
  tasks: [],
  questions: [],
  feedback: [],
  sessions: [],
  userRole: native ? "user" : "admin",
  accountPreview: native,
});
const principal = (role = "user") => ({
  kind: "account",
  accountId,
  dataOwner: accountId,
  username: "Synthetic",
  role,
  capabilities: ["own:learning:read", "own:learning:write"],
  grantRevision: "synthetic-1",
});

test("native courses already projected into snapshot do not claim empty materials or false weakness zeros", () => {
  for (const role of ["user", "platform_owner"]) {
    const own = data([course()]),
      snapshot = structuredClone(own);
    const materials = render(own, principal(role), courseId);
    assert.match(materials, /下方默认显示当前课程的已上传课件/);
    assert.match(materials, /也可切换至全部课程/);
    assert.doesNotMatch(materials, /下方资料列表包含本人全部课程/);
    assert.match(materials, /href="#owned-material-library"/);
    assert.doesNotMatch(materials, /份资料|课程已登记，等待资料|0 条记录/);
    const weakness = render(own, principal(role), courseId, "weakness");
    assert.match(weakness, /本页尚未汇总课程弱项数量/);
    assert.match(weakness, /去掌握检测/);
    assert.match(weakness, /去精细追问/);
    assert.doesNotMatch(weakness, /道题需要巩固|道到期/);
    assert.deepEqual(own, snapshot);
  }
});

test("native nonempty saved legacy files remain readable and legacy empty/weakness display remains intact", () => {
  const file = {
    path: "SYN/Week01/lecture.pdf",
    name: "lecture.pdf",
    week: "Week01",
    size: 2048,
  };
  const native = render(data([course([file])]), principal(), courseId);
  assert.match(native, /data-study-file="SYN\/Week01\/lecture.pdf"/);
  assert.match(native, /lecture.pdf/);
  const legacy = {
    kind: "legacy_admin",
    accountId: null,
    dataOwner: "legacy:admin",
    role: "admin",
    capabilities: [],
  };
  assert.match(
    render(data([course()], false), legacy, courseId),
    /课程已登记，等待资料/,
  );
  const weakness = render(
    data([course([], 3)], false),
    legacy,
    courseId,
    "weakness",
  );
  assert.match(weakness, /0 道题需要巩固 · 3 道到期/);
  assert.doesNotMatch(weakness, /本页尚未汇总课程弱项数量/);
});
