"use client";
import { useId } from "react";
import { Play } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { Button } from "../../components/ui/button";
import { ActionPendingLabel } from "../../components/action-control";
import { useStartReview } from "./useStartReview";
import { actionPendingProps } from "../../lib/action-feedback";
import "./review-surface.css";
export function ReviewLinkedTaskStart({
  accountId,
  csrfToken,
  sessionId,
  answerId,
  compact = false,
  onOpen,
}: {
  accountId: string;
  csrfToken: string;
  sessionId: string;
  answerId: string;
  compact?: boolean;
  onOpen: (sessionId: string) => void;
}) {
  const hint = useId();
  const { startReview, busy, error } = useStartReview({
    accountId,
    csrfToken,
    onOpen,
  });
  const start = (
    <Button
      size={compact ? "sm" : "default"}
      aria-describedby={compact ? undefined : hint}
      disabled={busy}
      {...actionPendingProps(busy)}
      onClick={() => void startReview(sessionId, answerId)}
    >
      <ControlIcon icon={Play} />
      <ActionPendingLabel pending={busy} pendingLabel="正在开启…">
        开始复习
      </ActionPendingLabel>
    </Button>
  );
  const failure = error && <p role="alert">{error}</p>;
  if (compact)
    return (
      <>
        {start}
        {failure}
      </>
    );
  return (
    <section
      className="review-schedule review-task-start"
      aria-label="本轮复习"
    >
      {start}
      <p id={hint}>提交作答或保存“不会”后完成本轮，之后可再安排复习。</p>
      {failure}
    </section>
  );
}
