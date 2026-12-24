import type { TaskDetailResponse } from "../lib/task-detail-types";
import type { Task } from "../lib/workbench-types";

export function TaskOrigin({
  task,
  source,
}: {
  task: Task;
  source?: TaskDetailResponse["source"] | null;
}) {
  const imported =
    source?.state !== "unavailable" &&
    source?.materials?.some((material) => material.origin !== "selected");
  return (
    <p className="task-origin">
      {task.reviewLink ? (
        <>
          <strong>已关联练习</strong> ·
          来自已保存的复习安排。勾选完成只更新待办状态，复习表现以作答记录为准。
        </>
      ) : imported ? (
        <>
          <strong>资料待办</strong> ·
          来自归档时保存的资料任务。可在下方核对来源和日期。
        </>
      ) : task.notionPageId || source?.url ? (
        <>
          <strong>关联 Notion</strong> · 可通过来源链接核对原任务。
        </>
      ) : source?.materials?.some((m) => m.origin === "selected") ? (
        "手动关联了资料，关联资料本身不会创建复习计划。"
      ) : (
        "普通待办 · 没有已核实的练习关联。"
      )}
    </p>
  );
}
