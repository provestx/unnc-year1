"use client";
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
  const { startReview, busy, error } = useStartReview({
    accountId,
    csrfToken,
    onOpen,
  });
  return (
    <section className="review-schedule">
      <h2>开始复习</h2>
      <p>
        使用对应资料中的题目独立作答。提交批改或选择不会后，本次安排自动完成。
      </p>
      <Button
        disabled={busy}
        {...actionPendingProps(busy)}
        onClick={() => void startReview(sessionId, answerId)}
      >
        <ControlIcon icon={Play} />
        <ActionPendingLabel pending={busy} pendingLabel="正在开启…">
          开始复习
        </ActionPendingLabel>
      </Button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
