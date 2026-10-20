import type { IntakeMetadata } from "../stage2-contracts";

export function legacyCapacityReason(item: IntakeMetadata): string {
  if (item.capacity.executing)
    return "服务器仍保留本次执行占位，可能正在处理或等待执行结果确认。请刷新状态，不要重复上传。";
  if (item.modelState === "unknown")
    return "识别结果尚未确认。请核对已有结果；不会自动重发识别，原件与费用记录仍保留。";
  if (item.capacity.pending)
    return item.hasDraft
      ? "已有草稿仍计入上传名额。请继续核对并确认归档，完成后刷新名额状态。"
      : "这份资料尚未处理完成，仍计入上传名额。可打开已有资料继续处理。";
  if (item.state === "committed") return "资料已归档，不占上传名额。";
  if (item.hasDraft && item.state === "awaiting_confirmation")
    return "草稿已保留，等待核对并确认归档；当前不占上传或执行名额。";
  if (item.hasDraft)
    return "本次处理已停止，已有草稿仍保留；当前不占上传或执行名额。";
  return "当前记录不占上传或执行名额。原件按暂存保留期保存；继续处理时会重新检查名额。";
}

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

export function canCancelLegacyIntake(item: IntakeMetadata): boolean {
  return (
    !item.hasMaterial &&
    ["staged", "awaiting_confirmation", "failed"].includes(item.state) &&
    !["running", "unknown"].includes(item.modelState ?? "")
  );
}
