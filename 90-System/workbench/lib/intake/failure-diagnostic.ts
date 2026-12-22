import type { z } from "zod";
import type { intakeFailureDiagnosticSchema } from "../stage2-contracts";

// Only use these messages with the server's revision-bound diagnostic. A
// generic INVALID_INPUT or provider failure does not establish the cause.
export const intakeFailureDiagnosticMessages: Record<
  z.infer<typeof intakeFailureDiagnosticSchema>,
  string
> = {
  recall_empty_settled: "上次出题已计费，但没有生成题目。原件已保存，无需重新上传。再次生成会产生新费用。",
  source_characters:
    "提取的文字超过自动整理上限。请查看处理状态，或拆分文件后重新上传。",
  request_bytes:
    "自动整理请求超过大小上限。请查看处理状态，或拆分文件后重新上传。",
  parsed_characters: "提取的文字超过保存处理结果的上限，请拆分文件后重新上传。",
  parser_limit: "读取文件时达到处理限制。可缩小或拆分文件后重新上传。",
  parser_rejected: "无法读取该文件的内容。可检查文件格式或另存后重新上传。",
  parser_timeout:
    "读取超时，尚未读入任何页。可点「重新处理」再次读取已上传的原件，无需重新上传。",
  parser_range: "文件分段读取未完成，可稍后继续处理。",
  parser_render: "页面图像未能生成，可稍后继续处理。",
  parser_engine: "页面渲染服务暂时不可用，可稍后点「继续读取」。",
  model_slots_busy: "识别任务已满，本次请求未发送给模型。",
  model_window_closed: "后台任务剩余时间不足，本次请求未发送给模型。",
  model_not_sent: "已确认本次请求未发送给模型。",
  source_unavailable:
    "暂时无法核对已上传的原件。请保留记录并更新状态，必要时重新选择文件上传。",
  persist_payload:
    "保存处理结果时超过单次写入上限。已读页会保留在检查点，请点「继续读取」分段继续保存，不要整份重读。",
  derived_image_budget:
    "账号的页面图像保存空间不足。账号内仍在保留期的检查点占用了额度。请取消不再需要的处理记录，或等过期检查点自动释放后再点「继续读取」。不必缩小或拆分这份文件后重新上传。",
};

export function describeIntakeFailure(
  reason: z.infer<typeof intakeFailureDiagnosticSchema>,
  progress?: { parsedPages: number; totalPages: number } | null,
  visual?: { preparedPages: number; totalPages: number } | null,
): string {
  if (reason === "parser_engine" && visual) {
    return `保存页面图像时渲染服务不可用（已保存 ${visual.preparedPages}/${visual.totalPages} 页图像）。可点继续读取从已保存的图像继续，不会从头读文字。`;
  }
  if (reason === "parser_render" && visual) {
    return `保存页面图像时未能生成第 ${visual.preparedPages + 1} 页（已保存 ${visual.preparedPages}/${visual.totalPages} 页）。可点继续读取从检查点继续。`;
  }
  if (reason === "derived_image_budget" && visual) {
    return `账号的页面图像保存空间不足（这份资料已保存 ${visual.preparedPages}/${visual.totalPages} 页图像）。账号内仍在保留期的检查点占用了额度。请取消不再需要的处理记录，或等过期检查点自动释放后再点「继续读取」。不必缩小或拆分这份文件。`;
  }
  if (reason === "persist_payload" && visual) {
    return `保存页面图像时超过单次写入上限（已保存 ${visual.preparedPages}/${visual.totalPages} 页图像）。可点继续读取分段继续保存。`;
  }
  if (reason !== "parser_timeout")
    return intakeFailureDiagnosticMessages[reason];
  if (
    progress &&
    Number.isSafeInteger(progress.parsedPages) &&
    Number.isSafeInteger(progress.totalPages) &&
    progress.parsedPages >= 0 &&
    progress.totalPages >= 1
  ) {
    if (progress.parsedPages >= progress.totalPages)
      return visual
        ? `保存页面图像多次超过处理时间，文字已读完（${progress.parsedPages}/${progress.totalPages} 页），图像已保存 ${visual.preparedPages}/${visual.totalPages} 页。可点继续读取继续收集，或拆分文件后重新上传。`
        : `读取文件多次超过处理时间，文字已读完（${progress.parsedPages}/${progress.totalPages} 页），页面图像仍未收齐，进度没有前进。可点继续读取继续收集，或拆分文件后重新上传。`;
    return `读取文件多次超过处理时间，已读 ${progress.parsedPages}/${progress.totalPages} 页，进度没有前进。可点继续读取从已读页继续，或拆分文件后重新上传。`;
  }
  return intakeFailureDiagnosticMessages.parser_timeout;
}
