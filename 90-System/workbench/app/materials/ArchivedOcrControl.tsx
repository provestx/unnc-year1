"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { prepareArchivedPdfBatch } from "../../lib/intake/pdf-upload";
import { IntakeClientError } from "../../lib/intake/client";
import {
  archivedOcrStatus,
  startArchivedOcr,
  stageArchivedOcrPage,
  advanceArchivedOcr,
  archivedPdfOriginal,
} from "../../lib/materials/archived-ocr-client";
import type { ArchivedOcrProgress } from "../../lib/stage2-contracts";

export function ArchivedOcrControl({
  accountId,
  csrfToken,
  materialVersionId,
  onReady,
}: {
  accountId: string;
  csrfToken: string;
  materialVersionId: string;
  onReady: () => void;
}) {
  const [progress, setProgress] = useState<ArchivedOcrProgress | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const running = useRef(false),
    scope = useRef<AbortController | null>(null);
  const operationKey = `archived-ocr:${accountId}:${materialVersionId}`;
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, []);
  const run = async () => {
    const controller = scope.current;
    if (!controller || running.current) return;
    running.current = true;
    setBusy(true);
    setMessage("");
    const ctx = { materialVersionId, csrfToken, signal: controller.signal };
    let preparingPages = false;
    try {
      let state = await archivedOcrStatus(ctx);
      if (!state) {
        let operationId: string | null = null;
        try {
          operationId = sessionStorage.getItem(operationKey);
        } catch {}
        if (
          !operationId ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            operationId,
          )
        ) {
          operationId = crypto.randomUUID();
          try {
            sessionStorage.setItem(operationKey, operationId);
          } catch {}
        }
        state = await startArchivedOcr(ctx, operationId);
      }
      setProgress(state);
      if (state.state === "preparing") {
        preparingPages = true;
        setMessage("正在读取原件并准备页面截图。原资料会保留。");
        const file = await archivedPdfOriginal(ctx);
        while (state.stagedPages < state.pageCount) {
          const first = state.stagedPages + 1,
            images = await prepareArchivedPdfBatch(file, first);
          if (images.length !== Math.min(8, state.pageCount - first + 1))
            throw new IntakeClientError("INVALID_RESPONSE", true);
          for (const [index, image] of images.entries()) {
            if (controller.signal.aborted) return;
            state = await stageArchivedOcrPage(
              ctx,
              state.revisionId,
              first + index,
              image,
            );
            setProgress(state);
            setMessage(
              `正在准备页面：${state.stagedPages}/${state.pageCount}。`,
            );
          }
        }
        preparingPages = false;
      }
      if (state.state === "failed" && state.resumable)
        state = await advanceArchivedOcr(ctx, state.revisionId, true);
      if (state.state === "running") {
        state = await advanceArchivedOcr(ctx, state.revisionId);
        setProgress(state);
      }
      while (state.state === "queued") {
        setMessage("正在分批识别并生成练习，已完成批次会保留。");
        state = await advanceArchivedOcr(ctx, state.revisionId);
        setProgress(state);
      }
      if (state.state === "unknown") {
        setMessage("正在查找已保存的结果，不会重复发送。");
        state = await advanceArchivedOcr(ctx, state.revisionId);
        setProgress(state);
        while (state.state === "queued") {
          state = await advanceArchivedOcr(ctx, state.revisionId);
          setProgress(state);
        }
      }
      if (state.state === "complete") {
        try {
          sessionStorage.removeItem(operationKey);
        } catch {}
        if (state.hasQuestions) {
          setMessage("识别完成，正在读取练习题。");
          onReady();
        } else setMessage("识别已完成，但没有生成可用练习题，请对照原件。");
      } else if (state.state === "running")
        setMessage("这一批仍在处理中，请稍后查看进度。不会重复发送。");
      else if (state.state === "unknown")
        setMessage("暂时无法确认这一批结果，请稍后查看进度；不会重复发送。");
      else if (state.state === "failed")
        setMessage(
          state.resumable
            ? "已确认这一批未发送，可再次尝试。"
            : "未能从资料中生成可用结果，请对照原件。",
        );
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(
          error instanceof IntakeClientError && error.code === "USAGE_LIMIT"
            ? preparingPages
              ? "今日上传额度不足，原资料和已准备页面已保留，可稍后继续。"
              : "AI 额度暂不足，原资料和已完成批次已保留。"
            : "处理暂未完成，请稍后查看进度。已保留这次操作，不会重复发送。",
        );
    } finally {
      running.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <div className="learning-preparation-actions">
      <p>
        如果这是没有可用文字的扫描 PDF，可以补充识别后生成练习。页面截图会交给
        AI 处理。
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => void run()}
      >
        {busy
          ? "正在处理…"
          : !progress
            ? "补识别并生成练习"
            : progress.state === "failed" && progress.resumable
              ? "重试未发送批次"
              : progress.state === "unknown"
                ? "尝试接回结果"
                : progress.state === "queued"
                  ? "继续识别"
                  : "查看识别进度"}
      </Button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
