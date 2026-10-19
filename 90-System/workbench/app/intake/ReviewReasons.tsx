import type { IntakeReviewReason } from "../../lib/stage2-contracts";
import { intakeReviewMessages } from "../../lib/intake/review";

export function ReviewReasons({
  reasons,
}: {
  reasons: readonly IntakeReviewReason[];
}) {
  if (!reasons.length) return null;
  return (
    <ul
      aria-label="需要核对的原因"
      style={{ margin: "8px 0", paddingLeft: 20, listStyle: "disc" }}
    >
      {reasons.map((reason) => (
        <li key={reason}>{intakeReviewMessages[reason]}</li>
      ))}
    </ul>
  );
}
