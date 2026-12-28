import { useEffect, useRef, useState } from "react";
import { ScanText } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Inputs, ScanProgress } from "../../lib/exams/contract";
import { type Client, ExamError } from "./client";

export async function scanRange(
  client: Client,
  request: Parameters<Client["scan"]>[0],
  signal: AbortSignal,
  report: (state: ScanProgress) => void,
) {
  while (true) {
    signal.throwIfAborted();
    const state = await client.scan(request, signal);
    signal.throwIfAborted();
    report(state);
    if (state.checked === state.total) return state;
    if (state.busy) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

export function ScanRecovery({
  client,
  courseId,
  source,
  title,
  restored,
  interrupted,
  onBusy,
  adjust,
  singlePage,
  replace,
  onCourses,
  resume,
  useReadable,
}: {
  client: Client;
  courseId: string;
  source: Inputs["sources"][number];
  title: string;
  restored: boolean;
  interrupted?: string;
  onBusy: (value: boolean) => void;
  adjust: () => void;
  singlePage: boolean;
  replace: () => void;
  onCourses: () => void;
  resume: () => void;
  useReadable: () => void;
}) {
  const { versionId, allPages, from = 1 } = source;
  const explicit = source.from !== undefined || source.to !== undefined;
  const [last, setLast] = useState(source.to);
  const [progress, report] = useState<ScanProgress>();
  const [running, setRunning] = useState(false);
  const [notice, tell] = useState(interrupted ?? "");
  const region = useRef<HTMLDivElement>(null);
  const task = useRef<AbortController | null>(null);
  const to = source.to ?? last ?? from;
  const range =
    from === to ? "第 " + from + " 页" : "第 " + from + "–" + to + " 页";
  const complete = progress && progress.checked === progress.total;
  const blank = complete && !progress.readable;
  const onlyPage = singlePage || (last === 1 && (!source.to || allPages));
  const detail =
    explicit && progress && !complete
      ? "已处理 " +
        progress.checked +
        " / " +
        progress.total +
        " 页，剩余 " +
        (progress.total - progress.checked) +
        " 页待识别。"
      : "";

  useEffect(() => {
    region.current?.focus({ preventScroll: true });
    region.current?.scrollIntoView({ block: "center" });
    const controller = new AbortController();
    // The shell can restore an old offset more than once as saved progress
    // and history arrive. Yield to the first user interaction or focus change.
    if (restored) {
      const stop = () => window.removeEventListener("scroll", reveal);
      function reveal() {
        const target = region.current;
        if (!target || document.activeElement !== target) return stop();
        const action = target.querySelector("button") ?? target;
        const box = action.getBoundingClientRect();
        if (box.top < 64 || box.bottom > window.innerHeight - 70) {
          const anchor =
            target.offsetHeight + 150 <= window.innerHeight ? target : action;
          anchor.scrollIntoView({ block: "center", behavior: "instant" });
        }
      }
      const signal = controller.signal;
      window.addEventListener("scroll", reveal, { signal });
      for (const event of ["pointerdown", "wheel", "keydown", "touchstart"])
        window.addEventListener(event, stop, { once: true, signal });
    }
    if (explicit) {
      // Only count pages in this selection. Reload never initiates a scan.
      client
        .get(
          {
            courseId,
            coverage: versionId,
            from,
            ...(source.to ? { to: source.to } : {}),
          },
          controller.signal,
        )
        .then(({ coverage }) => {
          if (controller.signal.aborted) return;
          const end = from + coverage.total - 1;
          if (source.to && source.to !== end) throw Error();
          setLast(end);
          report((prior) => prior ?? { ...coverage, busy: false });
        })
        .catch(() => {
          if (!controller.signal.aborted)
            tell("暂时无法核对已识别页数，请重试。");
        });
    } else if (source.to === undefined) {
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
  }, [client, courseId, versionId, from, source.to, restored, explicit]);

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
        end = preview.total;
      }
      const state = await scanRange(
        client,
        { versionId, courseId, from, to: end },
        controller.signal,
        report,
      );
      if (state.readable && !controller.signal.aborted) resume();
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
        《{title}》
        {onlyPage && !progress?.readable
          ? "唯一一页没有可读文字"
          : restored
            ? "已保留上次的选页"
            : allPages
              ? "已全选 " + to + " 页"
              : explicit
                ? "已选择第 " +
                  from +
                  (last && last !== from ? "–" + last : "") +
                  " 页"
                : "所选页没有可读文字"}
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
            ? onlyPage
              ? "这份资料只有一页，未识别到文字。请更换资料，或到课程中检查原件。"
              : range + "未识别到文字，可能是空白页或图片不清晰。请调整页码。"
            : complete
              ? "所选页面已处理，可继续分析资料。"
              : onlyPage
                ? notice ||
                  "请换一份资料。如果原件上有文字，也可以先用 OCR 识别。"
                : explicit && (last || notice)
                  ? detail +
                    (notice ||
                      "将分批识别" +
                        range +
                        "，跳过已有文字和已处理的页面，完成后继续分析资料。")
                  : notice ||
                    (last
                      ? "将分批识别" +
                        range +
                        "。" +
                        "OCR 会跳过已有文字的页面，完成后继续分析资料。"
                      : "正在读取页数…")}
      </p>
      {(running ||
        (explicit && progress && !complete && progress.checked > 0)) && (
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
            {onlyPage && (
              <Button
                type="button"
                variant={progress?.readable ? "outline" : "default"}
                onClick={replace}
              >
                换一份资料
              </Button>
            )}
            {complete && !blank ? (
              <Button type="button" onClick={resume}>
                继续分析资料
              </Button>
            ) : (
              !blank && (
                <Button
                  type="button"
                  variant={onlyPage ? "outline" : "default"}
                  disabled={!last && !notice}
                  onClick={scan}
                >
                  <ScanText size={18} aria-hidden />
                  {notice || restored ? "继续识别" : "识别所选页面文字"}
                </Button>
              )
            )}
            {explicit && !!progress?.readable && !complete && (
              <Button
                type="button"
                variant="outline"
                className="h-auto"
                onClick={useReadable}
              >
                <span className="text-balance">
                  仅用当前 {progress.readable} 页文字分析，将跳过其余{" "}
                  {progress.total - progress.readable} 页
                </span>
              </Button>
            )}
            {onlyPage ? (
              <Button type="button" variant="ghost" onClick={onCourses}>
                查看课程资料
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={adjust}>
                调整页码
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
