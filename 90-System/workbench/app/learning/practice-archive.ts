"use client";

import { taskRouteId } from "../../lib/workbench-state.mjs";
import type { Task } from "../../lib/workbench-types";
import { confirmedSiteTask } from "../../lib/site-task-save";
import { privateWriteCoordinator } from "../../lib/private-write-coordinator";
import { invalidatePrivateReads } from "../../lib/device-result-cache";
import { useEffect, useState } from "react";
import { useRetainedOperation } from "../../hooks/use-retained-state";
import { removeResourceResults } from "../../lib/device-result-cache";
import {
  createLearningClient,
  LearningClientError,
  LearningMutationQueue,
  type LearningHistory,
} from "../../lib/learning/client";
import {
  learningArchiveBlockedMessage,
  type LearningSession,
} from "../../lib/learning/domain";

type ArchiveState = {
  phase: "pending" | "failed" | "conflict" | "complete";
  reviews?: Task[];
  reviewNotice?: string;
  revision: string;
  queue: LearningMutationQueue;
  session?: LearningSession;
  message?: string;
  entry?: LearningHistory[number];
  position?: number;
  materialVersionId?: string;
};

class PracticeArchiveOperations {
  readonly items = new Map<string, ArchiveState>();
  readonly listeners = new Set<() => void>();
  private controller = new AbortController();
  constructor(
    private accountId: string,
    private csrfToken: string,
  ) {}
  dispose() {
    this.controller.abort();
    this.listeners.clear();
  }
  private notify() {
    for (const listener of this.listeners) listener();
  }
  forget(id: string) {
    this.items.delete(id);
    this.notify();
  }
  completed() {
    return new Map(
      [...this.items].filter(([, item]) => item.phase === "complete"),
    );
  }
  acceptHistory(rows: LearningHistory, started: Map<string, ArchiveState>) {
    let changed = false;
    for (const row of rows) {
      const item = started.get(row.sessionId);
      if (
        !item?.session ||
        this.items.get(row.sessionId) !== item ||
        item.phase !== "complete"
      )
        continue;
      if (
        (row.state === "archived" && row.revision === item.session.revision) ||
        (row.state === "active" &&
          row.revision !== item.revision &&
          row.revision !== item.session.revision &&
          row.updatedAt >= item.session.updatedAt)
      ) {
        this.items.delete(row.sessionId);
        changed = true;
      }
    }
    if (changed) this.notify();
  }
  private async cancelLinked(
    session: LearningSession,
    reviews: Task[],
    refresh?: () => void,
  ) {
    const finish = privateWriteCoordinator.begin(
      JSON.stringify([this.accountId, this.csrfToken]),
      ["tasks:"],
    );
    let count = 0;
    try {
      for (const task of reviews) {
        const link = task.reviewLink;
        const selection = session.source.selection;
        const pageId = taskRouteId(task);
        if (
          !pageId ||
          !task.version ||
          !link ||
          link.version !== 1 ||
          task.archived ||
          task.completed ||
          link.sessionId !== session.sessionId ||
          link.materialVersionId !== selection.materialVersionId ||
          link.setId !== selection.setId ||
          link.setRevision !== selection.setRevision ||
          !selection.questionIds.includes(link.questionId) ||
          !session.source.questions.some(
            (q) => q.questionId === link.questionId,
          ) ||
          !session.answers.some(
            (a) =>
              a.answerId === link.answerId && a.questionId === link.questionId,
          ) ||
          this.controller.signal.aborted
        )
          break;
        const input = {
          kind: "update" as const,
          opId: crypto.randomUUID(),
          pageId,
          baseVersion: task.version,
          patch: { archived: true },
        };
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
        const receipt = (await response.json()) as { committedTask?: Task };
        const saved = confirmedSiteTask(response.status, receipt, input);
        const matches = (current: Task["reviewLink"]) =>
          current?.version === link.version &&
          current.sessionId === link.sessionId &&
          current.materialVersionId === link.materialVersionId &&
          current.setId === link.setId &&
          current.setRevision === link.setRevision &&
          current.questionId === link.questionId &&
          current.answerId === link.answerId;
        if (
          !saved?.archived ||
          !matches(saved.reviewLink) ||
          (receipt.committedTask && !matches(receipt.committedTask.reviewLink))
        )
          break;
        count++;
      }
    } catch {
      /* A missing task receipt must not replay the practice archive. */
    } finally {
      finish();
      if (!this.controller.signal.aborted) {
        invalidatePrivateReads(this.accountId, ["tasks:"]);
        refresh?.();
      }
    }
    if (count !== reviews.length)
      return `练习已移入回收站，已确认取消 ${count}/${reviews.length} 项复习。请在任务中心核对其余安排。`;
  }
  async start(
    id: string,
    revision: string,
    entry?: LearningHistory[number],
    position?: number,
    materialVersionId?: string,
    reviews?: Task[],
    refresh?: () => void,
  ) {
    const prior = this.items.get(id);
    if (prior?.phase === "pending" || prior?.phase === "complete") return;
    let item = prior;
    if (!item) {
      const client = createLearningClient({
        accountId: this.accountId,
        csrfToken: this.csrfToken,
        signal: this.controller.signal,
        fetch: (input, init) =>
          fetch(input, {
            ...init,
            signal: AbortSignal.any([
              this.controller.signal,
              AbortSignal.timeout(15000),
            ]),
          }),
      });
      item = {
        phase: "pending",
        revision,
        queue: new LearningMutationQueue(client),
        entry,
        position,
        materialVersionId:
          materialVersionId ?? entry?.summary?.materialVersionId,
      };
      this.items.set(id, item);
    }
    // A retry reuses only the review choices that accompanied this write.
    if (!item.queue.hasPending && item.phase !== "conflict")
      item.reviews = reviews;
    if (item.phase === "conflict") {
      item.phase = "pending";
      this.notify();
      try {
        const current = await item.queue.recoverConflict();
        item.revision = current.revision;
        if (current.state === "archived") {
          item.phase = "complete";
          item.session = current;
          removeResourceResults(this.accountId, id);
        } else {
          item.phase = "failed";
          item.message = "记录已更新，请再次点击删除。";
        }
      } catch {
        item.phase = "conflict";
        item.message = "记录更新状态暂未读取，请重试。";
      }
      this.notify();
      return;
    }
    item.phase = "pending";
    item.message = undefined;
    this.notify();
    try {
      const result = item.queue.hasPending
        ? await item.queue.retry()
        : await item.queue.perform("archive", {
            sessionId: id,
            expectedRevision: item.revision,
          });
      if (result.session.state !== "archived")
        throw new Error("unexpected archive state");
      // Keep partial task results with this revision's archive. Restoration
      // and confirmed history reconciliation retire the entire item.
      item.reviewNotice = item.reviews?.length
        ? await this.cancelLinked(result.session, item.reviews, refresh)
        : undefined;
      item.phase = "complete";
      item.session = result.session;
      removeResourceResults(this.accountId, id);
    } catch (failure) {
      item.phase = item.queue.hasConflict ? "conflict" : "failed";
      item.message =
        failure instanceof LearningClientError &&
        failure.code === "ARCHIVE_BLOCKED"
          ? learningArchiveBlockedMessage
          : item.queue.hasConflict
            ? "记录已变化，请刷新后再决定是否删除。"
            : item.queue.hasPending
              ? "删除结果尚未确认，记录仍显示。请重试确认。"
              : "删除未完成，请重试。";
    }
    this.notify();
  }
}
const dispose = (scope: PracticeArchiveOperations) => scope.dispose();
export function usePracticeArchive(accountId: string, csrfToken: string) {
  const operations = useRetainedOperation(
    `learning:archive:${accountId}:${csrfToken}`,
    () => new PracticeArchiveOperations(accountId, csrfToken),
    dispose,
  );
  const [, render] = useState(0);
  useEffect(() => {
    const update = () => render((n) => n + 1);
    operations.listeners.add(update);
    return () => {
      operations.listeners.delete(update);
    };
  }, [operations]);
  return operations;
}
