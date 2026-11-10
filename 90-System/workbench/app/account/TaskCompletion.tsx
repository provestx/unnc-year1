"use client";
import { useEffect, useId, useRef, useState } from "react";
import { beginPending } from "@/hooks/use-action-pending";
import { ActionPendingLabel } from "@/components/action-control";
import { actionPendingProps } from "@/lib/action-feedback";
import type { Task } from "@/lib/workbench-types";
import { taskRouteId } from "@/lib/workbench-state.mjs";
import { confirmedSiteTask, type TaskSaveInput } from "@/lib/site-task-save";
import { uuid, type TrustedPrincipal } from "@/lib/stage2-contracts";

export function TaskCompletion({
  task,
  principal,
  csrfToken,
  onSaved,
  checkbox = false,
}: {
  task: Task;
  checkbox?: boolean;
  principal?: TrustedPrincipal | null;
  csrfToken?: string;
  onSaved: () => void;
}) {
  const controlId = useId();
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [settled, setSettled] = useState<{ task: Task; base?: string } | null>(
    null,
  );
  const [conflict, setConflict] = useState(false);
  const [conflictVersion, setConflictVersion] = useState<string>();
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<TaskSaveInput | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const allowed =
    principal?.kind === "account" &&
    principal.dataOwner === principal.accountId &&
    uuid.safeParse(principal.accountId).success &&
    principal.capabilities.includes("own:tasks:write") &&
    !!csrfToken &&
    !!task.version &&
    !!taskRouteId(task) &&
    !task.archived;
  async function save() {
    if (!allowed || request.current) return;
    if (conflict && attempt.current?.baseVersion === task.version) {
      onSaved();
      return;
    }
    if (conflict) {
      attempt.current = null;
      setConflict(false);
    }
    const controller = new AbortController();
    request.current = controller;
    const input = (attempt.current ??= {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: taskRouteId(task),
      baseVersion: task.version,
      patch: { completed: !task.completed },
    });
    beginPending(() => {
      setBusy(true);
      setMessage("");
    });
    try {
      const response = await fetch("/api/local/v2/tasks/save", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken!,
        },
        body: JSON.stringify(input),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(25000),
        ]),
      });
      if (response.status === 401)
        window.dispatchEvent(new Event("workbench-auth-expired"));
      if (response.status === 409) {
        setConflict(true);
        setConflictVersion(task.version);
        setMessage("任务已更新，请读取最新状态后再操作。");
        return;
      }
      const saved = confirmedSiteTask(
        response.status,
        await response.json(),
        input,
        { acceptLaterTask: true },
      );
      if (!saved) throw Error();
      if (!controller.signal.aborted) {
        attempt.current = null;
        setUnconfirmed(false);
        setSettled({ task: saved, base: input.baseVersion });
        setMessage(
          saved.completed !== input.patch.completed
            ? "原操作已保存，任务随后又有更新，请核对当前状态。"
            : saved.completed
              ? "已完成，已保存到网站。"
              : "已重新打开。",
        );
        onSaved();
      }
    } catch {
      if (!controller.signal.aborted) {
        setUnconfirmed(true);
        setMessage("保存尚未确认。请重试同一操作，或刷新后核对。");
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  if (!allowed) return null;
  return (
    <div className="task-completion">
      {checkbox ? (
        <label className="task-completion-check" htmlFor={controlId}>
          <input
            id={controlId}
            aria-label={`${task.completed ? "重新打开任务" : "完成任务"}：${task.title}`}
            type="checkbox"
            checked={
              settled && settled.base === task.version
                ? settled.task.completed
                : task.completed
            }
            disabled={busy || !!(settled && settled.base === task.version)}
            onChange={() => void save()}
          />
          <span>
            {busy
              ? "正在保存…"
              : conflict && conflictVersion === task.version
                ? "读取最新任务"
                : unconfirmed
                  ? "重试确认"
                  : task.completed
                    ? "已完成"
                    : "完成任务"}
          </span>
        </label>
      ) : (
        <button
          type="button"
          disabled={busy || !!(settled && settled.base === task.version)}
          {...actionPendingProps(busy)}
          onClick={() => void save()}
        >
          <ActionPendingLabel pending={busy} pendingLabel="正在保存…">
            {conflict && conflictVersion === task.version
              ? "读取最新任务"
              : settled && settled.base === task.version
                ? "已保存，正在更新…"
                : unconfirmed
                  ? "重试确认"
                  : task.completed
                    ? "重新打开"
                    : "标记完成"}
          </ActionPendingLabel>
        </button>
      )}
      {message && <p role="status">{message}</p>}
      {settled && settled.base === task.version && (
        <button type="button" onClick={onSaved}>
          刷新任务列表
        </button>
      )}
    </div>
  );
}
