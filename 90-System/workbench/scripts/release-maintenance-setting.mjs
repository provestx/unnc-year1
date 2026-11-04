// Shares the runtime's existing D1 setting; there is no release epoch or receipt.
import { pathToFileURL } from "node:url";
export async function setReleaseMaintenance(query, enabled) {
  const before = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    "site:maintenance",
  ]);
  const previous = before.results?.[0]?.payload
    ? JSON.parse(before.results[0].payload)
    : {};
  const gradeFix = [
    "grade-fix-once",
    "learning-email-20261102-once",
    "tutorial-guide-20261102-once",
    "fixes-1-20-20261102-once",
    "recall-followup-20261102-once",
    "guided-valid-feedback-20261102-once",
    "learning-batch-20261102-once",
    "temporary-unlimited-20261102-once",
    "audit-fixes-20261102-once",
    "archived-ocr-20261102-once",
    "regeneration-denied-20261103-once",
    "provider-diagnostic-20261103-once",
    "one-time-openai-diagnostic-20261103-once",
    "scheduled-openai-diagnostic-20261103-once",
    "cleanup-openai-diagnostic-20261103-once",
    "rejected-question-retry-20261103-once",
    "queue-read-deadline-20261103-once",
    "long-question-evidence-20261103-once",
    "compact-question-evidence-20261103-once",
    "background-question-compat-20261103-once",
    "background-question-queue-20261103-once",
    "today-loading-20261103-once",
    "archived-scan-pipeline-20261103-once",
    "queue-archive-refresh-20261103-once",
    "grade-identity-20261103-once",
    "verified-assets-save-20261103-once",
    "intake-stage-timing-20261103-once",
    "idle-prefetch-20261103-once",
    "grade-readbacks-20261103-once",
    "serial-upload-wakeup-20261103-once",
    "intake-guard-read-20261103-once",
  ].includes(process.env.RELEASE_VALIDATION_SCOPE);
  const eta = process.env.RELEASE_MAINTENANCE_ETA?.trim();
  if (enabled && gradeFix && (!eta || eta.length > 100))
    throw new Error(
      "An estimated restoration time is required for this maintenance",
    );
  const payload = JSON.stringify({
    enabled,
    message:
      enabled && gradeFix
        ? process.env.RELEASE_VALIDATION_SCOPE ===
            "audit-fixes-20261102-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "archived-ocr-20261102-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "regeneration-denied-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "provider-diagnostic-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "one-time-openai-diagnostic-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "scheduled-openai-diagnostic-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "cleanup-openai-diagnostic-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "rejected-question-retry-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "queue-read-deadline-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "long-question-evidence-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "compact-question-evidence-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "background-question-queue-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "today-loading-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "intake-guard-read-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "serial-upload-wakeup-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "grade-readbacks-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "idle-prefetch-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "intake-stage-timing-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "verified-assets-save-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "grade-identity-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "queue-archive-refresh-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "archived-scan-pipeline-20261103-once" ||
          process.env.RELEASE_VALIDATION_SCOPE ===
            "background-question-compat-20261103-once"
          ? "正在更新学习与资料功能，已保存数据和用量记录保留。"
          : process.env.RELEASE_VALIDATION_SCOPE ===
              "temporary-unlimited-20261102-once"
            ? "正在更新学习用量设置，已保存的数据与用量记录保留。"
            : process.env.RELEASE_VALIDATION_SCOPE ===
                "learning-batch-20261102-once"
              ? "正在更新学习和资料功能，已保存的答案与资料保留。"
              : process.env.RELEASE_VALIDATION_SCOPE ===
                  "guided-valid-feedback-20261102-once"
                ? "正在修复精细追问结果，已保存的答案与资料保留。"
                : process.env.RELEASE_VALIDATION_SCOPE ===
                    "recall-followup-20261102-once"
                  ? "正在更新回忆练习和精细追问，已保存的答案与资料保留。"
                  : process.env.RELEASE_VALIDATION_SCOPE ===
                      "fixes-1-20-20261102-once"
                    ? "正在更新学习功能，已保存的答案与资料保留。"
                    : process.env.RELEASE_VALIDATION_SCOPE ===
                        "tutorial-guide-20261102-once"
                      ? "正在更新新手引导，已保存的答案与资料保留。"
                      : process.env.RELEASE_VALIDATION_SCOPE ===
                          "learning-email-20261102-once"
                        ? "正在更新学习功能和邮箱找回，已保存的答案与资料保留。"
                        : "正在更新邮箱登录和验证码功能，已保存的答案与资料保留。"
        : typeof previous.message === "string"
          ? previous.message
          : "正在更新，请稍后重试。你的草稿仍保留在当前页面。",
    estimatedRestoreAt:
      enabled && gradeFix ? eta : previous.estimatedRestoreAt || "稍后",
    retryAfter: previous.retryAfter ?? 60,
  });
  await query(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
    ["site:maintenance", payload],
  );
  const read = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    "site:maintenance",
  ]);
  if (read.results?.[0]?.payload !== payload)
    throw new Error("Maintenance setting did not read back");
  return JSON.parse(payload);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const { requireDispatch } = await import("./release-backup.mjs");
    const { d1 } = await import("../../cloud-backup/cloud-api.mjs");
    const { lease } = await import("../../cloud-backup/lease.mjs");
    requireDispatch();
    if (process.argv[2] !== "--close")
      throw new Error("Unsupported maintenance action");
    await lease("assert", process.env.UNNC_LEASE_OWNER);
    await setReleaseMaintenance(d1, true);
    console.log("Release failure maintenance enabled and read back");
  } catch {
    console.error("Failure maintenance could not be confirmed");
    process.exitCode = 1;
  }
}
