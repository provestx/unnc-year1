import type { Data } from "./workbench-types";
import {
  latestDeviceResultOwner,
  readDeviceResult,
  writeDeviceResult,
} from "./device-result-cache";

// A task/catalog shell only: no answers, question sets, sessions or credentials.
export function cacheTaskWorkspace(accountId: string, data: Data): void {
  if (data.account?.id !== accountId) return;
  const { questions, sessions, feedback, recordings, cloudSync, ...snapshot } =
    data;
  void questions;
  void sessions;
  void feedback;
  void recordings;
  void cloudSync;
  writeDeviceResult(accountId, "tasks:workspace", {
    ...snapshot,
    week: typeof snapshot.week === "string" ? snapshot.week : "未登记",
    project:
      typeof snapshot.project === "string" ? snapshot.project : "我的课程空间",
  });
}
export function readTaskWorkspace(accountId: string): Data | null {
  const saved = readDeviceResult<Partial<Data>>(accountId, "tasks:workspace");
  if (
    !saved ||
    saved.account?.id !== accountId ||
    !Array.isArray(saved.tasks) ||
    !Array.isArray(saved.courses) ||
    !saved.tasks.every(
      (task) =>
        task &&
        typeof task.title === "string" &&
        typeof task.completed === "boolean" &&
        Array.isArray(task.courses ?? []),
    ) ||
    !saved.courses.every(
      (course) =>
        course &&
        typeof course.id === "string" &&
        typeof course.name === "string" &&
        Array.isArray(course.files),
    ) ||
    ![saved.today, saved.end, saved.week, saved.readAt, saved.project].every(
      (value) => typeof value === "string",
    ) ||
    !saved.sync
  )
    return null;
  return {
    ...saved,
    questions: [],
    sessions: [],
    feedback: [],
    recordings: null,
    readWarnings: [
      {
        area: "device-cache",
        message: "先显示设备保存的任务与课程，正在后台核对最新状态。",
      },
    ],
  } as Data;
}
export function readLatestTaskWorkspace(): Data | null {
  const accountId = latestDeviceResultOwner("tasks:workspace");
  return accountId ? readTaskWorkspace(accountId) : null;
}
