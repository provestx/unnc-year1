"use client";
import { z } from "zod";
import { CONTRACT_VERSION, uuid } from "../lib/stage2-contracts";
import { boundedLearningJson } from "../lib/learning/response-capacity";
import { useRetainedOperation } from "./use-retained-state";
import { confirmedSiteTask, type TaskSaveInput } from "../lib/site-task-save";
import { taskRouteId } from "../lib/workbench-state.mjs";
import type { Task } from "../lib/workbench-types";
class TaskDeadlineQueue {
  private controller = new AbortController();
  private pending = new Map<string, TaskSaveInput>();
  private reviewPending = new Map<
    string,
    { taskId: string; title: string; due: string | null }
  >();
  private running = new Set<string>();
  constructor(private csrfToken: string) {}
  dispose() {
    this.controller.abort();
  }
  async save(
    task: Task,
    due: string | null,
    allowReview = false,
  ): Promise<Task> {
    if (this.controller.signal.aborted)
      throw Error("账号状态已变化，请重新打开任务。");
    const id = taskRouteId(task);
    if (this.running.has(id)) throw Error("正在确认上次排期，请稍候。");
    const prior = this.pending.get(id);
    if (prior) {
      if (prior.patch.due !== due)
        throw Error("上次排期尚未确认，请先重试原操作。");
      return this.send(id, prior, this.reviewPending.has(id));
    }
    if (
      (task.reviewLink && !allowReview) ||
      task.archived ||
      task.completed ||
      !task.version ||
      !taskRouteId(task)
    )
      throw Error("此任务当前无法快捷排期。");
    if (
      due !== null &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(due) ||
        new Date(due + "T00:00:00Z").toISOString().slice(0, 10) !== due)
    )
      throw Error("请选择有效日期。");
    const request = {
      kind: "update" as const,
      pageId: taskRouteId(task),
      baseVersion: task.version,
      patch: { due },
    };
    const input = {
      ...request,
      opId: crypto.randomUUID(),
    };
    this.pending.set(id, input);
    if (allowReview && task.reviewLink)
      this.reviewPending.set(id, { taskId: id, title: task.title, due });
    return this.send(id, input, false);
  }
  pendingReviews() {
    return [...this.reviewPending.values()].map((row) => ({ ...row }));
  }
  async retryReview(id: string): Promise<Task> {
    if (this.controller.signal.aborted)
      throw Error("账号状态已变化，请重新打开任务。");
    if (this.running.has(id)) throw Error("正在确认上次排期，请稍候。");
    const input = this.pending.get(id);
    if (!input || !this.reviewPending.has(id))
      throw Error("没有待确认的复习排期。");
    return this.send(id, input, true);
  }
  private async send(
    id: string,
    input: TaskSaveInput,
    acceptLaterTask: boolean,
  ): Promise<Task> {
    this.running.add(id);
    try {
      const response = await fetch("/api/local/v2/tasks/save", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": this.csrfToken,
        },
        body: JSON.stringify(input),
        signal: AbortSignal.any([
          this.controller.signal,
          AbortSignal.timeout(25000),
        ]),
      });
      if (response.status === 401)
        window.dispatchEvent(new Event("workbench-auth-expired"));
      const body = await boundedLearningJson(response);
      const denial = z
        .object({
          contractVersion: z.literal(CONTRACT_VERSION),
          error: z
            .object({
              code: z.enum([
                "AUTH_REQUIRED",
                "FORBIDDEN",
                "INVALID_INPUT",
                "REVISION_CONFLICT",
                "IDEMPOTENCY_CONFLICT",
                "NOT_FOUND",
              ]),
              retryable: z.literal(false),
              requestId: uuid,
            })
            .strict(),
        })
        .strict()
        .safeParse(body);
      const statuses: Record<string, number[]> = {
        AUTH_REQUIRED: [401],
        FORBIDDEN: [403],
        INVALID_INPUT: [400, 422],
        REVISION_CONFLICT: [409],
        IDEMPOTENCY_CONFLICT: [409],
        NOT_FOUND: [404],
      };
      if (
        denial.success &&
        statuses[denial.data.error.code].includes(response.status)
      ) {
        this.pending.delete(id);
        this.reviewPending.delete(id);
        throw Object.assign(
          Error(
            response.status === 409
              ? "任务已更新，请刷新列表后再安排。"
              : "此次排期未保存，请核对任务状态。",
          ),
          { definite: true },
        );
      }
      const saved = confirmedSiteTask(response.status, body, input, {
        acceptLaterTask,
      });
      if (!saved) throw Error("排期结果尚未确认，请重试原操作。");
      if (this.controller.signal.aborted) throw Error("账号状态已变化。");
      this.pending.delete(id);
      this.reviewPending.delete(id);
      return saved;
    } catch (error) {
      if (error && typeof error === "object" && "definite" in error)
        throw error;
      throw Error("排期结果尚未确认，请重试原操作。");
    } finally {
      this.running.delete(id);
    }
  }
}
export function useTaskDeadlineMutation(
  accountId: string,
  csrfToken: string,
  onChanged: () => void,
) {
  const queue = useRetainedOperation(
    `tasks:deadline-mutation:${accountId}:${csrfToken}`,
    () => new TaskDeadlineQueue(csrfToken),
    (q) => q.dispose(),
  );
  const mutate = async (
    task: Task,
    due: string | null,
    allowReview = false,
  ) => {
    try {
      const saved = await queue.save(task, due, allowReview);
      onChanged();
      return saved;
    } catch (error) {
      if (error && typeof error === "object" && "definite" in error)
        onChanged();
      throw error;
    }
  };
  return Object.assign(mutate, {
    pendingReviews: () => queue.pendingReviews(),
    retryReview: async (id: string) => {
      try {
        const saved = await queue.retryReview(id);
        onChanged();
        return saved;
      } catch (error) {
        if (error && typeof error === "object" && "definite" in error)
          onChanged();
        throw error;
      }
    },
  });
}
