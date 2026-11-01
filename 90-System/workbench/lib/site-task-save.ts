import type { Task } from "./workbench-types";
import { equal } from "./tasks.mjs";
import { taskRouteId } from "./workbench-state.mjs";

export type TaskSaveInput = {
  opId: string;
  kind: "create" | "update";
  pageId?: string;
  baseVersion?: string;
  patch: Record<string, unknown>;
};

// Both task entry points require a matching durable receipt and the requested
// fields before confirming. HTTP acceptance alone is never a saved result.
export function confirmedSiteTask(
  status: number,
  reply: unknown,
  input: TaskSaveInput,
  options: { acceptLaterTask?: boolean } = {},
): Task | null {
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) return null;
  const result = reply as {
      saved?: boolean;
      operationId?: string;
      task?: Task;
      committedTask?: Task;
    },
    task = result.task,
    committedTask = result.committedTask ?? task,
    expectedId = input.kind === "create" ? "site_" + input.opId : input.pageId;
  if (
    ![200, 201].includes(status) ||
    result.saved !== true ||
    result.operationId !== input.opId ||
    !task ||
    typeof task.title !== "string" ||
    typeof task.completed !== "boolean" ||
    taskRouteId(task) !== expectedId ||
    typeof task.version !== "string" ||
    !task.version ||
    typeof task.savedAt !== "string" ||
    !Number.isFinite(Date.parse(task.savedAt)) ||
    !committedTask ||
    taskRouteId(committedTask) !== expectedId ||
    typeof committedTask.title !== "string" ||
    typeof committedTask.completed !== "boolean" ||
    typeof committedTask.version !== "string" ||
    !committedTask.version ||
    typeof committedTask.savedAt !== "string" ||
    !Number.isFinite(Date.parse(committedTask.savedAt)) ||
    Object.entries(input.patch).some(
      ([field, value]) => !equal(committedTask[field as keyof Task], value),
    ) ||
    (!options.acceptLaterTask &&
      Object.entries(input.patch).some(
        ([field, value]) => !equal(task[field as keyof Task], value),
      ))
  )
    return null;
  return task;
}
