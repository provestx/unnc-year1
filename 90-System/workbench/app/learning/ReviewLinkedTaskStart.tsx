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
  onOpen,
}: {
  accountId: string;
  csrfToken: string;
  sessionId: string;
  answerId: string;
  onOpen: (sessionId: string) => void;
}) {
  const hint = useId();
  const { startReview, busy, error } = useStartReview({
    accountId,
    csrfToken,
    onOpen,
  });
  return (
    <section
      className="review-schedule review-task-start"
      aria-label="本轮复习"
    >
      <Button
        aria-describedby={hint}
        disabled={busy}
        {...actionPendingProps(busy)}
        onClick={() => void startReview(sessionId, answerId)}
      >
        <ControlIcon icon={Play} />
        <ActionPendingLabel pending={busy} pendingLabel="正在开启…">
          开始复习
        </ActionPendingLabel>
      </Button>
      <p id={hint}>
        打开或存草稿不算完成。提交作答或保存“不会”后完成本轮，下次由你安排。
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
