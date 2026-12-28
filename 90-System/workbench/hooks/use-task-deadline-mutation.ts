"use client";
import { z } from "zod";
import { useEffect, useState } from "react";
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
    { taskId: string; title: string; due: string | null; cancel?: boolean }
  >();
  private running = new Set<string>();
  // A restored request may have been sent before the page closed.
  private uncertain = new Set<string>();
  private loaded = false;
  private storageError = "";
  private readonly storageKey: string;
  constructor(
    private csrfToken: string,
    private accountId: string,
  ) {
    this.storageKey = `review-deadline-pending:v1:${accountId}`;
  }
  load() {
    if (this.loaded || typeof window === "undefined") return;
    this.loaded = true;
    try {
      const raw = window.sessionStorage.getItem(this.storageKey);
      if (raw === null) return;
      const schema = z
        .array(
          z
            .object({
              taskId: z.string().min(1).max(256),
              input: z
                .object({
                  kind: z.literal("update"),
                  pageId: z.string().min(1).max(256),
                  baseVersion: z.string().min(1).max(512),
                  patch: z
                    .object({
                      due: z
                        .string()
                        .regex(/^\d{4}-\d{2}-\d{2}$/)
                        .nullable(),
                    })
                    .strict()
                    .or(z.object({ archived: z.literal(true) }).strict()),
                  opId: uuid,
                })
                .strict(),
            })
            .strict(),
        )
        .max(100);
      const rows = schema.parse(JSON.parse(raw));
      if (
        new Set(rows.map((row) => row.taskId)).size !== rows.length ||
        rows.some((row) => row.taskId !== row.input.pageId)
      )
        throw Error("invalid pending operation");
      for (const row of rows) {
        this.pending.set(row.taskId, row.input);
        this.uncertain.add(row.taskId);
        this.reviewPending.set(row.taskId, {
          taskId: row.taskId,
          title: "复习任务",
          due: "due" in row.input.patch ? row.input.patch.due : null,
          cancel: "archived" in row.input.patch,
        });
      }
    } catch {
      this.storageError =
        "待确认排期的本地记录不可读取，请勿重复安排；请在原页面核对或恢复浏览器存储。";
    }
  }
  private persist() {
    try {
      const rows = [...this.reviewPending.keys()].map((taskId) => ({
        taskId,
        input: this.pending.get(taskId),
      }));
      window.sessionStorage.setItem(this.storageKey, JSON.stringify(rows));
      return true;
    } catch {
      this.storageError =
        "无法保存待确认排期，请保持此页面打开并核对浏览器存储。";
      return false;
    }
  }
  storageWarning() {
    return this.storageError;
  }
  dispose() {
    this.controller.abort();
  }
  async save(
    task: Task,
    due: string | null,
    allowReview = false,
    cancel = false,
  ): Promise<Task> {
    this.load();
    if (this.controller.signal.aborted)
      throw Error("账号状态已变化，请重新打开任务。");
    const id = taskRouteId(task);
    if (this.running.has(id)) throw Error("正在确认上次排期，请稍候。");
    const prior = this.pending.get(id);
    if (prior) {
      if (cancel ? prior.patch.archived !== true : prior.patch.due !== due)
        throw Error("上次排期尚未确认，请先重试原操作。");
      return this.send(id, prior, this.reviewPending.has(id));
    }
    if (allowReview && this.storageError) throw Error(this.storageError);
    if (
      (cancel && (!allowReview || !task.reviewLink || due !== null)) ||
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
      patch: cancel ? { archived: true } : { due },
    };
    const input = {
      ...request,
      opId: crypto.randomUUID(),
    };
    this.pending.set(id, input);
    if (allowReview && task.reviewLink)
      this.reviewPending.set(id, {
        taskId: id,
        title: task.title,
        due,
        cancel,
      });
    if (this.reviewPending.has(id) && !this.persist()) {
      this.pending.delete(id);
      this.reviewPending.delete(id);
      throw Error(this.storageError);
    }
    return this.send(id, input, false);
  }
  pendingReviews() {
    return [...this.reviewPending.values()].map((row) => ({ ...row }));
  }
  async retryReview(id: string): Promise<Task> {
    this.load();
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
    const wasUncertain = this.uncertain.has(id);
    try {
      if (wasUncertain && this.reviewPending.has(id)) {
        const identity = await fetch("/api/local/v2/me", {
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.any([
            this.controller.signal,
            AbortSignal.timeout(25000),
          ]),
        });
        const body = await boundedLearningJson(identity);
        const verified = z
          .object({
            contractVersion: z.literal(CONTRACT_VERSION),
            kind: z.literal("account"),
            accountId: uuid,
            dataOwner: uuid,
          })
          .passthrough()
          .safeParse(body);
        if (
          !identity.ok ||
          !verified.success ||
          verified.data.accountId !== this.accountId ||
          verified.data.dataOwner !== this.accountId
        ) {
          if (identity.status === 401)
            window.dispatchEvent(new Event("workbench-auth-expired"));
          throw Object.assign(
            Error("原排期结果尚未确认，请重新登录同一账号后核对。"),
            { pending: true },
          );
        }
      }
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
        if (wasUncertain && denial.data.error.code !== "REVISION_CONFLICT") {
          if (response.status === 401)
            window.dispatchEvent(new Event("workbench-auth-expired"));
          throw Object.assign(
            Error(
              response.status === 401 || response.status === 403
                ? "原排期结果尚未确认，请重新登录同一账号后核对。"
                : "原排期结果尚未确认，请核对账号和任务后重试原操作。",
            ),
            { pending: true },
          );
        }
        const wasReview = this.reviewPending.has(id);
        this.pending.delete(id);
        this.reviewPending.delete(id);
        this.uncertain.delete(id);
        if (wasReview) this.persist();
        if (response.status === 401)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        throw Object.assign(
          Error(
            response.status === 409
              ? "任务已更新，请刷新列表后再安排。"
              : "此次排期未保存，请核对任务状态。",
          ),
          { definite: true },
        );
      }
      if (response.status === 401)
        window.dispatchEvent(new Event("workbench-auth-expired"));
      const saved = confirmedSiteTask(response.status, body, input, {
        acceptLaterTask,
      });
      if (!saved) throw Error("排期结果尚未确认，请重试原操作。");
      if (this.controller.signal.aborted) throw Error("账号状态已变化。");
      const wasReview = this.reviewPending.has(id);
      this.pending.delete(id);
      this.reviewPending.delete(id);
      this.uncertain.delete(id);
      if (wasReview) this.persist();
      return saved;
    } catch (error) {
      if (error && typeof error === "object" && "definite" in error)
        throw error;
      this.uncertain.add(id);
      if (error && typeof error === "object" && "pending" in error) throw error;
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
    () => new TaskDeadlineQueue(csrfToken, accountId),
    (q) => q.dispose(),
  );
  const [, updateLoaded] = useState(0);
  useEffect(() => {
    queue.load();
    let live = true;
    queueMicrotask(() => {
      if (live) updateLoaded((value) => value + 1);
    });
    return () => {
      live = false;
    };
  }, [queue]);
  const mutate = async (
    task: Task,
    due: string | null,
    allowReview = false,
    cancel = false,
  ) => {
    try {
      const saved = await queue.save(task, due, allowReview, cancel);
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
    storageWarning: () => queue.storageWarning(),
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
