import type { IntakeMetadata } from "../stage2-contracts";

// Presentation only. Every operation still loads and validates owned state on
// the server; displaying an entry never authorizes dispatch or confirmation.
export function canContinueLegacyIntake(item: IntakeMetadata): boolean {
  return (
    !item.course &&
    !item.hasMaterial &&
    !item.hasDraft &&
    !["running", "unknown"].includes(item.modelState ?? "") &&
    [
      "staged",
      "validating",
      "awaiting_confirmation",
      "failed",
      "cancelled",
    ].includes(item.state)
  );
}
