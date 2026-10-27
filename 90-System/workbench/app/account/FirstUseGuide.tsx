"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { WorkbenchLocation } from "../../hooks/use-workbench-location";
import { useGuideAttention } from "../../hooks/use-guide-attention";
import { createLearningClient } from "../../lib/learning/client";
import { uuid } from "../../lib/stage2-contracts";
import { useFirstPracticeState } from "./first-practice-state";
import "./first-use-guide.css";
import "./guide-attention.css";

type Choice = {
  status: "active" | "paused" | "done";
  courseId?: string;
  materialId?: string;
  sessionId?: string;
  intakeId?: string;
};
function load(key: string): Choice | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || !["active", "paused", "done"].includes(value.status))
      return null;
    return {
      status: value.status,
      ...Object.fromEntries(
        ["courseId", "materialId", "sessionId", "intakeId"]
          .filter((k) => uuid.safeParse(value[k]).success)
          .map((k) => [k, value[k]]),
      ),
    };
  } catch {
    return null;
  }
}
const visible = (element: HTMLElement) => {
  const modal = document.querySelector(
    'dialog[open], [role="dialog"][data-state="open"]',
  );
  return (
    (!modal || modal.contains(element)) &&
    Boolean(element.getClientRects().length) &&
    !element.closest("[hidden], [inert], [aria-hidden=true]")
  );
};

