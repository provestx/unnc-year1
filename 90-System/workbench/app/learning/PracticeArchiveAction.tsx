"use client";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { taskRouteId } from "../../lib/workbench-state.mjs";
import type { Task } from "../../lib/workbench-types";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";

export function PracticeArchiveAction({
  disabled,
  readOnly,
  sessionId,
  materialVersionId,
  principal,
  tasks,
  onConfirm,
}: {
  disabled: boolean;
  readOnly: boolean;
  sessionId: string;
  materialVersionId?: string;
  principal?: TrustedPrincipal;
  tasks?: Task[];
  onConfirm: (reviews: Task[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [cancel, setCancel] = useState(true);
  const linked = tasks?.filter(
    (t) =>
      !t.completed &&
      !t.archived &&
      t.reviewLink?.sessionId === sessionId &&
      t.reviewLink.materialVersionId === materialVersionId,
  );
  const available =
    principal?.kind === "account" &&
    principal.dataOwner === principal.accountId &&
    principal.capabilities.includes("own:tasks:write") &&
    linked?.every((t) => !!t.version && !!taskRouteId(t));
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setCancel(true);
          setOpen(true);
        }}
      >
        <ControlIcon icon={Trash2} />
        移入回收站
      </button>
      {open && (
        <AlertDialog open onOpenChange={setOpen}>
          <AlertDialogContent className="saved-practice-delete">
            <AlertDialogTitle>将这份练习移入回收站？</AlertDialogTitle>
            <AlertDialogDescription>
              {readOnly
                ? "原资料当前不可用。只有在 30 天内恢复原资料，才有机会恢复这份练习。若资料无法恢复，练习也可能无法找回。"
                : "原资料保留，练习和作答可在 30 天内恢复。"}
            </AlertDialogDescription>
            {!linked || (linked.length > 0 && !available) ? (
              <p>
                暂时无法一起处理关联复习。可前往任务中心，筛选复习待办后取消安排。
              </p>
            ) : (
              linked.length > 0 && (
                <>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={cancel}
                      onChange={(e) => setCancel(e.target.checked)}
                    />
                    同时取消关联复习（{linked.length} 项）
                  </label>
                  <p>
                    {cancel
                      ? "取消的复习可在任务中心的回收站恢复。"
                      : "复习待办将保留，可在任务中心调整。"}
                  </p>
                </>
              )
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>保留练习</AlertDialogCancel>
              <AlertDialogAction
                disabled={disabled}
                onClick={() =>
                  onConfirm(available && cancel ? (linked ?? []) : [])
                }
              >
                确认移入回收站
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
