import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { APP_PAGES } from "../lib/app-routes.mjs";
import {
  locationHref,
  moduleRootLocation,
  readLocation,
} from "../lib/workbench-state.mjs";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("admin maintenance lives on its own path", () => {
  const root = moduleRootLocation("admin");
  assert.equal(root.view, "admin");
  assert.equal(locationHref(root), "/admin");
  assert.equal(readLocation("", "/admin").view, "admin");
  assert.equal(readLocation("?view=today", "/sync").view, "sync");
  assert.equal(APP_PAGES.includes("/admin"), true);
});

test("loading and navigation shells use the agreed presentation", () => {
  const page = source("../app/page.tsx");
  const loading = source("../components/content-loading.tsx");
  const materials = source("../app/stage2-workspace.tsx");
  const maintenance = source("../app/account/site-maintenance.tsx");
  const calendar = source("../app/account/TodayCalendar.tsx");
  const monitor = source("../app/learning/CourseMonitor.tsx");
  const queue = source("../app/intake/ProcessingQueue.tsx");
  const status = source("../app/account/status-view.tsx");
  assert.match(loading, /slowAfterMs = 8000/);
  assert.match(loading, /加载时间比预期长/);
  assert.doesNotMatch(loading, /content-loading-dots/);
  assert.doesNotMatch(page, /initialLoading \|\| sessionValidationPending/);
  assert.match(calendar, /calendar-review-next/);
  assert.match(calendar, /去做回忆练习/);
  assert.match(page, /正在确认账号/);
  assert.match(page, /identityPending/);
  assert.match(page, /个人版 · 本机运行/);
  assert.match(page, /!data \|\|\s*\n\s*data\.storageMode === "cloud"/);
  assert.doesNotMatch(
    source("../app/today-greeting-title.tsx"),
    /identityPending|正在确认账号/,
  );
  assert.doesNotMatch(
    source("../app/account/TodayCalendar.tsx"),
    /identityPending|正在确认账号/,
  );
  assert.doesNotMatch(
    source("../app/account/AccountToday.tsx"),
    /identityPending|正在确认账号/,
  );
  assert.match(page, /className="workbench-mobile-bar"/);
  assert.match(page, /ActionPressRoot/);
  assert.match(page, /WorkbenchNavProgress/);
  assert.match(
    source("../app/action-feedback.css"),
    /data-workbench-navigating/,
  );
  assert.match(page, /showControls=\{view === "admin"\}/);
  assert.match(page, /这个页面只对网站管理员开放/);
  assert.match(
    page,
    /canManage=\{stage2\?\.principal\.role === "platform_owner"\}/,
  );
  assert.match(page, /canOpenAdminShell\(/);
  assert.match(page, /view !== "monitor"/);
  assert.match(queue, /layout="records"/);
  assert.match(queue, /正在读取你的处理队列/);
  assert.match(status, /readGeneration/);
  assert.match(page, /正在读取课程与资料…/);
  assert.match(page, /正在刷新…/);
  assert.match(status, /正在刷新…/);
  assert.match(calendar, /正在核对任务来源…/);
  assert.match(monitor, /正在读取练习情况…/);
  assert.match(materials, /这个课程还没有资料/);
  assert.match(materials, /查看资料/);
  assert.match(materials, /练习本资料/);
  assert.match(maintenance, /<textarea/);
  assert.doesNotMatch(maintenance, /showControls && view === "sync"/);
  assert.match(status, /批改前会核对本轮题数，已保存的作答保留/);
  assert.doesNotMatch(status, /核对本轮题数和费用/);
});

test("course commands keep queue and search outside the mobile disclosure", () => {
  const courses = source("../app/courses-view.tsx");
  const style = source("../components/studio/workspace.css");
  assert.match(source("../app/intake/CoursePreferencesPanel.tsx"), /管理课程/);
  assert.match(courses, /aria-label="处理队列"/);
  assert.doesNotMatch(courses, /查看处理队列/);
  assert.match(courses, /aria-label="更多课程操作"/);
  assert.match(courses, /aria-expanded=\{moreOpen\}/);
  assert.match(courses, /aria-expanded=\{searchVisible\}/);
  const secondary = courses.indexOf('className="catalog-secondary"');
  assert.ok(secondary > courses.indexOf('aria-label="处理队列"'));
  assert.ok(secondary > courses.indexOf("aria-expanded={searchVisible}"));
  assert.ok(secondary < courses.indexOf("<CoursePreferencesPanel"));
  assert.match(style, /\.catalog-secondary\[data-open="false"\]/);
});
