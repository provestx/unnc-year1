"use client";
import { TaskPracticeSource } from "./task-practice-source";
import type { TaskDetailResponse } from "@/lib/task-detail-types";
import { useState } from "react";
import { RefreshCw, Unlink } from "lucide-react";
import { ControlIcon } from "../components/control-icon";
import {
  STORAGE_UNAVAILABLE,
  useStorageSnapshot,
} from "@/hooks/use-storage-snapshot";
import { z } from "zod";
import { invalidatePrivateReads } from "@/lib/device-result-cache";

const attemptSchema = z
  .object({
    opId: z.string().uuid(),
    materialVersionId: z.string().uuid(),
    baseVersion: z.string().min(1).max(200),
  })
  .strict();
type Attempt = z.infer<typeof attemptSchema>;
type Props = {
  accountId: string;
  csrfToken: string;
  taskId: string;
  version: string;
  source: TaskDetailResponse["source"];
  title: string;
  hasReview: boolean;
  onSaved: () => void;
  onMaterial?: (materialVersionId: string, courseId: string) => void;
};

// Only user-selected links are removable. Keep an unknown operation ID until
// the same receipt is confirmed; a replay must not reverse a later re-link.
export function TaskMaterialUnlink({
  accountId,
  csrfToken,
  taskId,
  version,
  source,
  title,
  hasReview,
  onSaved,
  onMaterial,
}: Props) {
  const storageKey = `task-material-unlink:v1:${accountId}:${taskId}`;
  const snapshot = useStorageSnapshot("local", storageKey);
  let storedAttempt: Attempt | null = null;
  let unavailable = snapshot === STORAGE_UNAVAILABLE;
  if (typeof snapshot === "string" && snapshot) {
    try {
      storedAttempt = attemptSchema.parse(JSON.parse(snapshot));
    } catch {
      unavailable = true;
    }
  }
  const [override, setOverride] = useState<{
    key: string;
    value: Attempt | null;
  } | null>(null);
  const pending = override?.key === storageKey ? override.value : storedAttempt;
  const setPending = (value: Attempt | null) =>
    setOverride({ key: storageKey, value });
  const loadedKey = snapshot === undefined ? "" : storageKey;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageKey, setMessageKey] = useState(storageKey);
  if (messageKey !== storageKey) {
    setMessageKey(storageKey);
    setMessage("");
  }
  const run = async (materialVersionId: string) => {
    if (busy || unavailable || loadedKey !== storageKey) return;
    const attempt = pending ?? {
      opId: crypto.randomUUID(),
      materialVersionId,
      baseVersion: version,
    };
    try {
      localStorage.setItem(storageKey, JSON.stringify(attempt));
    } catch {
      setMessage("浏览器本地缓存不可用，请关闭无痕模式后重试。");
      return;
    }
    setPending(attempt);
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/local/v2/tasks/save", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify({
          kind: "unlink-material",
          opId: attempt.opId,
          pageId: taskId,
          baseVersion: attempt.baseVersion,
          materialVersionId: attempt.materialVersionId,
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (response.status === 409 || response.status === 422) {
        setMessage(
          "原操作结果仍待确认；关联状态可能已变化，请先查看当前关联，再重试核对原操作。",
        );
        onSaved();
        return;
      }
      if (!response.ok) throw Error();
      const result = z
        .object({
          saved: z.literal(true),
          operationId: z.string(),
          taskId: z.string(),
          materialVersionId: z.string(),
        })
        .passthrough()
        .parse(await response.json());
      if (
        result.operationId !== attempt.opId ||
        result.taskId !== taskId ||
        result.materialVersionId !== attempt.materialVersionId
      )
        throw Error();
      localStorage.removeItem(storageKey);
      setPending(null);
      invalidatePrivateReads(accountId, ["tasks:", "learning:"]);
      setMessage("操作已确认，正在更新当前关联。");
      onSaved();
    } catch {
      setMessage("移除结果尚未确认，请重试以核对原操作。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {unavailable && (
        <p role="alert">本地状态暂不可用，请刷新页面后核对当前关联。</p>
      )}
      {message && <p role="status">{message}</p>}
      {pending && (
        <button
          type="button"
          disabled={busy || unavailable || loadedKey !== storageKey}
          onClick={() => void run(pending.materialVersionId)}
        >
          <ControlIcon icon={RefreshCw} />
          重试确认移除
        </button>
      )}
      <TaskPracticeSource
        onMaterial={onMaterial}
        title={title}
        source={source}
        hasReview={hasReview}
        renderRemove={(id, name) =>
          source.state === "ready" &&
          !pending && (
            <button
              type="button"
              aria-label={`移除关联 · ${name}`}
              disabled={busy || unavailable || loadedKey !== storageKey}
              onClick={() => void run(id)}
            >
              <ControlIcon icon={Unlink} />
              移除关联
            </button>
          )
        }
      />
    </>
  );
}
