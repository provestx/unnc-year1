"use client";
import { useLayoutEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type Impact = {
  names: string[];
  questions: number | null;
  warning?: string;
};

// The preflight owns the verified revisions. Dismiss the prompt if that scope
// leaves the screen, without allowing a later selection to approve an old run.
export function useMaterialImpact(active: boolean, scope: string) {
  const [impact, setImpact] = useState<Impact>();
  const decision = useRef<((allow: boolean) => void) | null>(null);
  useLayoutEffect(
    () => () => {
      decision.current?.(false);
      decision.current = null;
      setImpact(undefined);
    },
    [active, scope],
  );
  function ask(details: Impact) {
    if (!active || decision.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      decision.current = resolve;
      setImpact(details);
    });
  }
  function finish(allow: boolean) {
    decision.current?.(allow);
    decision.current = null;
    setImpact(undefined);
  }
  const dialog = impact && (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) finish(false);
      }}
    >
      <AlertDialogContent
        className="material-impact-dialog sm:max-w-xl"
        onKeyDown={(event) => {
          if (event.key === "Escape") event.stopPropagation();
        }}
      >
        <AlertDialogTitle>
          将 {impact.names.length} 份资料移入回收站？
        </AlertDialogTitle>
        <AlertDialogDescription>
          30 天内可从资料回收站恢复。恢复后可继续使用这些资料。
        </AlertDialogDescription>
        <div className="grid gap-4 text-sm leading-relaxed sm:grid-cols-2">
          <section className="min-w-0 space-y-2">
            <h3 className="font-semibold">将被移入回收站</h3>
            <ul
              className="max-h-32 space-y-1 overflow-y-auto rounded-lg bg-muted px-3 py-2 [overflow-wrap:anywhere]"
              aria-label="本次选中的资料"
              tabIndex={0}
            >
              {impact.names.map((name, i) => (
                <li key={i}>{name}</li>
              ))}
            </ul>
            <p>
              同时隐藏
              {impact.questions == null
                ? "关联练习题"
                : " " +
                  impact.questions +
                  " 道关联练习题" +
                  (impact.names.length > 1 ? "（按资料计）" : "")}
              ，以及仅关联这些资料的任务和复测。
            </p>
          </section>
          <section className="min-w-0 space-y-2">
            <h3 className="font-semibold">将保留</h3>
            <ul className="list-disc space-y-1 pl-5">
              <li>上传的原件</li>
              <li>还关联其他资料的任务</li>
              <li>历史练习、已保存的作答和评分。相关练习暂时只读。</li>
            </ul>
          </section>
        </div>
        {impact.warning && (
          <p className="rounded-lg border border-border p-3 text-sm leading-relaxed">
            {impact.warning}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => finish(true)}>
            确认移入回收站
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { ask, dialog };
}
