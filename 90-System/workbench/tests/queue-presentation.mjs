import test from "node:test";
import assert from "node:assert/strict";
import { describeIntakeFailure } from "../lib/intake/failure-diagnostic.ts";
import {
  intakeCollectionHeadline,
  queueActiveProgressNote,
  queueArchivedQuestionNote,
  queueCourseCaption,
  queueFailedParseNote,
  queueItemIsBackgroundWork,
  queueNeedsClientVisualContinuation,
  queueParseProgressNote,
  queueSummaryCounts,
} from "../lib/intake/queue-presentation.ts";

test("queue parse copy names the current window instead of restarting from page 1", () => {
  assert.equal(
    queueParseProgressNote(8, 36),
    "正在读取第 9 页，已完成 8/36 页",
  );
  assert.equal(
    queueParseProgressNote(32, 36),
    "正在读取第 33 页，已完成 32/36 页",
  );
  assert.equal(
    queueParseProgressNote(36, 36),
    "文字已读完（共 36 页），正在保存",
  );
  assert.equal(
    queueParseProgressNote(108, 108, { preparedPages: 21, totalPages: 108 }),
    "文字已读完（共 108 页），正在保存页面图像（21/108）",
  );
  assert.equal(
    queueParseProgressNote(768, 769),
    "正在读取第 769 页，已完成 768/769 页",
  );
});

test("queue notes keep parse windows and do not restart recognize copy", () => {
  assert.equal(
    queueActiveProgressNote({
      state: "queued",
      stage: "parse",
      parseProgress: { parsedPages: 80, totalPages: 120 },
    }),
    "正在读取第 81 页，已完成 80/120 页",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "processing",
      stage: "parse",
      parseProgress: { parsedPages: 112, totalPages: 120 },
    }),
    "正在读取第 113 页，已完成 112/120 页",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "queued",
      stage: "recognize",
    }),
    "识别整理尚未完成，正在排队继续。",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "queued",
      stage: "parse",
    }),
    "文本读取尚未完成，正在排队继续。",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "queued",
      stage: "parse",
      visualProgress: { preparedPages: 48, totalPages: 450 },
    }),
    "文字已读完（共 450 页），正在保存页面图像（48/450）",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "queued",
      stage: "parse",
      visualProgress: { preparedPages: 8, totalPages: 450 },
    }),
    "文字已读完（共 450 页），正在保存页面图像（8/450）",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "processing",
      stage: "recognize",
    }),
    "正在识别整理，可以离开本页。",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "processing",
      stage: "recognize",
      generateExercises: false,
    }),
    "正在保存原件，可以离开本页。",
  );
  assert.doesNotMatch(
    queueActiveProgressNote({
      state: "processing",
      stage: "archive",
      generateExercises: false,
    }),
    /识别整理|AI 整理/,
  );
  assert.equal(
    queueActiveProgressNote({
      state: "queued",
      stage: "archive",
      generateExercises: false,
    }),
    "原件已保存，正在排队等待确认归档。",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "queued",
      stage: "recognize",
      parseProgress: { parsedPages: 120, totalPages: 120 },
    }),
    "识别整理尚未完成，正在排队继续。",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "queued",
      stage: "archive",
      parseProgress: { parsedPages: 120, totalPages: 120 },
    }),
    "归档尚未完成，正在排队继续。",
  );
  assert.equal(
    queueActiveProgressNote({
      state: "failed",
      stage: "parse",
      parseProgress: { parsedPages: 80, totalPages: 120 },
    }),
    null,
  );
  assert.equal(
    queueActiveProgressNote({
      state: "paused",
      stage: "parse",
      parseProgress: { parsedPages: 8, totalPages: 36 },
    }),
    null,
  );
});

test("failed parse notes name read pages instead of a generic unavailable code", () => {
  assert.equal(
    describeIntakeFailure("parser_timeout", {
      parsedPages: 16,
      totalPages: 120,
    }),
    "读取文件多次超过处理时间，已读 16/120 页，进度没有前进。可点继续读取从已读页继续，或拆分文件后重新上传。",
  );
  assert.match(describeIntakeFailure("parser_timeout"), /尚未读入任何页/);
  assert.match(describeIntakeFailure("parser_timeout"), /重新处理/);
  assert.doesNotMatch(describeIntakeFailure("parser_timeout"), /继续读取/);
  assert.match(
    describeIntakeFailure("parser_timeout", {
      parsedPages: 16,
      totalPages: 120,
    }),
    /继续读取/,
  );
  assert.doesNotMatch(
    describeIntakeFailure("parser_timeout", {
      parsedPages: 16,
      totalPages: 120,
    }),
    /重新处理/,
  );
  assert.doesNotMatch(describeIntakeFailure("parser_timeout"), /UNAVAILABLE/);
  assert.match(
    describeIntakeFailure("parser_engine"),
    /页面渲染服务暂时不可用/,
  );
  assert.match(describeIntakeFailure("parser_engine"), /继续读取/);
  assert.match(
    describeIntakeFailure(
      "parser_engine",
      { parsedPages: 108, totalPages: 108 },
      { preparedPages: 21, totalPages: 108 },
    ),
    /已保存 21\/108 页图像/,
  );
  assert.match(describeIntakeFailure("persist_payload"), /单次写入上限/);
});

