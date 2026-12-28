"use client";
import { useEffect, useRef, useState } from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { ActionPendingLabel } from "../../components/action-control";
import { RefreshCw, Sparkles } from "lucide-react";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import { prepareArchivedPdfBatch } from "../../lib/intake/pdf-upload";
import { IntakeClientError } from "../../lib/intake/client";
import { stageArchivedPdfPages } from "../../lib/materials/archived-ocr-preparation";
import {
  archivedOcrStatus,
  startArchivedOcr,
  stageArchivedOcrPage,
  advanceArchivedOcr,
  archivedPdfOriginal,
} from "../../lib/materials/archived-ocr-client";
import type { ArchivedOcrProgress } from "../../lib/stage2-contracts";

const oversizedMessage =
  "页面截图超过发送上限，识别已暂停。原件已保留，请返回资料查看。";

export function ArchivedOcrControl({
  onControl,
  accountId,
  csrfToken,
  materialVersionId,
  onReady,
}: {
  onControl?: (button: HTMLButtonElement | null) => void;
  accountId: string;
  csrfToken: string;
  materialVersionId: string;
  onReady: () => void;
}) {
  const [progress, setProgress] = useState<ArchivedOcrProgress | null>(null),
    [oversized, setOversized] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const running = useRef(false),
    scope = useRef<AbortController | null>(null);
  const operationKey = `archived-ocr:${accountId}:${materialVersionId}`;
  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    void archivedOcrStatus({
      materialVersionId,
      csrfToken,
      signal: controller.signal,
    })
      .then((state) => {
        if (controller.signal.aborted || running.current) return;
        setProgress(state);
        if (!state) return;
        if (state.state === "failed")
          setMessage(
            state.resumable
              ? "上次请求没有发出，可以继续识别。"
              : "未能从资料中生成可用结果，请对照原件。",
          );
        else if (
          state.state === "preparing" &&
          state.stagedPages < state.pageCount
        )
          setMessage(
            `上次页面准备未完成（${state.stagedPages}/${state.pageCount}）。可继续，不会重复发送已准备页。`,
          );
        else if (state.state === "unknown")
          setMessage("暂时无法确认识别结果。查看进度不会重复发送。");
        else if (state.state === "queued" || state.state === "running")
          setMessage("识别尚未完成，可继续查看进度。不会重复发送。");
      })
      .catch(() => {});
    return () => controller.abort();
  }, [csrfToken, materialVersionId]);
  const canContinue =
    progress &&
    ((progress.state === "preparing" && !oversized) ||
      progress.state === "queued" ||
      (progress.state === "failed" && progress.resumable));
  const run = async () => {
    const controller = scope.current;
    if (!controller || controller.signal.aborted || running.current) return;
    running.current = true;
    beginPending(() => {
      setBusy(true);
      setMessage("");
    });
    const ctx = { materialVersionId, csrfToken, signal: controller.signal };
    let preparingPages = false;
    try {
      let state = await archivedOcrStatus(ctx);
      if (controller.signal.aborted) return;
      // Checking an existing operation cannot authorize a new OCR start.
      if (
        progress &&
        (!state ||
          state.revisionId !== progress.revisionId ||
          state.operationId !== progress.operationId)
      ) {
        setMessage("识别进度已变化，请重新打开资料查看。");
        return;
      }
      const checking = !!progress && !canContinue;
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
      if (!checking && state.state === "preparing") {
        preparingPages = true;
        setMessage("正在读取原件并准备页面截图。原资料会保留。");
        const file = await archivedPdfOriginal(ctx);
        state = await stageArchivedPdfPages({
          initial: state,
          signal: controller.signal,
          prepare: (first, signal) =>
            prepareArchivedPdfBatch(file, first, signal),
          stage: (revisionId, page, image) =>
            stageArchivedOcrPage(ctx, revisionId, page, image),
          progress: (state) => {
            setProgress(state);
            setMessage(`已准备页面 ${state.stagedPages}/${state.pageCount}。`);
          },
        });
        preparingPages = false;
      }
      if (!checking && state.state === "failed" && state.resumable) {
        state = await advanceArchivedOcr(ctx, state.revisionId, true);
        setProgress(state);
      }
      if (state.state === "running") {
        state = await advanceArchivedOcr(ctx, state.revisionId);
        setProgress(state);
      }
      while (!checking && state.state === "queued") {
        setMessage("正在识别并生成练习，已完成的内容会保留。");
        state = await advanceArchivedOcr(ctx, state.revisionId);
        setProgress(state);
      }
      if (state.state === "unknown") {
        setMessage("正在查找已保存的结果，不会重复发送。");
        state = await advanceArchivedOcr(ctx, state.revisionId);
        setProgress(state);
        while (!checking && state.state === "queued") {
          state = await advanceArchivedOcr(ctx, state.revisionId);
          setProgress(state);
        }
      }
      if (state.state === "queued" || state.state === "preparing") {
        setMessage(
          state.state === "preparing" && oversized
            ? oversizedMessage
            : "还有页面待识别。继续时会保留已完成的内容。",
        );
      } else if (state.state === "complete") {
        try {
          sessionStorage.removeItem(operationKey);
        } catch {}
        if (state.hasQuestions) {
          setMessage("识别完成，正在读取练习题。");
          onReady();
        } else setMessage("识别已完成，但没有生成可用练习题，请对照原件。");
      } else if (state.state === "running")
        setMessage("识别仍在进行，请稍后查看进度。");
      else if (state.state === "unknown")
        setMessage("暂时无法确认识别结果。查看进度不会重复发送。");
      else if (state.state === "failed")
        setMessage(
          state.resumable
            ? "上次请求没有发出，可以继续识别。"
            : "未能从资料中生成可用结果，请对照原件。",
        );
    } catch (error) {
      if (controller.signal.aborted) return;
      if (
        error instanceof IntakeClientError &&
        (error.status === 413 || error.uploadIssue === "pdf_resource_limit")
      ) {
        setOversized(true);
        setMessage(oversizedMessage);
        return;
      }
      setMessage(
        error instanceof IntakeClientError && error.code === "USAGE_LIMIT"
          ? preparingPages
            ? "AI 服务当前无法受理，原资料和已准备页面已保留，可稍后继续。"
            : "AI 服务当前无法受理，原资料和已完成的内容会保留。"
          : error instanceof IntakeClientError && error.code === "INVALID_INPUT"
            ? "页面准备失败，没有发出识别请求。已保留原件，可稍后重试。"
            : "处理暂未完成，请稍后查看进度。不会重复发送。",
      );
    } finally {
      running.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return (
    <div className="learning-preparation-ocr">
      <p>原件会保留。页面截图会交给 AI 处理。</p>
      <Button
        ref={onControl}
        data-first-practice="generate-questions"
        type="button"
        disabled={busy}
        {...actionPendingProps(busy)}
        title={busy ? "正在识别，请稍候" : undefined}
        onClick={() => void run()}
      >
        <ControlIcon
          icon={
            progress &&
            (progress.state === "failed" ||
              progress.state === "unknown" ||
              progress.state === "queued")
              ? RefreshCw
              : Sparkles
          }
        />
        <ActionPendingLabel pending={busy} pendingLabel="正在处理…">
          {!progress
            ? "识别并生成练习题"
            : canContinue
              ? "继续识别"
              : "查看识别进度"}
        </ActionPendingLabel>
      </Button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
