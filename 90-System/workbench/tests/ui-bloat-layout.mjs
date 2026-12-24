import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const recall = source("../app/learning/PrivateLearningPanel.tsx");
const workspace = source("../app/stage2-workspace.tsx");
const queue = source("../app/intake/ProcessingQueue.tsx");
const intake = source("../app/intake/IntakePanel.tsx");
const courseCss = source("../app/course-workspace.css");
const understanding = source("../app/materials/MaterialUnderstanding.tsx");
const practiceCss = source("../app/practice-workspace.css");

test("recall question list starts collapsed with start before the list", () => {
  assert.match(recall, /已选 \{selected\.length\} 题 · 查看题目/);
  assert.match(recall, /className="learning-start-practice"/);
  assert.match(recall, /pendingLabel=\{`正在\$\{theme.startButton\}…`\}/);
  assert.match(recall, /className="learning-question-list"/);
  assert.match(practiceCss, /position:\s*sticky/);
  const startAt = recall.indexOf('data-first-practice="start-practice"');
  const listAt = recall.indexOf('className="learning-question-list"');
  assert.ok(startAt > 0 && listAt > startAt);
});

test("selected recall source collapses and hides the conflicting preferred start", () => {
  assert.match(workspace, /当前资料：/);
  assert.match(workspace, /当前课程：/);
  assert.match(workspace, /compactRecallSource/);
  assert.match(workspace, /preferredMaterial && onPractice && !previewVersion/);
});

test("processing queue groups collapse and compact archived rows", () => {
  assert.match(queue, /<details\s+key=\{group\.id\}/);
  assert.match(queue, /processing-item-compact/);
  assert.match(queue, /已归档 ·/);
  assert.match(queue, /needs_review: "需要核对"/);
  assert.match(queue, /重新处理/);
  assert.match(queue, /item\.failureDiagnostic/);
});

test("upload notice follows the generate-exercises checkbox", () => {
  assert.match(intake, /自动提取已有文字，不调用识别模型/);
  assert.match(intake, /交由 <ModelProviderName \/>/);
  assert.match(intake, /内容仅本人可见，管理员查看会留记录/);
  assert.doesNotMatch(intake, /上传内容会交给/);
  assert.doesNotMatch(
    intake,
    /不勾选时只保存原件，由你手动确认归档，不会调用识别模型/,
  );
  const scanAt = intake.indexOf("图片和扫描版 PDF 的识别可能因配置暂不可用");
  const detailsAt = intake.indexOf("文件限制与隐私");
  assert.ok(scanAt > detailsAt);
});

test("course detail mobile heading does not grow with 220px flex-basis", () => {
  assert.match(courseCss, /course-history-actions \{\s*flex: 0 0 auto;/s);
});

test("understanding keeps one fragment-scope sentence beside the selector", () => {
  assert.match(understanding, /讲解仅使用所选片段，可能不覆盖整份资料/);
  assert.doesNotMatch(understanding, /选一页或一段原文，写下问题/);
  assert.doesNotMatch(understanding, /本次使用上方当前资料片段/);
  assert.doesNotMatch(understanding, /以下内容可能不覆盖整份资料/);
  assert.match(understanding, /讲解和检查各占用一次练习额度/);
  assert.match(understanding, /内容交给 AI 服务/);
});
