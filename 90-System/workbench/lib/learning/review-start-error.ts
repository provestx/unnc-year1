export function isAbortTimeout(cause: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" &&
      cause instanceof DOMException &&
      cause.name === "TimeoutError") ||
    (cause instanceof Error && cause.name === "TimeoutError")
  );
}

export function reviewStartFailureMessage(cause: unknown): string {
  if (isAbortTimeout(cause))
    return "开启复习超时。题目仍在后台核对，请重试；不要一直等待转圈。";
  if (cause instanceof Error && cause.message === "ARCHIVED_REVIEW")
    return "这次复习已移入回收站，请在练习记录中恢复后继续。";
  if (
    cause instanceof Error &&
    (cause.message === "STALE_REVIEW" ||
      ("code" in cause && cause.code === "REVISION_CONFLICT"))
  )
    return "复习安排已变化，请刷新后重新选择。";
  return "复习暂未开启，请重试。资料更新或不可用时，请重新选择课程资料。";
}
