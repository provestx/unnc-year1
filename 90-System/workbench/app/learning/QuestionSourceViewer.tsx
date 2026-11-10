"use client";
import { RefreshCw, X } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { PdfReader } from "../pdf-reader";
import { personalOriginalSchema } from "../../lib/materials/display";
import "./question-source-viewer.css";

export function QuestionSourceViewer({
  materialVersionId,
  page,
  ownerId,
  returnFocusId,
  onClose,
}: {
  materialVersionId: string;
  page: number;
  ownerId: string;
  returnFocusId?: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [originalId, setOriginalId] = useState("");
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [outOfRange, setOutOfRange] = useState(false);
  const [readingPage, setReadingPage] = useState(page);
  useLayoutEffect(() => {
    const entry = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => {
      requestAnimationFrame(() => {
        const target =
          (returnFocusId && document.getElementById(returnFocusId)) || entry;
        if (target?.isConnected) target.focus({ preventScroll: true });
      });
    };
  }, [returnFocusId]);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `/api/local/v2/materials/preview?materialVersionId=${encodeURIComponent(materialVersionId)}`,
          {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (response.status === 401)
          window.dispatchEvent(new Event("workbench-auth-expired"));
        if (!response.ok) throw new Error("unavailable");
        const data = z
          .object({
            contractVersion: z.literal("unnc-stage2-v1"),
            materialVersionId: z.literal(materialVersionId),
            personalOriginal: personalOriginalSchema.nullable(),
          })
          .strict()
          .parse(await response.json());
        if (
          !data.personalOriginal ||
          data.personalOriginal.materialVersionId !== materialVersionId
        )
          throw new Error("unavailable");
        if (!controller.signal.aborted)
          setOriginalId(data.personalOriginal.originalId);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, [materialVersionId, retry]);
  return (
    <dialog
      ref={dialog}
      className="question-source-viewer"
      aria-label="查看题目来源"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="source-viewer-header">
        <div>
          <h2>查看原资料</h2>
          <p>来源第 {page} 页</p>
        </div>
        <button type="button" onClick={onClose}>
          <ControlIcon icon={X} />
          关闭并返回题目
        </button>
      </header>
      {failed ? (
        <div role="alert">
          <p>原资料暂时无法读取。</p>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setRetry((value) => value + 1);
            }}
          >
            <ControlIcon icon={RefreshCw} />
            重试读取原资料
          </button>
        </div>
      ) : originalId ? (
        <>
          <p className="source-viewer-original">
            <a
              href={`/api/local/v2/materials/original?originalId=${encodeURIComponent(originalId)}#page=${page}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              在新窗口打开原文件
            </a>
          </p>
          {outOfRange && (
            <p role="status">
              记录的来源页码超出原件范围，当前显示可用的末页；请核对来源。
            </p>
          )}
          <PdfReader
            url={`/api/local/v2/materials/original?originalId=${encodeURIComponent(originalId)}`}
            name="原资料"
            page={readingPage}
            onPageChange={(value, replace) => {
              if (replace && value !== page) setOutOfRange(true);
              setReadingPage(value);
            }}
            expectedOwner={ownerId}
          />
        </>
      ) : (
        <p role="status">正在读取原资料…</p>
      )}
    </dialog>
  );
}
