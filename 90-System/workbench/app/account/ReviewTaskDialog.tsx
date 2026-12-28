"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { taskDuePresentation } from "@/lib/task-due-time.mjs";
import type { Task } from "@/lib/workbench-types";
import { useTaskDeadlineMutation } from "@/hooks/use-task-deadline-mutation";

type Schedule = (
  task: Task,
  due: string | null,
  cancel?: boolean,
) => Promise<Task>;

export function ReviewTaskDialog({
  task,
  onSchedule,
  available,
  onBlockChange,
  onClose,
}: {
  task: Task;
  onSchedule: Schedule;
  available: boolean;
  onBlockChange?: (blocked: boolean) => void;
  onClose: () => void;
}) {
  const [date, setDate] = useState(taskDuePresentation(task.due)?.date ?? "");
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [failed, setFailed] = useState<{
    message: string;
    cancel: boolean;
    due: string | null;
  } | null>(null);
  useEffect(() => () => onBlockChange?.(false), [onBlockChange]);
  async function save(due: string | null, cancel = false) {
    if (sending.current || !available) return;
    sending.current = true;
    setBusy(true);
    onBlockChange?.(true);
    setFailed(null);
    try {
      await onSchedule(task, due, cancel);
      onClose();
    } catch (error) {
      setFailed({
        due,
        cancel,
        message:
          error instanceof Error ? error.message : "保存尚未确认，请重试。",
      });
    } finally {
      sending.current = false;
      setBusy(false);
      onBlockChange?.(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) onClose();
      }}
    >
      <DialogContent
        className="paper-workbench short-form-card"
        closeButtonLabel="关闭日期调整"
      >
        <DialogHeader>
          <DialogTitle>调整复习日期</DialogTitle>
          <DialogDescription>
            {task.title} ·
            选择日期后自动保存。取消安排会保留作答，可在已归档中恢复。
          </DialogDescription>
        </DialogHeader>
        <label>
          复习日期
          <input
            type="date"
            value={date}
            disabled={busy || !available}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setDate(next);
              if (next && event.currentTarget.validity.valid) void save(next);
            }}
          />
        </label>
        <div className="short-form-actions">
          <Button
            type="button"
            variant="outline"
            disabled={busy || !available}
            onClick={() => void save(null)}
          >
            改为未定日
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || !available}
            onClick={() => void save(null, true)}
          >
            取消安排
          </Button>
        </div>
        {!available && <p role="status">任务来源未确认，请稍候或刷新。</p>}
        {busy && <p role="status">正在保存…</p>}
        {failed && (
          <div role="alert">
            {failed.message}
            <Button
              type="button"
              disabled={!available}
              onClick={() => void save(failed.due, failed.cancel)}
            >
              重试{failed.cancel ? "取消安排" : "改期"}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ReviewTaskAction({
  task,
  accountId,
  csrfToken,
  onChanged,
  disabled,
}: {
  task: Task;
  accountId: string;
  csrfToken: string;
  onChanged: () => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const mutate = useTaskDeadlineMutation(accountId, csrfToken, onChanged);
  if (!task.reviewLink || task.completed || task.archived || !task.version)
    return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <CalendarDays aria-hidden="true" size={16} />
        调整日期或取消安排
      </Button>
      {open && (
        <ReviewTaskDialog
          task={task}
          available={!disabled}
          onSchedule={(task, date, cancel) => mutate(task, date, true, cancel)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
