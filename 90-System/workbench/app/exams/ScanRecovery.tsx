import { useEffect, useRef, useState } from "react";
import { ScanText } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Inputs, ScanProgress } from "../../lib/exams/contract";
import { type Client, ExamError } from "./client";

export function ScanRecovery({
  client,
  courseId,
  source,
  title,
  restored,
  onBusy,
  adjust,
  resume,
}: {
  client: Client;
  courseId: string;
  source: Inputs["sources"][number];
  title: string;
  restored: boolean;
  onBusy: (value: boolean) => void;
  adjust: () => void;
  resume: () => void;
}) {
  const { versionId, from = 1 } = source;
  const [last, setLast] = useState(source.to);
  const [progress, report] = useState<ScanProgress>();
  const [running, setRunning] = useState(false);
  const [notice, tell] = useState("");
  const region = useRef<HTMLDivElement>(null);
  const task = useRef<AbortController | null>(null);
  const to = source.to ?? Math.min(from + 7, last ?? from + 7);
  const range =
    from === to ? "第 " + from + " 页" : "第 " + from + "–" + to + " 页";
  const blank =
    progress?.checked === progress?.total && progress?.readable === 0;

  useEffect(() => {
    region.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView({ block: "center" });
    const controller = new AbortController();
    // On reload the shell may restore an older scroll offset after its
    // content resize. Keep the focused recovery visible until user input.
    if (restored) {
      const stop = () => window.removeEventListener("scroll", reveal);
      function reveal() {
        const target = region.current;
        if (!target || document.activeElement !== target) return stop();
        const box = target.getBoundingClientRect();
        if (box.bottom < 64 || box.top > window.innerHeight - 70) {
          stop();
          target.scrollIntoView({ block: "center", behavior: "instant" });
        }
      }
      const signal = controller.signal;
      window.addEventListener("scroll", reveal, { signal });
      for (const event of ["pointerdown", "wheel", "keydown", "touchstart"])
        window.addEventListener(event, stop, { once: true, signal });
    }
    if (source.to === undefined) {
      client
        .get({ courseId, preview: versionId, page: from }, controller.signal)
        .then(({ preview }) => {
          if (!controller.signal.aborted) setLast(preview.total);
        })
        .catch(() => {
          if (!controller.signal.aborted) tell("暂时无法读取页数，请重试。");
        });
    }
    return () => {
      controller.abort();
      task.current?.abort();
    };
  }, [client, courseId, versionId, from, source.to, restored]);

  async function scan() {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    onBusy(true);
    setRunning(true);
    tell("");
    try {
      let end = to;
      if (!last) {
        const { preview } = await client.get(
          { courseId, preview: versionId, page: from },
          controller.signal,
        );
        setLast(preview.total);
        end = Math.min(end, preview.total);
      }
      while (!controller.signal.aborted) {
        const state = await client.scan(
          { versionId, courseId, from, to: end },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        report(state);
        if (state.checked === state.total) {
          if (state.readable) resume();
          return;
        }
        if (state.busy)
          await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      tell(
        error instanceof ExamError &&
          ["FORBIDDEN", "AUTH_REQUIRED", "SOURCE_UNAVAILABLE"].includes(
            error.code,
          )
          ? error.message
          : "识别暂时中断，已完成的页面会保留。",
      );
    } finally {
      if (task.current === controller) {
        task.current = null;
        onBusy(false);
        setRunning(false);
      }
    }
  }
  return (
    <div
      className="exam-progress exam-scan"
      ref={region}
      tabIndex={-1}
      role="region"
      aria-label="扫描页文字识别"
    >
      <strong>
        《{title}》{restored ? "已保留上次的选页" : "所选页没有可读文字"}
      </strong>
      <p role="status" aria-live="polite">
        {running
          ? "正在识别" +
            range +
            "…" +
            (progress
              ? " 已处理 " + progress.checked + " / " + progress.total + " 页。"
              : "")
          : blank
            ? range + "未识别到文字，可能是空白页或图片不清晰。请调整页码。"
            : notice ||
              (last
                ? (last > to
                    ? "共 " + last + " 页，先识别" + range + "。"
                    : "将识别" + range + "。") +
                  "OCR 会跳过已有文字的页面，完成后继续分析蓝图。"
                : "正在读取页数…")}
      </p>
      {running && (
        <progress
          aria-label="文字识别进度"
          value={progress?.checked}
          max={progress?.total ?? to - from + 1}
        />
      )}
      <div className="exam-row">
        {running ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              task.current?.abort();
              task.current = null;
              onBusy(false);
              setRunning(false);
              tell("已暂停，继续时会保留识别好的页面。");
            }}
          >
            暂停识别
          </Button>
        ) : (
          <>
            {!blank && (
              <Button type="button" disabled={!last && !notice} onClick={scan}>
                <ScanText size={18} aria-hidden />
                {notice || restored ? "继续识别" : "识别所选页面文字"}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={adjust}>
              调整页码
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
