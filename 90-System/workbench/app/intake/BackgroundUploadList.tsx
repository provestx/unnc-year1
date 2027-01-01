"use client";
import { useLayoutEffect, useState } from "react";
import type { UploadQueueItem } from "../../lib/stage2-contracts";
import { FileText, FileUp, RefreshCw, Trash2, ArrowRight } from "lucide-react";
import { Button } from "../../components/ui/button";
import { useBackgroundIntakeUploads } from "../../hooks/use-background-intake-uploads";
import "./background-upload-list.css";
import { StudioLedger, QueueCardShell } from "@/components/ui/studio";

export function BackgroundUploadList({
  onlyLocalId,
  excludeLocalIds,
  verifiedUploads,
  serverIntakeIds = [],
  onOpen,
  onReplace,
}: {
  onlyLocalId?: string;
  excludeLocalIds?: ReadonlySet<string>;
  verifiedUploads?: readonly UploadQueueItem[];
  serverIntakeIds?: readonly string[];
  onReplace?: (courseId: string) => void;
  onOpen?: (intakeId: string, trigger?: HTMLButtonElement) => void;
}) {
  const background = useBackgroundIntakeUploads();
  const [fileError, setFileError] = useState("");
  const acknowledge = background.acknowledge;
  useLayoutEffect(() => {
    if (!onlyLocalId) acknowledge(serverIntakeIds, verifiedUploads);
  }, [
    onlyLocalId,
    acknowledge,
    serverIntakeIds,
    verifiedUploads,
    background.entries,
  ]);
  const entries = background.entries.filter(
    (entry) =>
      (!onlyLocalId || onlyLocalId === entry.localId) &&
      !excludeLocalIds?.has(entry.localId) &&
      !entry.acknowledged &&
      (entry.continuationPending ||
        !entry.intakeId ||
        !serverIntakeIds.includes(entry.intakeId)),
  );
  const confirmations = background.confirmations.filter(
    (entry) => !onlyLocalId && entry.phase !== "confirmed",
  );
  if (!entries.length && !confirmations.length) return null;
  return (
    <section className="background-upload-list" aria-label="本页上传与保存">
      <StudioLedger dense divided={false}>
        {entries.map((entry) => (
          <QueueCardShell
            key={entry.localId}
            data-background-upload={entry.localId}
            data-guide-local-upload={entry.localId}
            data-upload-phase={entry.phase}
          >
            <div className="background-upload-summary">
              <span className="background-upload-file-icon" aria-hidden="true">
                <FileText size={18} />
              </span>
              <div>
                <strong>{entry.filename}</strong>
                <p role="status">
                  {entry.phase === "accepted"
                    ? entry.originalOnly && /\.pdf$/i.test(entry.filename)
                      ? "原件已上传，扫描页可能无法识别。请在处理队列核对。"
                      : entry.message
                    : entry.message}
                </p>
              </div>
            </div>
            <div className="background-upload-actions">
              {entry.intakeId && onOpen && (
                <Button
                  variant="outline"
                  data-guide-local-action
                  data-guide-upload-status={entry.intakeId}
                  onClick={(event) =>
                    onOpen(entry.intakeId!, event.currentTarget)
                  }
                >
                  查看处理进度 <ArrowRight size={16} aria-hidden="true" />
                </Button>
              )}
              {["failed", "unknown", "interrupted"].includes(entry.phase) && (
                <>
                  {entry.fileRejected ? (
                    onReplace && (
                      <Button
                        variant="outline"
                        data-guide-local-action
                        onClick={() => onReplace(entry.courseId)}
                      >
                        <FileUp size={16} aria-hidden="true" />
                        回课程换个文件
                      </Button>
                    )
                  ) : entry.hasFile ? (
                    <Button
                      variant="outline"
                      data-guide-local-action
                      onClick={() => background.retry(entry.localId)}
                    >
                      <RefreshCw size={16} aria-hidden="true" />
                      {entry.continuationPending ? "继续处理" : "重试本次上传"}
                    </Button>
                  ) : (
                    <label className="background-upload-reselect">
                      <FileUp size={16} aria-hidden="true" />
                      <span>选择原文件「{entry.filename}」继续</span>
                      <input
                        type="file"
                        data-guide-local-action
                        accept=".pdf,.pptx,.docx,.png,.jpg,.jpeg"
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (!file) return;
                          try {
                            background.retry(entry.localId, file);
                            setFileError("");
                          } catch {
                            setFileError(
                              `请选择内容与「${entry.filename}」一致的原文件。`,
                            );
                          }
                          event.target.value = "";
                        }}
                      />
                    </label>
                  )}
                  <Button
                    variant="outline"
                    onClick={() => background.remove(entry.localId)}
                  >
                    <Trash2 size={16} aria-hidden="true" /> 移除本地记录
                  </Button>
                </>
              )}
            </div>
          </QueueCardShell>
        ))}
        {confirmations.map((entry) => (
          <QueueCardShell
            key={entry.intakeId}
            data-background-confirmation={entry.intakeId}
          >
            <div className="background-upload-summary">
              <span className="background-upload-file-icon" aria-hidden="true">
                <FileText size={18} />
              </span>
              <div>
                <strong>{entry.filename}</strong>
                <p role="status">{entry.message}</p>
              </div>
            </div>
            {onOpen && (
              <Button
                variant="outline"
                data-guide-upload-status={entry.intakeId}
                onClick={(event) => onOpen(entry.intakeId, event.currentTarget)}
              >
                查看这份资料 <ArrowRight size={16} aria-hidden="true" />
              </Button>
            )}
          </QueueCardShell>
        ))}
      </StudioLedger>
      {fileError && <p role="alert">{fileError}</p>}
    </section>
  );
}
