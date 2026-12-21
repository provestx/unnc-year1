// Display helpers for the upload queue. Window size matches the server
// TEXT_PARSE_WINDOW_PAGES constant; this module stays client-safe.
export const QUEUE_TEXT_PARSE_WINDOW_PAGES = 8;

export function queueParseProgressNote(
  parsedPages: number,
  totalPages: number,
  visual?: { preparedPages: number; totalPages: number },
): string {
  // The server reports committed checkpoints, not a live page cursor.
  if (
    !Number.isSafeInteger(parsedPages) ||
    !Number.isSafeInteger(totalPages) ||
    parsedPages < 0 ||
    totalPages < 1
  )
    return `正在读取文件，共 ${totalPages} 页`;
  if (parsedPages >= totalPages)
    return visual
      ? `文字已读完（共 ${totalPages} 页），正在保存页面图像（${visual.preparedPages}/${visual.totalPages}）`
      : `文字已读完（共 ${totalPages} 页），正在保存`;
  return visual
    ? `已完成 ${parsedPages}/${totalPages} 页，进度按批次更新，页面图像 ${visual.preparedPages}/${visual.totalPages}`
    : `已完成 ${parsedPages}/${totalPages} 页，进度按批次更新`;
}

export function intakeCollectionHeadline(status: {
  parseProgress?: { parsedPages: number; totalPages: number } | null;
  visualProgress?: { preparedPages: number; totalPages: number } | null;
}): string | null {
  const text = status.parseProgress ?? null;
  const visual = status.visualProgress ?? null;
  const textOpen = !!text && text.parsedPages < text.totalPages;
  const shotsOpen = !!visual && visual.preparedPages < visual.totalPages;
  if (!textOpen && !shotsOpen) return null;
  return queueParseProgressNote(
    text?.parsedPages ?? visual!.totalPages,
    text?.totalPages ?? visual!.totalPages,
    visual ?? undefined,
  );
}

export function queueFailedParseNote(item: {
  state: string;
  failureDiagnostic?: string;
  parseProgress?: { parsedPages: number; totalPages: number };
  visualProgress?: { preparedPages: number; totalPages: number };
}): string | null {
  if (item.state !== "failed") return null;
  if (item.parseProgress && item.visualProgress)
    return `已读 ${item.parseProgress.parsedPages}/${item.parseProgress.totalPages} 页，页面图像 ${item.visualProgress.preparedPages}/${item.visualProgress.totalPages}`;
  if (item.parseProgress)
    return `已读 ${item.parseProgress.parsedPages}/${item.parseProgress.totalPages} 页`;
  if (item.failureDiagnostic === "parser_timeout") return "已读 0 页";
  return null;
}

export function queueActiveProgressNote(item: {
  state: string;
  stage: "parse" | "recognize" | "archive" | null;
  parseProgress?: { parsedPages: number; totalPages: number };
  visualProgress?: { preparedPages: number; totalPages: number };
  generateExercises?: boolean;
}): string | null {
  if (item.state !== "queued" && item.state !== "processing") return null;
  const originalOnly = item.generateExercises === false;
  // Checkpoints stay on the record after parse. Only the parse stage should
  // show the page window; later stages keep their continue/processing copy.
  if (item.parseProgress && (item.stage === "parse" || item.stage == null))
    return queueParseProgressNote(
      item.parseProgress.parsedPages,
      item.parseProgress.totalPages,
      item.visualProgress,
    );
  if (
    !item.parseProgress &&
    item.visualProgress &&
    item.visualProgress.preparedPages < item.visualProgress.totalPages &&
    (item.stage === "parse" || item.stage == null)
  )
    return queueParseProgressNote(
      item.visualProgress.totalPages,
      item.visualProgress.totalPages,
      item.visualProgress,
    );
  if (item.state === "queued" && item.stage === "recognize")
    return originalOnly
      ? "原件已保存，正在排队等待确认归档。"
      : "识别整理尚未完成，正在排队继续。";
  if (item.state === "queued" && item.stage === "archive")
    return originalOnly
      ? "原件已保存，正在排队等待确认归档。"
      : "归档尚未完成，正在排队继续。";
  if (item.state === "queued" && item.stage === "parse")
    return "文本读取尚未完成，正在排队继续。";
  if (item.state === "processing")
    return `正在${item.stage === "parse" ? "读取文件" : item.stage === "recognize" ? (originalOnly ? "保存原件" : "识别整理") : item.stage === "archive" ? (originalOnly ? "保存原件" : "归档资料") : "处理资料"}，可以离开本页。`;
  return null;
}

export function queueItemIsBackgroundWork(item: {
  state: string;
  questionGeneration?: { state?: string };
}): boolean {
  if (item.state === "queued" || item.state === "processing") return true;
  return (
    item.state === "archived" &&
    ["queued", "running", "unknown"].includes(
      item.questionGeneration?.state ?? "",
    )
  );
}

export function queueNeedsClientVisualContinuation(item: {
  state: string;
  generateExercises?: boolean;
  visualProgress?: { preparedPages: number; totalPages: number };
}): boolean {
  return (
    item.generateExercises !== false &&
    (item.state === "queued" || item.state === "processing") &&
    !!item.visualProgress &&
    item.visualProgress.preparedPages >= 8 &&
    item.visualProgress.preparedPages < item.visualProgress.totalPages
  );
}

export function queueItemNeedsAttention(item: { state: string }): boolean {
  return ["needs_review", "failed", "unknown", "paused"].includes(item.state);
}

export function queueItemIsArchivedReady(item: {
  state: string;
  questionGeneration?: { state?: string };
}): boolean {
  return item.state === "archived" && !queueItemIsBackgroundWork(item);
}

export function queueSummaryCounts(
  items: readonly {
    state: string;
    questionGeneration?: { state?: string };
  }[],
) {
  return {
    background: items.filter((item) => queueItemIsBackgroundWork(item)).length,
    attention: items.filter((item) => queueItemNeedsAttention(item)).length,
    archived: items.filter((item) => queueItemIsArchivedReady(item)).length,
  };
}

export function queueArchivedQuestionNote(item: {
  state: string;
  questionGeneration?: {
    state: string;
    questionCount?: number;
  };
}): string | null {
  if (item.state !== "archived" || !item.questionGeneration) return null;
  if (item.questionGeneration.state === "queued") return "练习题排队生成中。";
  if (item.questionGeneration.state === "running") return "正在生成练习题。";
  if (item.questionGeneration.state === "complete") {
    const count = item.questionGeneration.questionCount;
    return Number.isSafeInteger(count) && count
      ? `已完成 ${count} 题。`
      : "练习题已生成。";
  }
  if (item.questionGeneration.state === "failed")
    return "练习题生成失败。请打开资料查看原因和下一步。";
  if (item.questionGeneration.state === "unknown")
    return "练习题生成结果待确认。查看进度不会重复生成。";
  return null;
}

export function queueCourseCaption(
  courses: readonly { courseId: string; name: string }[],
  item: { courseId: string; courseName: string },
): string {
  const current =
    courses.find(
      (course) => course.courseId.toLowerCase() === item.courseId.toLowerCase(),
    )?.name ?? item.courseName;
  return current === item.courseName
    ? current
    : `${current}（提交时：${item.courseName}）`;
}
