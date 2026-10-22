import type { IntakeReviewReason } from "../../lib/stage2-contracts";
import { intakeReviewMessages } from "../../lib/intake/review";

export function ReviewReasons({
  reasons,
}: {
  reasons: readonly IntakeReviewReason[];
}) {
  // The original model warnings are shown in the draft itself.
  const actionable = reasons.filter((reason) => reason !== "MODEL_NOTES");
  if (!actionable.length) return null;
  return (
    <ul
      aria-label="需要核对的原因"
      style={{ margin: "8px 0", paddingLeft: 20, listStyle: "disc" }}
    >
      {actionable.map((reason) => (
        <li key={reason}>{intakeReviewMessages[reason]}</li>
      ))}
    </ul>
  );
}
