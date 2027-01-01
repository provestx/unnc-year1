"use client";
import { CheckCircle2, Circle, Loader2 } from "lucide-react";
import type { UploadQueueItem } from "../../lib/stage2-contracts";

type StageKey = "parse" | "recognize" | "archive";

function stageIndex(
  stage: UploadQueueItem["stage"],
  originalOnly: boolean,
): number {
  if (stage === "archive") return originalOnly ? 1 : 2;
  if (stage === "recognize") return 1;
  return 0;
}

function computeProgress(item: UploadQueueItem) {
  if (item.stage === "recognize" && item.recognitionProgress) {
    const { completed, total } = item.recognitionProgress;
    return {
      label: "识别",
      detail:
        completed === total
          ? `已完成 ${total}/${total} 部分，正在整理结果`
          : `已完成 ${completed}/${total} 部分`,
      percent:
        completed === total
          ? 100
          : Math.min(99, Math.round((100 * completed) / total)),
    };
  }
  if (item.stage != null && item.stage !== "parse") return null;
  const parse = item.parseProgress;
  const visual = item.visualProgress;
  const text =
    parse &&
    Number.isSafeInteger(parse.parsedPages) &&
    Number.isSafeInteger(parse.totalPages) &&
    parse.totalPages > 0
      ? parse
      : null;
  const scan =
    visual &&
    Number.isSafeInteger(visual.preparedPages) &&
    Number.isSafeInteger(visual.totalPages) &&
    visual.totalPages > 0
      ? visual
      : null;
  if (!text && !scan) return null;
  const reading = text && (!scan || text.parsedPages < text.totalPages);
  const current = reading ? text.parsedPages : scan!.preparedPages;
  const total = reading ? text.totalPages : scan!.totalPages;
  if (current > total) return null;
  const percent =
    current === total ? 100 : Math.min(99, Math.round((current / total) * 100));
  const detail = reading
    ? `已读取 ${Math.min(current, total)}/${total} 页`
    : `正在处理扫描页 ${Math.min(current, total)}/${total} 页`;
  return { percent, detail, label: reading ? "文件读取" : "扫描页处理" };
}

export function QueueProgressStrip({
  item,
  compact,
}: {
  item: UploadQueueItem;
  compact?: boolean;
}) {
  if (item.state !== "queued" && item.state !== "processing") return null;

  const originalOnly = item.generateExercises === false;
  const steps: Array<{ key: StageKey; label: string }> = originalOnly
    ? [
        { key: "parse", label: "读取文件" },
        { key: "archive", label: "保存原件" },
      ]
    : [
        { key: "parse", label: "读取文件" },
        { key: "recognize", label: "识别整理" },
        { key: "archive", label: "保存到课程" },
      ];

  const scanning =
    !originalOnly &&
    !!item.visualProgress &&
    (!item.parseProgress ||
      item.parseProgress.parsedPages >= item.parseProgress.totalPages) &&
    item.stage === "parse";
  const currentIdx = scanning
    ? 1
    : item.stage
      ? stageIndex(item.stage, originalOnly)
      : item.parseProgress || item.visualProgress
        ? 0
        : -1;
  const progress = computeProgress(item);
  if (compact)
    return (
      <div className="queue-live-progress">
        <span>
          {progress
            ? progress.percent + "%"
            : item.state === "queued"
              ? "等待处理"
              : "处理中"}
        </span>
        <progress
          className="processing-progress-bar"
          max={100}
          value={progress?.percent}
          aria-label={progress?.detail ?? "处理进度"}
        />
      </div>
    );

  return (
    <div className="processing-progress-strip" aria-label="当前处理阶段">
      <ol className="processing-steps">
        {steps.map((step, index) => {
          const status =
            index < currentIdx
              ? "done"
              : index === currentIdx
                ? item.state === "processing"
                  ? "active"
                  : "queued"
                : "pending";
          return (
            <li
              key={step.key}
              className="processing-step"
              data-step-status={status}
            >
              {status === "done" ? (
                <CheckCircle2 size={13} aria-hidden="true" />
              ) : status === "active" ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : (
                <Circle size={12} aria-hidden="true" />
              )}
              <span>{scanning && index === 0 ? "原件已保存" : step.label}</span>
            </li>
          );
        })}
      </ol>
      <div className="processing-progress-bar-row">
        {progress ? (
          <progress
            className="processing-progress-bar"
            value={progress.percent}
            max={100}
            aria-label={`${item.filename} ${progress.label}进度 ${progress.percent}%`}
          />
        ) : (
          <progress
            className="processing-progress-bar processing-progress-indeterminate"
            aria-label={`${item.filename} ${item.state === "queued" ? "排队等待中" : "正在处理"}`}
          />
        )}
        <span className="processing-progress-caption">
          {progress
            ? progress.detail
            : item.state === "queued"
              ? "排队等待中"
              : "后台处理中"}
        </span>
      </div>
    </div>
  );
}
