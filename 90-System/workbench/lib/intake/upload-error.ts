import type { IntakeClientError, UploadInputIssue } from "./client";

const messages: Record<UploadInputIssue, string> = {
  filename:
    "请选择 PDF、PPTX、DOCX、PNG 或 JPEG，文件名最多 200 个字符且不能包含路径。",
  empty: "文件没有内容，尚未上传。",
  large_unavailable:
    "当前无法处理这类大文件。请稍后重试，或将文档拆到每份 20 MiB 以内，图片压缩到 8 MiB 以内。",
  file_size:
    "文件超过大小限制，尚未上传。直接上传时 PDF、PPTX、DOCX 最多 20 MiB，PNG/JPEG 最多 8 MiB；大文件上传启用后，这些格式单文件最多 90 MB。请压缩或拆分后再试。",
  image_size: "图片超过 8 MiB 的上传大小限制，尚未上传。",
  course: "请选择当前账号中的课程后上传。",
  scan_images: "扫描 PDF 的截图必须为 PNG，最多 8 页且合计不超过 8 MiB。",
  pdf_read:
    "无法读取 PDF 的内容，文件尚未上传。请确认文件能打开，或另存后再试。",
  pdf_resource_limit:
    "PDF 读取达到处理限制，文件尚未上传。请缩小或拆分文件后再试。",
  pdf_preparation:
    "当前设备暂未完成 PDF 读取或截图准备，文件尚未上传；可以重试。",
  combined_size: "PDF 原件与识别截图合计超过允许大小，尚未上传。",
};

// Upload has no classification, task or deadline inputs. Keep its rejection
// separate from the later draft-confirmation form, without guessing its cause.
export function uploadErrorMessage(
  error: IntakeClientError,
  resultUnconfirmed = false,
): string | null {
  if (error.code === "FORBIDDEN" && error.status === 403)
    return resultUnconfirmed
      ? "当前权限不允许确认上次上传。结果仍未确认，请保留本页，恢复权限后重试同一次上传。"
      : "本次上传未获授权，文件与选项已解锁。请核对课程；若权限已变化，请重新登录。";
  if (error.uploadIssue) return messages[error.uploadIssue];
  if (error.code === "PDF_PASSWORD_REQUIRED")
    return "PDF 需要密码才能读取，文件尚未上传。请先在本机解锁，再选择解锁后的文件。";
  if (error.uploadResource) {
    if (error.uploadResource.reason === "ACTIVE_INTAKES") {
      if (error.uploadResource.stage === "after_write_failure")
        return "待处理资料较多，请先完成或移除队列中的资料。";
      return resultUnconfirmed
        ? "上次上传结果仍未确认。请先查看处理队列，完成或移除部分待处理资料后再重试。"
        : "待处理资料数量已达上限。请先在处理队列完成或移除部分资料，再重试。";
    }
    return resultUnconfirmed || error.uploadResource.stage !== "preflight"
      ? "上次上传结果仍未确认。今日上传量已达上限，请先查看处理队列，额度恢复后再重试。"
      : "今日上传量已达上限，请在额度恢复后重试。";
  }
  if (error.code === "USAGE_LIMIT")
    return "暂时无法接收更多文件。请查看处理队列，稍后再试。";
  if (error.code === "UNSAFE_OUTPUT")
    return "文件未通过安全检查。请确认文件来源可信，导出无加密、无宏的副本后重试。";
  if (error.code !== "INVALID_INPUT") return null;
  if (error.status === 413)
    return "文件或图片尺寸超过本次接收限制。请压缩图片或拆分文档后重试。";
  if (error.status === 415)
    return "文件格式未被接受。请用原应用另存为支持的格式后重试。";
  if (error.status !== null)
    return "暂时无法读取这份文件。请确认本机能打开文件，并检查课程选择。";
  return "上传前校验未通过，文件尚未发送。请核对文件大小与所选课程。";
}
