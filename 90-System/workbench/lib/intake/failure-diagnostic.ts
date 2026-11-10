import type { z } from "zod";
import type { intakeFailureDiagnosticSchema } from "../stage2-contracts";

// Only use these messages with the server's revision-bound diagnostic. A
// generic INVALID_INPUT or provider failure does not establish the cause.
export const intakeFailureDiagnosticMessages: Record<
  z.infer<typeof intakeFailureDiagnosticSchema>,
  string
> = {
  source_characters:
    "提取的文字超过自动整理上限。请查看处理状态，或拆分文件后重新上传。",
  request_bytes:
    "自动整理请求超过大小上限。请查看处理状态，或拆分文件后重新上传。",
  parsed_characters: "提取的文字超过保存处理结果的上限，请拆分文件后重新上传。",
  parser_limit: "读取文件时达到处理限制。可缩小或拆分文件后重新上传。",
  parser_rejected: "无法读取该文件的内容。可检查文件格式或另存后重新上传。",
  parser_timeout:
    "读取文件多次超过处理时间，进度没有前进。可点重新处理从已读页继续，或拆分文件后重新上传。",
  parser_range: "文件分段读取未完成，可稍后继续处理。",
  parser_render: "页面图像未能生成，可稍后继续处理。",
  parser_engine: "文件读取服务暂不可用，可稍后继续处理。",
  model_not_sent: "已确认本次请求未发送给模型。",
  source_unavailable:
    "暂时无法核对已上传的原件。请保留记录并更新状态，必要时重新选择文件上传。",
};