export function FirstUseGuide({
  accountId,
  csrfToken,
  location,
  onCourses,
  onProcessing,
  onPractice,
  onReport,
}: {
  accountId: string;
  csrfToken: string;
  location: WorkbenchLocation;
  onCourses: (courseId?: string) => void;
  onProcessing: (intakeId?: string) => void;
  onPractice: (materialId?: string, sessionId?: string) => void;
  onReport: (sessionId: string) => void;
}) {
  const key = `unnc:first-practice-guide:v2:${accountId}`;
  const [choice, setChoice] = useState<Choice | null>(() => load(key));
  const [historyState, setHistoryState] = useState("loading");
  const [retry, setRetry] = useState(0);
  const [locateTick, setLocateTick] = useState(0);
  const [targetFound, setTargetFound] = useState(false);
  const target = useRef<HTMLElement | null>(null);
  const resumeButton = useRef<HTMLButtonElement>(null);
  const currentAction = useRef<HTMLButtonElement>(null);
  const beginFocus = useRef(false);
  const restoreFocus = useRef(false);
  const title = useId();
  const hint = useId();
  const evidence = useFirstPracticeState(accountId);
  const library = evidence.library;
  const active = choice?.status === "active";
  const pause = (status: "paused" | "done") => {
    restoreFocus.current = true;
    setChoice((previous) => ({ ...previous, status }));
  };
  useEffect(() => {
    if (active && beginFocus.current) {
      beginFocus.current = false;
      currentAction.current?.focus({ preventScroll: true });
    }
    if (!active && restoreFocus.current) {
      restoreFocus.current = false;
      resumeButton.current?.focus({ preventScroll: true });
    }
  }, [active]);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setHistoryState("failed");
    }, 12000);
    createLearningClient({ accountId, csrfToken, signal: controller.signal })
      .history()
      .then((history) => {
        if (controller.signal.aborted) return;
        setHistoryState(history.length ? "experienced" : "empty");
        // Previous dismissal (including the old static guide) remains a preference.
        let dismissed = false;
        try {
          dismissed =
            localStorage.getItem(`unnc:first-use-guide:v1:${accountId}`) ===
            "dismissed";
        } catch {}
        if (!history.length && !dismissed)
          setChoice((previous) => previous ?? { status: "active" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setHistoryState("failed");
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [accountId, csrfToken, retry]);
  useEffect(() => {
    if (choice) {
      try {
        localStorage.setItem(key, JSON.stringify(choice));
      } catch {}
    }
  }, [choice, key]);

  const routeQueue = evidence.queue?.items.find(
    (item) =>
      item.intakeId ===
      (location.view === "processing" ? location.intake : choice?.intakeId),
  );
  const routeAnswer =
    location.view === "practice" && location.psid === evidence.answer?.sessionId
      ? evidence.answer
      : null;
  const routeReport =
    location.view === "report" && location.rroute === evidence.report?.sessionId
      ? evidence.report
      : null;
  const routeMaterial =
    routeAnswer?.materialId ||
    routeReport?.materialId ||
    (location.view === "practice" ? location.mid : "");
  const routeCourse =
    (location.view === "courses" &&
      library?.courses.find((c) => c.courseId === location.course)?.courseId) ||
    (location.view === "processing" && routeQueue?.courseId) ||
    library?.materials.find((m) => m.materialVersionId === routeMaterial)
      ?.courseId;
  // Remember references only. An explicit new practice clears the old session;
  // a course switch clears all references before deriving this course's step.
  if (active && choice) {
    const next: Choice =
      routeCourse && routeCourse !== choice.courseId
        ? { status: "active", courseId: routeCourse }
        : { ...choice };
    if (location.view === "processing" && location.intake)
      next.intakeId = location.intake;
    if (location.view === "practice") {
      if (routeMaterial) {
        next.materialId = routeMaterial;
        delete next.intakeId;
      }
      if (location.psid) next.sessionId = location.psid;
      else delete next.sessionId;
    }
    if (location.view === "report" && location.rroute) {
      next.sessionId = location.rroute;
      if (routeReport?.materialId) next.materialId = routeReport.materialId;
    }
    if (JSON.stringify(choice) !== JSON.stringify(next)) setChoice(next);
  }
  const courseId =
    routeCourse || choice?.courseId || library?.courses[0]?.courseId;
  const scopeChanged = Boolean(
    choice?.courseId && courseId !== choice.courseId,
  );
  const queueItem = routeQueue?.courseId === courseId ? routeQueue : undefined;
  const wantedMaterial = routeMaterial || (!scopeChanged && choice?.materialId);
  const materialId =
    routeMaterial ||
    (queueItem?.state === "archived" && queueItem.materialVersionId) ||
    library?.materials.find(
      (m) => m.materialVersionId === wantedMaterial && m.courseId === courseId,
    )?.materialVersionId ||
    library?.materials.find((m) => m.courseId === courseId)?.materialVersionId;
  const sessionId =
    location.view === "practice"
      ? location.psid
      : location.view === "report"
        ? location.rroute
        : !scopeChanged && choice?.sessionId;
  const answer =
    evidence.answer?.sessionId === sessionId &&
    evidence.answer?.materialId === materialId
      ? evidence.answer
      : null;
  const report = routeReport;
  const preparation =
    evidence.preparation?.materialId === materialId
      ? evidence.preparation
      : null;
  const selectorId = (value: string | undefined) => CSS.escape(value ?? "");
  let step = 1,
    heading = "建一门课程",
    detail = "打开“新建课程”，填写名称后创建。",
    selector =
      '[data-first-practice="create-course"] input, [data-first-practice="open-course"]',
    destination = () => onCourses();
  let action = "前往课程";
  if ((!library?.ready || library.error) && !queueItem) {
    heading = library?.error ? "课程资料暂未读到" : "正在核对课程与资料";
    detail = library?.error
      ? "尚未确认进度，请重新读取课程资料。"
      : "正在读取账号数据，稍后可暂停或重试。";
    selector = ".stage2-workspace button";
  } else if (library?.courses.length || queueItem) {
    step = 2;
    heading = "上传一份课程资料";
    detail = "选择资料并核对课程，归档确认后继续。";
    selector = 'dialog[open] input[type=file], [data-first-practice="upload"]';
    destination = () => onCourses(courseId);
    action = "打开这门课程";
    if (queueItem && queueItem.state !== "archived") {
      step = 3;
      heading = ["queued", "processing"].includes(queueItem.state)
        ? "等待资料处理与归档"
        : "这份资料还需要处理";
      detail = ["queued", "processing"].includes(queueItem.state)
        ? "处理中，尚未归档。稍后可恢复引导。"
        : "尚未归档，请核对本次处理状态。";
      selector = `[data-guide-intake="${selectorId(queueItem.intakeId)}"]`;
      destination = () => onProcessing(queueItem.intakeId);
      action = "查看这份处理状态";
    } else if (materialId) {
      step = 4;
      heading = "从这份资料进入练习";
      detail = "已归档，接着用这份资料练习。";
      selector = `[data-guide-material="${selectorId(materialId)}"]`;
      if (location.view === "processing")
        selector = `[data-guide-intake="${selectorId(queueItem?.intakeId)}"] .processing-item-actions button`;
      destination = () => onCourses(courseId);
      action = "返回这份课程资料";
      if (location.view === "practice") {
        heading = preparation?.ready
          ? "开始本轮练习"
          : preparation?.state === "failed"
            ? "题目读取未完成"
            : "准备本轮题目";
        detail = preparation?.ready
          ? "选好本轮题目，再开始个人练习。"
          : "先核对题目；没有回忆题时，由你选择是否生成。";
        selector = preparation?.ready
          ? '[data-first-practice="start-practice"]'
          : '[data-first-practice="generate-questions"]';
        destination = () => onPractice(materialId);
        action = "返回本轮练习";
      }
    }
  }
  if (sessionId) {
    step = 5;
    heading = "完成作答并确认保存";
    detail = answer
      ? `已确认保存 ${answer.saved}/${answer.total} 题。`
      : "返回本轮，核对已保存的答案。";
    selector = `.recall-answer-page textarea:nth-of-type(1)`;
    if (answer) selector = `[data-guide-question="${answer.next}"]`;
    destination = () => onPractice(materialId || undefined, sessionId);
    action = "继续本轮作答";
    if (answer?.failed || answer?.blocked || answer?.saving || answer?.dirty) {
      detail = answer.blocked
        ? "结果待确认或暂不可写，请核对原操作。"
        : answer.failed
          ? "保存未成功，输入仍保留。请重试或核对。"
          : "作答正在保存，确认后再继续。";
      if (answer.failed || answer.blocked)
        selector = '[data-first-practice="save-recovery"], .recall-answer-next';
    } else if (answer && answer.saved === answer.total && answer.gradeable) {
      step = 6;
      heading = "由你开始 AI 批改";
      detail = "本轮已确认保存。核对额度后，由你开始 AI 批改。";
      selector = '[data-first-practice="grade"]';
    }
    if (
      (answer?.job &&
        (["queued", "running", "validated", "unknown"].includes(answer.job) ||
          (answer.job === "complete" &&
            answer.latestGraded &&
            !answer.dirty &&
            !answer.saving &&
            !answer.blocked) ||
          (["failed", "cancelled"].includes(answer.job) &&
            !answer.gradeable &&
            !answer.dirty))) ||
      report
    ) {
      step = 7;
      heading = "查看本轮批改报告";
      detail = "批改已提交，请查看本次报告状态。";
      selector = '.recall-answer-next a[href*="/practice/reports/"]';
      destination = () => onReport(sessionId);
      action = "打开本轮报告";
      if (report) {
        selector = ".grading-report-page";
        heading =
          report.ready && report.phase === "complete" && report.latestGraded
            ? "本轮报告已显示"
            : "本轮报告仍待完成";
        detail =
          report.ready && report.phase === "complete" && report.latestGraded
            ? "本轮已完成，可逐题对照原答与反馈。"
            : "本轮报告尚未完成，请核对状态或重新读取。";
        if (
          report.ready &&
          report.phase === "complete" &&
          !report.latestGraded
        ) {
          detail = "这是此前的批改。最新作答尚未全部批改，请返回本轮。";
          selector = ".first-practice-no-target";
          destination = () => onPractice(materialId || undefined, sessionId);
          action = "返回本轮作答";
        }
      }
    }
  }
  const complete = Boolean(
    report?.ready && report.phase === "complete" && report.latestGraded,
  );
  const { regionRef, headingRef } = useGuideAttention({
    scopeKey: key,
    step: complete ? 8 : step,
    active,
    ready: Boolean(library?.ready && !library.error),
    deferred: Boolean(
      (queueItem && queueItem.state !== "archived") ||
      answer?.dirty ||
      answer?.saving ||
      answer?.failed ||
      answer?.blocked ||
      (step === 7 && !complete) ||
      preparation?.state === "failed",
    ),
  });
  const inPlace = targetFound;
  // Outline a real control without a modal, overlay, auto-click or focus theft.
  useEffect(() => {
    if (!active) {
      target.current = null;
      return;
    }
    let marked: HTMLElement | null = null;
    let oldDescription: string | null = null;
    let dialogHint: HTMLElement | null = null;
    const clear = () => {
      dialogHint?.remove();
      dialogHint = null;
      if (marked) {
        marked.removeAttribute("data-first-practice-target");
        if (oldDescription === null) marked.removeAttribute("aria-describedby");
        else marked.setAttribute("aria-describedby", oldDescription);
      }
    };
    const locate = () => {
      let next =
        Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
          visible,
        ) ?? null;
      const uploadDialog = selector.includes('first-practice="upload"')
        ? document.querySelector<HTMLDialogElement>("dialog[open]")
        : null;
      const uploadFailed = Boolean(
        uploadDialog?.querySelector(".intake-error"),
      );
      if (
        uploadDialog &&
        !uploadFailed &&
        uploadDialog.querySelector<HTMLInputElement>("input[type=file]")?.files
          ?.length
      )
        next =
          uploadDialog.querySelector<HTMLElement>(
            "[data-guide-upload-submit]",
          ) ?? next;
      const modalText = uploadFailed
        ? "上传还未成功：请按页面错误提示核对文件或重试原操作。引导仍停留在上传这一步。"
        : next?.matches("[data-guide-upload-submit]")
          ? "文件已选择。核对课程和选项，再由你按上传按钮；等待结果时请勿重复提交。"
          : "引导当前一步：选择课程资料并核对课程，再由你上传。上传失败会保留在本步。";
      target.current = next;
      setTargetFound(Boolean(next));
      if (next === marked) {
        if (dialogHint && dialogHint.textContent !== modalText)
          dialogHint.textContent = modalText;
        return;
      }
      clear();
      marked = next;
      if (next) {
        const dialog = next.closest("dialog");
        if (dialog) {
          dialogHint = document.createElement("p");
          dialogHint.className = "first-practice-dialog-hint";
          dialogHint.textContent = modalText;
          const anchor = next.closest("label") ?? next;
          anchor.parentElement?.insertBefore(dialogHint, anchor);
        }
        oldDescription = next.getAttribute("aria-describedby");
        next.setAttribute("data-first-practice-target", "true");
        next.setAttribute(
          "aria-describedby",
          [oldDescription, hint].filter(Boolean).join(" "),
        );
      }
    };
    locate();
    const observer = new MutationObserver(locate);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "disabled"],
    });
    return () => {
      observer.disconnect();
      clear();
      target.current = null;
    };
  }, [active, selector, hint, locateTick, location.view]);
  const locate = () => {
    const element = target.current;
    if (!element || !visible(element)) {
      destination();
      setLocateTick((value) => value + 1);
      return;
    }
    const details = element.closest("details");
    if (details) details.open = true;
    if (!element.matches("input,textarea,button,a,select,[tabindex]"))
      element.tabIndex = -1;
    element.scrollIntoView({ block: "center", behavior: "instant" });
    element.focus({ preventScroll: true });
  };
  if (!active)
    return (
      <section
        className="first-use-guide first-practice-guide-idle"
        aria-label="新手练习引导"
      >
        <span>
          {choice?.status === "done"
            ? "已完成一轮练习引导"
            : choice?.status === "paused"
              ? "练习引导已暂停"
              : "新手练习引导"}
        </span>
        <button
          ref={resumeButton}
          type="button"
          onClick={() => {
            beginFocus.current = true;
            setChoice((previous) => ({ ...previous, status: "active" }));
          }}
        >
          {choice?.status === "paused" ? "恢复本轮引导" : "带我完成一轮练习"}
        </button>
        {historyState === "failed" && (
          <button
            type="button"
            onClick={() => {
              setHistoryState("loading");
              setRetry((value) => value + 1);
            }}
          >
            重新核对引导状态
          </button>
        )}
      </section>
    );
  return (
    <section
      ref={regionRef}
      className="first-use-guide first-practice-guide"
      aria-labelledby={title}
      data-guide-step={step}
    >
      <div className="first-practice-heading">
        <span>一轮练习 · 第 {step}/7 步</span>
        <button type="button" onClick={() => pause("paused")}>
          暂停引导
        </button>
      </div>
      <h2 id={title} ref={headingRef} tabIndex={-1}>
        {heading}
      </h2>
      <p id={hint} role="status">
        {detail}
      </p>
      <div className="first-practice-actions">
        {!complete && (
          <button
            ref={currentAction}
            className="first-practice-primary"
            type="button"
            onClick={locate}
          >
            {inPlace ? "定位当前操作" : action}
          </button>
        )}
        {complete && (
          <button
            ref={currentAction}
            className="first-practice-primary"
            type="button"
            onClick={() => pause("done")}
          >
            结束引导
          </button>
        )}
        <button
          type="button"
          className="first-practice-skip"
          onClick={() => pause("paused")}
        >
          跳过，自己操作
        </button>
      </div>
    </section>
  );
}
