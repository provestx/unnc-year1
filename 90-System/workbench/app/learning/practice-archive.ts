"use client";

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
  async start(
    id: string,
    revision: string,
    entry?: LearningHistory[number],
    position?: number,
    materialVersionId?: string,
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

export function confirmPracticeArchive(readOnly: boolean) {
  return window.confirm(
    (readOnly
      ? "删除这份练习记录？原资料和作答会保留，当前资料不可用时暂不能恢复。"
      : "删除这份练习记录？原资料和作答会保留，记录可在保留期内恢复。") +
      "已安排的复习不会取消，可能暂时从日历隐藏。可到任务中心改期或取消。",
  );
}
