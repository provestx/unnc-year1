import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolvePracticeTheme,
  getPracticeThemeInfo,
  PRACTICE_THEMES,
} from "../lib/learning/practice-theme.ts";
import {
  readLocation,
  locationSearch,
  locationDefaults,
} from "../lib/workbench-state.mjs";

test("resolvePracticeTheme identifies initial practice from pentry", () => {
  const theme = resolvePracticeTheme({ pentry: "initial" });
  assert.equal(theme.key, "initial");
  assert.equal(theme.badge, "初次练习");
  assert.equal(theme.title, "初次练习");
  assert.equal(theme.answerTitle, "初次练习 · 课件检测");
  assert.equal(theme.kicker, "初次练习 · 课件检测");
  assert.equal(theme.startButton, "开始初次练习");
  assert.equal(theme.backButton, "返回初次练习");
  assert.match(theme.description, /首次学习检测/);
  assert.match(theme.description, /确认后才加入待办/);
  assert.match(theme.subtitle, /初次检测练习/);
});

test("resolvePracticeTheme identifies review from pentry, basis, or session", () => {
  const fromPentry = resolvePracticeTheme({ pentry: "review" });
  assert.equal(fromPentry.key, "review");
  assert.equal(fromPentry.badge, "复测模块");
  assert.equal(fromPentry.title, "间隔复测");
  assert.equal(fromPentry.answerTitle, "间隔复测");
  assert.equal(fromPentry.kicker, "复测模块 · 间隔复习");
  assert.equal(fromPentry.startButton, "开始间隔复测");
  assert.equal(fromPentry.backButton, "返回复测");
  assert.match(fromPentry.description, /艾宾浩斯/);

  const fromBasis = resolvePracticeTheme({
    reviewStartBasis: { sessionId: "s1", answerId: "a1" },
  });
  assert.equal(fromBasis.key, "review");
  assert.doesNotMatch(fromBasis.prepareHeading, /到期|逾期/);

  const fromSessionBasis = resolvePracticeTheme({
    session: { reviewBasis: { sessionId: "s1", answerId: "a1" } },
  });
  assert.equal(fromSessionBasis.key, "review");
});

test("resolvePracticeTheme identifies drill and standard recall modes", () => {
  const drill = resolvePracticeTheme({ mode: "drill" });
  assert.equal(drill.key, "drill");
  assert.equal(drill.title, "错题追问");
  assert.equal(drill.startButton, "开始错题追问");

  const defaultRecall = resolvePracticeTheme({});
  assert.equal(defaultRecall.key, "recall");
  assert.equal(defaultRecall.title, "回忆练习");
  assert.equal(defaultRecall.startButton, "开始个人练习");
  assert.equal(defaultRecall.backButton, "返回回忆练习");
});

test("workbench location round-trips pentry correctly for recall themes", () => {
  const initialLoc = {
    ...locationDefaults,
    view: "practice",
    pentry: "initial",
    mid: "11111111-1111-4111-8111-111111111111",
  };
  const search = locationSearch(initialLoc);
  assert.match(search, /pentry=initial/);
  const read = readLocation(search);
  assert.equal(read.view, "practice");
  assert.equal(read.pentry, "initial");
  assert.equal(read.mid, "11111111-1111-4111-8111-111111111111");

  const reviewLoc = {
    ...locationDefaults,
    view: "practice",
    pentry: "review",
  };
  const reviewSearch = locationSearch(reviewLoc);
  assert.match(reviewSearch, /pentry=review/);
  assert.equal(readLocation(reviewSearch).pentry, "review");
});
