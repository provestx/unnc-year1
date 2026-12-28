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
import { taskRouteId } from "@/lib/workbench-state.mjs";
import type { Task } from "@/lib/workbench-types";
import "../short-form-cards.css";
import { TaskScheduleDate } from "./TaskScheduleDate";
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
  // The edited date belongs to the version the student saw on opening.
  // A background refresh must not silently rebase it onto a newer task.
  const [original] = useState(() => ({ ...task }));
  const changed =
    taskRouteId(task) !== taskRouteId(original) ||
    task.version !== original.version ||
    task.due !== original.due;
  const disabled = !available || changed;
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [failed, setFailed] = useState<{
    message: string;
    cancel: boolean;
    due: string | null;
  } | null>(null);
  useEffect(() => () => onBlockChange?.(false), [onBlockChange]);
  async function save(due: string | null, cancel = false) {
    if (sending.current || disabled) return;
    sending.current = true;
    setBusy(true);
    onBlockChange?.(true);
    setFailed(null);
    try {
      await onSchedule(original, due, cancel);
      onBlockChange?.(false);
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
        className="paper-workbench short-form-card course-manage-dialog"
        closeButtonLabel="关闭日期调整"
      >
        <DialogHeader>
          <DialogTitle>调整复习日期</DialogTitle>
          <DialogDescription>
            {task.title}。
            {task.reviewLink &&
              "取消安排后，作答会保留，可从回收站恢复复习安排。"}
          </DialogDescription>
        </DialogHeader>
        <TaskScheduleDate
          label="复习日期"
          initialDate={taskDuePresentation(original.due)?.date ?? ""}
          disabled={busy || disabled}
          onEdit={() => onBlockChange?.(true)}
          onSave={(next) => void save(next)}
        />
        <div className="short-form-actions">
          {!task.reviewLink ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy || disabled}
              onClick={() => void save(null)}
            >
              改为未定日
            </Button>
          ) : (
            <Button
              type="button"
              variant="destructive"
              disabled={busy || disabled}
              onClick={() => void save(null, true)}
            >
              取消安排
            </Button>
          )}
        </div>
        {!available ? (
          <p role="status">任务来源未确认，请稍候或刷新。</p>
        ) : changed ? (
          <p role="alert">
            复习安排已更新，最新日期为
            {taskDuePresentation(task.due)?.date ?? "未定日"}
            。请关闭后重新打开核对日期。
          </p>
        ) : null}
        {busy && <p role="status">正在保存…</p>}
        {failed && (
          <div role="alert">
            <p>{failed.message}</p>
            <Button
              type="button"
              disabled={disabled}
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
        改期或取消安排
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
