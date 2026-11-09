// Display helpers for the upload queue. Window size matches the server
// TEXT_PARSE_WINDOW_PAGES constant; this module stays client-safe.
export const QUEUE_TEXT_PARSE_WINDOW_PAGES = 8;

export function queueParseProgressNote(
  parsedPages: number,
  totalPages: number,
): string {
  const first = parsedPages + 1;
  if (
    !Number.isSafeInteger(parsedPages) ||
    !Number.isSafeInteger(totalPages) ||
    parsedPages < 0 ||
    totalPages < 1 ||
    first > totalPages
  )
    return `正在识别，共 ${totalPages} 页`;
  const last = Math.min(
    totalPages,
    parsedPages + QUEUE_TEXT_PARSE_WINDOW_PAGES,
  );
  return `正在识别第 ${first}–${last} 页，共 ${totalPages} 页`;
}

export function queueActiveProgressNote(item: {
  state: string;
  stage: "parse" | "recognize" | "archive" | null;
  parseProgress?: { parsedPages: number; totalPages: number };
}): string | null {
  if (item.state !== "queued" && item.state !== "processing") return null;
  // Checkpoints stay on the record after parse. Only the parse stage should
  // show the page window; later stages keep their continue/processing copy.
  if (item.parseProgress && (item.stage === "parse" || item.stage == null))
    return queueParseProgressNote(
      item.parseProgress.parsedPages,
      item.parseProgress.totalPages,
    );
  if (item.state === "queued" && item.stage === "recognize")
    return "识别整理尚未完成，正在排队继续。";
  if (item.state === "queued" && item.stage === "archive")
    return "归档尚未完成，正在排队继续。";
  if (item.state === "queued" && item.stage === "parse")
    return "文本读取尚未完成，正在排队继续。";
  if (item.state === "processing")
    return `正在${item.stage === "parse" ? "读取文件" : item.stage === "recognize" ? "识别整理" : item.stage === "archive" ? "归档资料" : "处理资料"}，可以离开本页。`;
  return null;
}

export function queueCourseCaption(
  courses: readonly { courseId: string; name: string }[],
  item: { courseId: string; courseName: string },
): string {
  const current =
    courses.find(
      (course) =>
        course.courseId.toLowerCase() === item.courseId.toLowerCase(),
    )?.name ?? item.courseName;
  return current === item.courseName
    ? current
    : `${current}（提交时：${item.courseName}）`;
}
