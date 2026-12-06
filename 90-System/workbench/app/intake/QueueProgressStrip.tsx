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

function computeProgress(item: UploadQueueItem): {
  percent: number | null;
  detail: string | null;
} {
  const parse = item.parseProgress;
  const visual = item.visualProgress;
  if (
    parse &&
    Number.isSafeInteger(parse.parsedPages) &&
    Number.isSafeInteger(parse.totalPages) &&
    parse.totalPages > 0 &&
    (item.stage === "parse" || item.stage == null)
  ) {
    const clamped = Math.min(parse.parsedPages, parse.totalPages);
    const percent = Math.round((clamped / parse.totalPages) * 100);
    const visualSuffix =
      visual && visual.totalPages > 0
        ? ` · 扫描页 ${Math.min(visual.preparedPages, visual.totalPages)}/${visual.totalPages}`
        : "";
    return {
      percent,
      detail: `已读取 ${clamped}/${parse.totalPages} 页${visualSuffix}`,
    };
  }
  if (
    visual &&
    Number.isSafeInteger(visual.preparedPages) &&
    Number.isSafeInteger(visual.totalPages) &&
    visual.totalPages > 0 &&
    (item.stage === "parse" || item.stage == null)
  ) {
    const clamped = Math.min(visual.preparedPages, visual.totalPages);
    return {
      percent: Math.round((clamped / visual.totalPages) * 100),
      detail: `扫描页 ${clamped}/${visual.totalPages}`,
    };
  }
  return { percent: null, detail: null };
}

export function QueueProgressStrip({ item }: { item: UploadQueueItem }) {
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
        { key: "archive", label: "归档资料" },
      ];

  const currentIdx = stageIndex(item.stage, originalOnly);
  const { percent, detail } = computeProgress(item);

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
              <span>{step.label}</span>
            </li>
          );
        })}
      </ol>
      <div className="processing-progress-bar-row">
        {percent !== null ? (
          <progress
            className="processing-progress-bar"
            value={percent}
            max={100}
            aria-label={`${item.filename} 处理进度 ${percent}%`}
          />
        ) : (
          <progress
            className="processing-progress-bar processing-progress-indeterminate"
            aria-label={`${item.filename} 正在处理`}
          />
        )}
        <span className="processing-progress-caption">
          {detail
            ? `${detail}${percent !== null ? ` (${percent}%)` : ""}`
            : item.state === "queued"
              ? "排队等待中"
              : "后台处理中"}
        </span>
      </div>
    </div>
  );
}
