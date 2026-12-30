"use client";

import { Button } from "@/components/ui/button";
import { useBackgroundIntakeUploads } from "../../hooks/use-background-intake-uploads";

export function UploadProgressNotice({
  reference,
  onOpen,
  onClose,
}: {
  reference: string;
  onOpen: (intake: string) => void;
  onClose: () => void;
}) {
  // The dialog closes before a background transfer has a server receipt.
  // Keep watching this file even if an earlier upload finishes later.
  const uploads = useBackgroundIntakeUploads();
  const local = reference.startsWith("local:");
  const entry = local ? uploads.get(reference) : undefined;
  if (local && !entry) return null;
  const status = {
    preparing: "等待上传",
    uploading: entry?.intakeId ? "正在处理扫描页" : "正在上传",
    accepted: "上传已接收",
    failed: entry?.fileRejected ? "文件未接收" : "上传未完成",
    unknown: "上传结果待确认",
    interrupted: entry?.continuationPending
      ? "扫描页待处理"
      : entry?.outcomeUnconfirmed
        ? "上传结果待确认"
        : "上传已中断",
  }[entry?.phase ?? "accepted"];
  return (
    <div className="upload-progress-notice" role="status">
      <span>{status}</span>
      <Button
        variant="link"
        onClick={() => onOpen(entry?.intakeId ?? reference)}
      >
        查看处理进度
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label="关闭上传提示"
        onClick={onClose}
      >
        ×
      </Button>
    </div>
  );
}
