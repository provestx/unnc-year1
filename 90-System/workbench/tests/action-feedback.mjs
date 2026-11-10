import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("action feedback primitives keep press, pending, and route progress together", () => {
  const hook = source("../hooks/use-action-pending.ts");
  const control = source("../components/action-control.tsx");
  const css = source("../app/action-feedback.css");
  const location = source("../hooks/use-workbench-location.ts");
  const page = source("../app/page.tsx");
  const globals = source("../app/globals.css");
  const queue = source("../app/intake/ProcessingQueue.tsx");
  const review = source("../app/learning/useStartReview.ts");
  const followup = source("../app/learning/NativeFollowupPanel.tsx");
  const intake = source("../app/intake/IntakePanel.tsx");
  const auth = source("../cloud/auth-page-styles.ts");
  assert.match(hook, /flushSync/);
  assert.match(hook, /beginPending/);
  assert.match(hook, /window\.event/);
  assert.match(control, /ActionPressRoot/);
  assert.match(control, /ActionPendingLabel/);
  assert.match(control, /WorkbenchNavProgress/);
  assert.match(control, /aria-live/);
  assert.match(css, /data-action-pressed/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /\[data-action-pending\]:not\(:has\(svg\)\)::after/);
  assert.match(css, /:is\(\s*button/);
  assert.match(css, /position:\s*absolute/);
  assert.match(css, /color-mix\(in srgb, currentColor/);
  assert.match(css, /data-workbench-navigating/);
  assert.doesNotMatch(css, /\[aria-busy="true"\]::after/);
  assert.match(globals, /action-feedback\.css/);
  assert.match(location, /markWorkbenchNavigating/);
  assert.match(source("../lib/action-feedback.ts"), /NAVIGATING_CLEAR_MS/);
  assert.match(source("../lib/action-feedback.ts"), /actionPendingProps/);
  assert.match(page, /ActionPressRoot/);
  assert.match(page, /WorkbenchNavProgress/);
  assert.match(page, /actionPendingProps\(manualRefresh\)/);
  assert.match(page, /刷新资料/);
  assert.match(page, /正在刷新…/);
  assert.match(page, /ActionLive result=\{manualRefreshResult\}/);
  assert.doesNotMatch(page, /setStatusRefreshRevision/);
  assert.match(page, /actionPendingProps\(loggingOut\)/);
  assert.match(page, /confirmedAccountStillOwnsSession/);
  assert.doesNotMatch(
    page,
    /previousSession\.csrfToken !== session\.csrfToken/,
  );
  assert.match(source("../lib/action-feedback.ts"), /spinner\?: "overlay" \| "icon"/);
  assert.match(queue, /beginPending/);
  assert.match(queue, /actionPendingProps\(busy, \{ spinner: "icon" \}\)/);
  assert.match(queue, /刷新进度/);
  assert.match(queue, /pendingLabel="正在刷新…"/);
  assert.doesNotMatch(queue, /busy \? "正在读取…" : "刷新进度"/);
  assert.match(
    source("../app/intake/LegacyIntakeList.tsx"),
    /pendingLabel="正在读取…"/,
  );
  assert.match(followup, /pendingLabel=\{loaded \? "正在更新…" : "正在读取…"\}/);
  assert.match(review, /beginPending/);
  assert.match(review, /pendingKey/);
  assert.match(followup, /pendingControl/);
  assert.match(intake, /beginPending/);
  assert.match(intake, /actionPendingProps\(busy\)/);
  assert.match(intake, /pendingLabel="正在上传…"/);
  assert.match(auth, /form\[aria-busy="true"\] button\[type="submit"\]/);
  const calendar = source("../app/account/TodayCalendar.tsx");
  assert.match(calendar, /reviewPendingKey/);
  assert.match(calendar, /schedulePendingId/);
  assert.match(calendar, /startLaunch/);
  assert.match(calendar, /!startLaunch &&/);
  assert.doesNotMatch(calendar, /aria-busy=\{reviewBusy/);
  assert.doesNotMatch(calendar, /aria-busy=\{scheduleBusy/);
  assert.match(
    source("../app/learning/DueReviewSummary.tsx"),
    /reviewActionKey\(item\.sessionId, item\.answerId\)/,
  );
  assert.doesNotMatch(
    source("../app/learning/DueReviewSummary.tsx"),
    /aria-busy=\{busy/,
  );
  assert.doesNotMatch(
    source("../app/account/TodayCalendar.tsx"),
    /正在开始复习/,
  );
  const schedule = source("../app/learning/ReviewSchedule.tsx");
  assert.match(schedule, /pendingDate/);
  assert.match(schedule, /arrangingSuggested/);
  assert.match(schedule, /arrangingCustom/);
  assert.doesNotMatch(schedule, /actionPendingProps\(arrangingThis\)/);
  assert.match(
    source("../app/learning/NativeFollowupPanel.tsx"),
    /pendingControl === "skip"/,
  );
  assert.match(source("../app/home-upload-chooser.tsx"), /chosen !== null/);
});
