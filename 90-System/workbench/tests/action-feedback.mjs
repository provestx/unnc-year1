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
  const auth = source("../cloud/auth-page-styles.ts");
  assert.match(hook, /flushSync/);
  assert.match(hook, /beginPending/);
  assert.match(hook, /window\.event/);
  assert.match(control, /ActionPressRoot/);
  assert.match(control, /WorkbenchNavProgress/);
  assert.match(control, /aria-live/);
  assert.match(css, /data-action-pressed/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /aria-busy="true"\]::after/);
  assert.match(css, /position:\s*absolute/);
  assert.match(css, /color-mix\(in srgb, currentColor/);
  assert.match(css, /data-workbench-navigating/);
  assert.match(globals, /action-feedback\.css/);
  assert.match(location, /markWorkbenchNavigating/);
  assert.match(source("../lib/action-feedback.ts"), /NAVIGATING_CLEAR_MS/);
  assert.match(page, /ActionPressRoot/);
  assert.match(page, /WorkbenchNavProgress/);
  assert.match(page, /aria-busy=\{manualRefresh/);
  assert.match(page, /刷新资料/);
  assert.doesNotMatch(page, /正在刷新…/);
  assert.match(page, /aria-busy=\{loggingOut/);
  assert.match(queue, /beginPending/);
  assert.match(queue, /aria-busy=\{busy/);
  assert.match(review, /beginPending/);
  assert.match(followup, /aria-busy=\{busy/);
  assert.match(auth, /form\[aria-busy="true"\]/);
  assert.doesNotMatch(
    source("../app/account/TodayCalendar.tsx"),
    /正在开始复习/,
  );
});
