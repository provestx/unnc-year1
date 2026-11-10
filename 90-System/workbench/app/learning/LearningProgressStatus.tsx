import { DisclosureSummary } from "../../components/disclosure-summary";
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
      {unconfirmedInput && <p>还有作答待确认保存。</p>}
      <details className="learning-progress-details" open>
        <DisclosureSummary>状态详情</DisclosureSummary>
        <p>{progress.detail}</p>
        {progress.phase === "complete" && !unconfirmedInput ? (
          <p>作答与反馈已确认保存，可从练习记录回看。</p>
        ) : ["queued", "running"].includes(progress.phase) ? (
          <p>可以稍后返回核对；系统不会自动重发批改。</p>
        ) : null}
      </details>
    </div>
  );
}
