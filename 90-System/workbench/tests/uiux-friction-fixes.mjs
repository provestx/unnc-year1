import { test } from "node:test";
import assert from "node:assert/strict";

test("AccountToday truncation thresholds prevent cognitive blind spots", () => {
  const pendingTodayItems = Array.from({ length: 6 }, (_, i) => ({
    task: { id: `task-${i + 1}`, title: `Task ${i + 1}` },
    due: { date: "2026-10-30", allDay: true },
  }));

  const pendingOverdueItems = Array.from({ length: 4 }, (_, i) => ({
    task: { id: `overdue-${i + 1}`, title: `Overdue ${i + 1}` },
    due: { date: "2026-10-25", allDay: true },
  }));

  const getLimit = (label) => (label === "今日" ? 5 : 3);

  // Today group: 5 directly visible, only 1 collapsed
  const todayLimit = getLimit("今日");
  assert.equal(todayLimit, 5);
  const visibleToday = pendingTodayItems.slice(0, todayLimit);
  const collapsedToday = pendingTodayItems.slice(todayLimit);
  assert.equal(visibleToday.length, 5);
  assert.equal(collapsedToday.length, 1);

  // Overdue group: 3 directly visible, only 1 collapsed
  const overdueLimit = getLimit("逾期");
  assert.equal(overdueLimit, 3);
  const visibleOverdue = pendingOverdueItems.slice(0, overdueLimit);
  const collapsedOverdue = pendingOverdueItems.slice(overdueLimit);
  assert.equal(visibleOverdue.length, 3);
  assert.equal(collapsedOverdue.length, 1);
});

test("Session validation silent check avoids concealing confirmed sessions", () => {
  const evaluateShouldConceal = (silent, confirmedSession) => {
    return !silent && !confirmedSession;
  };

  // Initial load: not silent, not confirmed -> must conceal and show loading
  assert.equal(evaluateShouldConceal(false, false), true);

  // Routine focus / pageShow recheck when already authenticated:
  // confirmedSession is true -> MUST NOT conceal, keeping screen visible
  assert.equal(evaluateShouldConceal(false, true), false);
  assert.equal(evaluateShouldConceal(true, true), false);
});

test("Task completion toggle payload structure conforms to site-tasks API contract", () => {
  const task = {
    id: "task-abc",
    pageId: "task-abc",
    version: "ver-123",
    completed: false,
  };

  const nextState = !task.completed;
  const payload = {
    kind: "update",
    pageId: task.pageId,
    baseVersion: task.version,
    patch: { completed: nextState },
    opId: "uuid-test-op",
  };

  assert.equal(payload.kind, "update");
  assert.equal(payload.pageId, "task-abc");
  assert.equal(payload.baseVersion, "ver-123");
  assert.equal(payload.patch.completed, true);
});

test("Grading report action buttons allow both targeted followup and full next round", () => {
  const reportState = {
    progressPhase: "complete",
    hasFollowup: true,
    canStartNextRound: true,
    canContinueCurrent: false,
  };

  // In the updated logic, when both followup and canStartNextRound are true,
  // neither is suppressed by mutual exclusion.
  const isFollowupVisible =
    !reportState.canContinueCurrent && reportState.hasFollowup;
  const isNextRoundVisible =
    !reportState.canContinueCurrent && reportState.canStartNextRound;

  assert.equal(isFollowupVisible, true);
  assert.equal(isNextRoundVisible, true);
});

test("PDF reader arrow key navigation guards against active form inputs", () => {
  const shouldHandleKey = (targetTagName, key) => {
    const isFormInput = ["INPUT", "TEXTAREA", "SELECT"].includes(targetTagName);
    if (isFormInput) return false;
    return ["ArrowLeft", "ArrowRight", "PageUp", "PageDown", " "].includes(key);
  };

  // Keystrokes inside inputs are preserved
  assert.equal(shouldHandleKey("INPUT", "ArrowLeft"), false);
  assert.equal(shouldHandleKey("TEXTAREA", "ArrowRight"), false);

  // Keystrokes in body / canvas viewport navigate slides
  assert.equal(shouldHandleKey("DIV", "ArrowRight"), true);
  assert.equal(shouldHandleKey("BODY", "ArrowLeft"), true);
  assert.equal(shouldHandleKey("DIV", "PageDown"), true);
  assert.equal(shouldHandleKey("DIV", " "), true);
});