test("failed queue notes name saved parse pages instead of hiding them", () => {
  assert.equal(
    queueFailedParseNote({
      state: "failed",
      failureDiagnostic: "parser_timeout",
      parseProgress: { parsedPages: 16, totalPages: 120 },
    }),
    "已读 16/120 页",
  );
  assert.equal(
    queueFailedParseNote({
      state: "failed",
      failureDiagnostic: "parser_timeout",
    }),
    "已读 0 页",
  );
  assert.equal(
    queueFailedParseNote({
      state: "queued",
      failureDiagnostic: "parser_timeout",
      parseProgress: { parsedPages: 8, totalPages: 36 },
    }),
    null,
  );
  assert.equal(queueFailedParseNote({ state: "failed" }), null);
  assert.equal(
    queueFailedParseNote({
      state: "failed",
      failureDiagnostic: "parser_engine",
      parseProgress: { parsedPages: 108, totalPages: 108 },
      visualProgress: { preparedPages: 21, totalPages: 108 },
    }),
    "已读 108/108 页，页面图像 21/108",
  );
});

test("archived in-flight question generation stays in the background group", () => {
  assert.equal(
    queueItemIsBackgroundWork({
      state: "archived",
      questionGeneration: { state: "queued" },
    }),
    true,
  );
  assert.equal(
    queueItemIsBackgroundWork({
      state: "archived",
      questionGeneration: { state: "running" },
    }),
    true,
  );
  assert.equal(
    queueItemIsBackgroundWork({
      state: "archived",
      questionGeneration: { state: "unknown" },
    }),
    true,
  );
  assert.equal(
    queueItemIsBackgroundWork({
      state: "archived",
      questionGeneration: { state: "complete", questionCount: 4 },
    }),
    false,
  );
  assert.equal(queueItemIsBackgroundWork({ state: "queued" }), true);
  assert.equal(queueItemIsBackgroundWork({ state: "archived" }), false);
  assert.deepEqual(
    queueSummaryCounts([
      { state: "queued" },
      { state: "needs_review" },
      { state: "archived" },
      {
        state: "archived",
        questionGeneration: { state: "running" },
      },
      { state: "archived", questionGeneration: { state: "complete" } },
    ]),
    { background: 2, attention: 1, archived: 2 },
  );
});

test("archived queue notes name question generation progress", () => {
  assert.equal(queueArchivedQuestionNote({ state: "archived" }), null);
  assert.equal(
    queueArchivedQuestionNote({
      state: "archived",
      questionGeneration: { state: "queued" },
    }),
    "练习题排队生成中。",
  );
  assert.equal(
    queueArchivedQuestionNote({
      state: "archived",
      questionGeneration: { state: "running" },
    }),
    "正在生成练习题。",
  );
  assert.equal(
    queueArchivedQuestionNote({
      state: "archived",
      questionGeneration: { state: "complete", questionCount: 6 },
    }),
    "已完成 6 题。",
  );
  assert.equal(
    queueArchivedQuestionNote({
      state: "archived",
      questionGeneration: { state: "failed" },
    }),
    "练习题生成失败。请打开资料查看原因和下一步。",
  );
  assert.equal(
    queueArchivedQuestionNote({
      state: "archived",
      questionGeneration: { state: "unknown" },
    }),
    "练习题生成结果待确认。查看进度不会重复生成。",
  );
});

test("queue course caption keeps the submitted name when the catalog is empty", () => {
  const item = {
    courseId: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
    courseName: "E2E测试-1109",
  };
  assert.equal(queueCourseCaption([], item), "E2E测试-1109");
  assert.equal(
    queueCourseCaption(
      [
        {
          courseId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          name: "E2E测试-1109",
        },
      ],
      item,
    ),
    "E2E测试-1109",
  );
  assert.equal(
    queueCourseCaption(
      [
        {
          courseId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          name: "微积分",
        },
      ],
      item,
    ),
    "微积分（提交时：E2E测试-1109）",
  );
});

test("collection progress names text and screenshots separately and is not hidden by a queued draft", () => {
  assert.equal(
    queueParseProgressNote(256, 450, { preparedPages: 8, totalPages: 450 }),
    "正在读取第 257 页，已完成 256/450 页，页面图像 8/450",
  );
  assert.equal(
    intakeCollectionHeadline({
      parseProgress: { parsedPages: 256, totalPages: 450 },
      visualProgress: { preparedPages: 8, totalPages: 450 },
    }),
    "正在读取第 257 页，已完成 256/450 页，页面图像 8/450",
  );
  assert.equal(
    intakeCollectionHeadline({
      parseProgress: { parsedPages: 450, totalPages: 450 },
      visualProgress: { preparedPages: 8, totalPages: 450 },
    }),
    "文字已读完（共 450 页），正在保存页面图像（8/450）",
  );
  assert.equal(
    intakeCollectionHeadline({
      parseProgress: { parsedPages: 450, totalPages: 450 },
      visualProgress: { preparedPages: 48, totalPages: 450 },
    }),
    "文字已读完（共 450 页），正在保存页面图像（48/450）",
  );
  assert.equal(
    intakeCollectionHeadline({
      parseProgress: { parsedPages: 450, totalPages: 450 },
    }),
    null,
  );
  assert.equal(intakeCollectionHeadline({}), null);
});

test("queue offers same-original visual continuation after the first eight pages", () => {
  assert.equal(
    queueNeedsClientVisualContinuation({
      state: "queued",
      generateExercises: true,
      visualProgress: { preparedPages: 8, totalPages: 244 },
    }),
    true,
  );
  assert.equal(
    queueNeedsClientVisualContinuation({
      state: "processing",
      generateExercises: true,
      visualProgress: { preparedPages: 8, totalPages: 8 },
    }),
    false,
  );
  assert.equal(
    queueNeedsClientVisualContinuation({
      state: "queued",
      generateExercises: false,
      visualProgress: { preparedPages: 8, totalPages: 244 },
    }),
    false,
  );
});
