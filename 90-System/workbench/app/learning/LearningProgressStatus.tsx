import type { LearningSession } from "../../lib/learning/domain";
import { learningProgress } from "../../lib/learning/progress";

export function LearningProgressStatus({
  session,
  requestPending = false,
  unconfirmedInput = false,
  operationId,
}: {
  session: LearningSession | null | undefined;
  requestPending?: boolean;
  unconfirmedInput?: boolean;
  operationId?: string | null;
}) {
  const progress = learningProgress(session, { requestPending, operationId });
  if (!progress) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label="本轮批改进度"
      data-learning-phase={progress.phase}
    >
      <strong>{progress.title}</strong>
      <p>{progress.detail}</p>
      {unconfirmedInput ? (
        <p>当前还有未确认保存的输入，请先完成保存。</p>
      ) : progress.phase === "complete" ? (
        <p>作答与反馈已确认保存，可以稍后从练习记录回看。</p>
      ) : progress.phase === "saving" ? (
        <p>可以稍后回到本轮核对反馈保存状态。</p>
      ) : ["queued", "running"].includes(progress.phase) ? (
        <p>
          已保存的作答可以稍后回看。处理中断时需回来核对状态，系统不会自动重发批改。
        </p>
      ) : null}
    </div>
  );
}
