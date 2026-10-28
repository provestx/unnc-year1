"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useGuideAttention } from "../../hooks/use-guide-attention";
import "./guide-attention.css";
import type { WorkbenchLocation } from "../../hooks/use-workbench-location";
import { createLearningClient } from "../../lib/learning/client";
import { uuid } from "../../lib/stage2-contracts";
import { useFirstPracticeState } from "./first-practice-state";
import "./first-use-guide.css";

type Choice = {
  status: "active" | "paused" | "done";
  courseId?: string;
  materialId?: string;
  sessionId?: string;
  intakeId?: string;
  uploadLocalId?: string;
  handledUploadLocalId?: string;
  uploadOriginMaterialId?: string;
  uploadOriginSessionId?: string;
};
const isLocalUploadId = (value: unknown): value is string =>
  typeof value === "string" &&
  value.startsWith("local:") &&
  uuid.safeParse(value.slice(6)).success;
function load(key: string): Choice | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || !["active", "paused", "done"].includes(value.status))
      return null;
    return {
      status: value.status,
      ...Object.fromEntries(
        [
          "courseId",
          "materialId",
          "sessionId",
          "intakeId",
          "uploadOriginMaterialId",
          "uploadOriginSessionId",
        ]
          .filter((k) => uuid.safeParse(value[k]).success)
          .map((k) => [k, value[k]]),
      ),
      ...Object.fromEntries(
        ["uploadLocalId", "handledUploadLocalId"]
          .filter((k) => isLocalUploadId(value[k]))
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
      if (currentAction.current && !currentAction.current.disabled)
        currentAction.current.focus({ preventScroll: true });
      else document.getElementById(title)?.focus({ preventScroll: true });
    }
    if (!active && restoreFocus.current) {
      restoreFocus.current = false;
      resumeButton.current?.focus({ preventScroll: true });
    }
  }, [active, title]);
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

  useEffect(() => {
    const removed = (event: Event) => {
      const detail = (
        event as CustomEvent<{ accountId?: string; localId?: string }>
      ).detail;
      if (detail?.accountId !== accountId || !isLocalUploadId(detail.localId))
        return;
      setChoice((previous) => {
        if (!previous || previous.uploadLocalId !== detail.localId)
          return previous;
        const next = { ...previous };
        delete next.uploadLocalId;
        delete next.intakeId;
        delete next.uploadOriginMaterialId;
        delete next.uploadOriginSessionId;
        return next;
      });
    };
    window.addEventListener("workbench-background-upload-removed", removed);
    return () =>
      window.removeEventListener(
        "workbench-background-upload-removed",
        removed,
      );
  }, [accountId]);
  const transfer = evidence.uploadTransfer;
  const newTransfer = Boolean(
    transfer && choice && transfer.localId !== choice.handledUploadLocalId,
  );
  const followedLocalId = newTransfer
    ? transfer?.localId
    : choice?.uploadLocalId;
  const followedTransfer =
    transfer?.localId === followedLocalId ? transfer : undefined;
  const followedReference = followedLocalId
    ? followedTransfer?.intakeId ||
      (choice?.uploadLocalId === followedLocalId
        ? choice.intakeId
        : undefined) ||
      followedLocalId
    : undefined;
  const uploadReference =
    followedReference ||
    (location.view === "processing" ? location.intake : choice?.intakeId);
  const acceptedUpload =
    evidence.upload?.intakeId === uploadReference ? evidence.upload : null;
  const routeQueue = evidence.queue?.items.find(
    (item) => item.intakeId === uploadReference,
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
  const followedMaterial =
    (routeQueue?.state === "archived" && routeQueue.materialVersionId) ||
    (choice?.uploadLocalId === followedLocalId
      ? choice?.materialId
      : undefined);
  const originMaterial = newTransfer
    ? location.view === "practice"
      ? routeMaterial
      : undefined
    : choice?.uploadOriginMaterialId;
  const originSession = newTransfer
    ? location.view === "practice"
      ? location.psid
      : undefined
    : choice?.uploadOriginSessionId;
  const sameOriginPractice = Boolean(
    location.psid
      ? location.psid === originSession
      : !originSession && routeMaterial && routeMaterial === originMaterial,
  );
  const explicitOtherPractice = Boolean(
    location.view === "practice" && routeMaterial && !sameOriginPractice,
  );
  const consumeTransfer = Boolean(
    followedLocalId &&
    (explicitOtherPractice ||
      (followedMaterial &&
        followedMaterial === routeMaterial &&
        ["practice", "report"].includes(location.view))),
  );
  const followingTransfer = Boolean(followedLocalId && !consumeTransfer);
  const routeCourse =
    (followingTransfer &&
      (followedTransfer?.courseId ||
        routeQueue?.courseId ||
        choice?.courseId)) ||
    (location.view === "courses" &&
      library?.courses.find((c) => c.courseId === location.course)?.courseId) ||
    (location.view === "processing" &&
      (routeQueue?.courseId || acceptedUpload?.courseId)) ||
    library?.materials.find((m) => m.materialVersionId === routeMaterial)
      ?.courseId;
  // A local transfer is a display reference, not a receipt. It follows the
  // latest explicit upload across browsing without navigating or creating work.
  if (choice) {
    let next: Choice = { ...choice };
    if (newTransfer && transfer) {
      next = {
        status: choice.status,
        courseId: transfer.courseId,
        uploadLocalId: transfer.localId,
        handledUploadLocalId: transfer.localId,
        ...(originMaterial ? { uploadOriginMaterialId: originMaterial } : {}),
        ...(originSession ? { uploadOriginSessionId: originSession } : {}),
      };
    }
    if (
      followingTransfer &&
      followedTransfer?.state === "accepted" &&
      followedTransfer.intakeId
    )
      next.intakeId = followedTransfer.intakeId;
    if (
      followingTransfer &&
      routeQueue?.state === "archived" &&
      routeQueue.materialVersionId
    )
      next.materialId = routeQueue.materialVersionId;
    if (consumeTransfer) {
      delete next.uploadOriginMaterialId;
      delete next.uploadOriginSessionId;
      delete next.uploadLocalId;
      delete next.intakeId;
    }
    if (active && !followingTransfer) {
      if (routeCourse && routeCourse !== next.courseId)
        next = {
          status: "active",
          courseId: routeCourse,
          handledUploadLocalId: next.handledUploadLocalId,
        };
      if (
        location.view === "processing" &&
        location.intake &&
        !isLocalUploadId(location.intake)
      ) {
        next.intakeId = location.intake;
        delete next.sessionId;
        delete next.materialId;
      }
      if (location.view === "practice") {
        if (routeMaterial) {
          next.materialId = routeMaterial;
          delete next.intakeId;
          delete next.uploadLocalId;
        }
        if (location.psid) next.sessionId = location.psid;
        else delete next.sessionId;
      }
      if (location.view === "report" && location.rroute) {
        next.sessionId = location.rroute;
        if (routeReport?.materialId) next.materialId = routeReport.materialId;
      }
    }
    if (JSON.stringify(choice) !== JSON.stringify(next)) setChoice(next);
  }
  const courseId =
    routeCourse || choice?.courseId || library?.courses[0]?.courseId;
  const scopeChanged = Boolean(
    choice?.courseId && courseId !== choice.courseId,
  );
  const queueItem = routeQueue;
  const wantedMaterial = routeMaterial || (!scopeChanged && choice?.materialId);
  const materialId = followingTransfer
    ? followedMaterial || undefined
    : routeMaterial ||
      (queueItem?.state === "archived" && queueItem.materialVersionId) ||
      library?.materials.find(
        (m) =>
          m.materialVersionId === wantedMaterial && m.courseId === courseId,
      )?.materialVersionId ||
      library?.materials.find((m) => m.courseId === courseId)
        ?.materialVersionId;
  const sessionId = followingTransfer
    ? ""
    : location.view === "practice"
      ? location.psid
      : location.view === "report"
        ? location.rroute
        : location.view !== "processing" && !scopeChanged && choice?.sessionId;
  const answer =
    evidence.answer?.sessionId === sessionId &&
    evidence.answer?.materialId === materialId
      ? evidence.answer
      : null;
  const practiceRead =
    evidence.practiceRead?.sessionId === sessionId
      ? evidence.practiceRead
      : null;
  const report = followingTransfer ? null : routeReport;
  const preparation =
    evidence.preparation?.materialId === materialId
      ? evidence.preparation
      : null;
  const generation =
    evidence.generation?.materialId === materialId ? evidence.generation : null;
  const materialRead =
    evidence.materialRead?.materialId === routeMaterial
      ? evidence.materialRead
      : null;
  const selectorId = (value: string | undefined) => CSS.escape(value ?? "");
  let step = 1,
    heading = "建一门课程",
    detail = "打开“新建课程”，填写名称后创建。",
    selector =
      '[data-first-practice="create-course"] input, [data-first-practice="open-course"]',
    destination = () => onCourses();
  let action = "前往课程";
  let waitingForCurrentPage = false;
  if (followingTransfer && isLocalUploadId(uploadReference) && !queueItem) {
    step = 2;
    heading =
      followedTransfer?.state === "uploading"
        ? "正在上传这份资料"
        : "本次上传尚未确认接收";
    detail =
      followedTransfer?.state === "uploading"
        ? "文件正在准备或传送中，服务器尚未确认接收。可继续浏览，进度会保留在本次上传中，请勿重复选择上传。"
        : "本次上传没有确认的服务器回执。请查看这次上传的错误或中断状态，再决定是否重试原操作。";
    selector = `[data-guide-local-upload="${selectorId(followedLocalId)}"]`;
    destination = () => onProcessing(followedLocalId);
    action = "查看本次上传";
  } else if (uploadReference && !queueItem) {
    step = 3;
    heading = evidence.queue?.error ? "处理状态暂未确认" : "正在核对本次上传";
    detail = acceptedUpload
      ? "上传已接收，归档结果仍待确认。请查看本次处理状态，无需重复上传。"
      : "正在核对这次上传的实际状态，尚不能确认已归档。可重新读取或暂停引导。";
    selector = ".processing-queue .processing-help button, .processing-queue";
    destination = () => onProcessing(uploadReference);
    action = "查看本次处理状态";
  } else if ((!library?.ready || library.error) && !queueItem) {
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
      heading = evidence.queue?.error
        ? "处理状态暂未确认"
        : queueItem.state === "needs_review"
          ? "核对这次上传，再确认归档"
          : ["queued", "processing"].includes(queueItem.state)
            ? "等待资料处理与归档"
            : "这份资料还需要处理";
      detail = evidence.queue?.error
        ? "暂时无法更新状态，以下是上次读取的结果。请重新核对，无需再次上传。"
        : queueItem.state === "needs_review"
          ? "资料已接收，还没有归档。打开本次核对，检查课程与资料，再由你确认归档。"
          : ["queued", "processing"].includes(queueItem.state)
            ? "处理中，尚未归档。稍后可恢复引导，无需重复上传。"
            : "尚未归档，请核对本次处理状态。";
      const reviewScope = `dialog[open][data-guide-review-intake="${selectorId(queueItem.intakeId)}"]`;
      selector = `${reviewScope} [data-first-practice="intake-review-action"]:not(:disabled), ${reviewScope} select:enabled, ${reviewScope} .processing-review-body, [data-guide-review-open="${selectorId(queueItem.intakeId)}"], [data-guide-intake="${selectorId(queueItem.intakeId)}"]`;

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
    }
  }
  if (
    location.view === "practice" &&
    routeMaterial &&
    materialId === routeMaterial &&
    !sessionId &&
    !followingTransfer
  ) {
    step = 4;
    const questionsReady = Boolean(
      preparation?.ready && (!generation || generation.state === "ready"),
    );
    const metadataBlocked =
      materialRead?.state === "failed" || materialRead?.state === "unavailable";
    const loading =
      materialRead?.state === "loading" ||
      (!metadataBlocked &&
        ((!preparation && !generation) ||
          preparation?.state === "loading" ||
          generation?.state === "loading"));
    heading = loading
      ? "正在准备这份资料的练习"
      : questionsReady
        ? "开始本轮练习"
        : generation?.state === "empty"
          ? "生成这份资料的练习题"
          : generation?.state === "generating" ||
              generation?.state === "pending"
            ? "核对这次题目生成"
            : "题目状态需要重新核对";
    detail = loading
      ? "正在读取资料与题目。"
      : questionsReady
        ? "题目已确认可用。选好本轮题目，再开始个人练习。"
        : generation?.state === "empty"
          ? "资料已归档，但还没有练习题。由你按“生成练习题”，无需重新上传；也可以暂停，资料仍保留。"
          : generation?.state === "generating" ||
              generation?.state === "pending"
            ? "本次生成还没有确认可用题目。只核对原操作，不会自动重新生成；未完成前不能作答。"
            : "请使用当前页面的重新读取或核对操作。已有资料保留，不需要重复返回本页。";
    selector = loading
      ? ".first-practice-no-target"
      : questionsReady
        ? '[data-first-practice="start-practice"]'
        : `[data-question-preparation="${selectorId(materialId)}"] [data-first-practice="generate-questions"], [data-question-preparation="${selectorId(materialId)}"] button, [data-first-practice="prepare-retry"]`;
    waitingForCurrentPage = loading;
    action = loading ? "正在准备…" : "定位当前操作";
    destination = () => {};
    if (materialRead?.state === "failed") {
      heading = "这份资料读取未完成";
      detail = "暂时没有确认当前资料状态。请用本页重新读取核对，已有内容保留。";
      selector = '[data-first-practice="prepare-retry"]';
    } else if (materialRead?.state === "unavailable") {
      heading = "这份资料当前不可用于练习";
      detail = "资料暂不可用，请从课程资料选择其他课件。";
      selector = ".first-practice-no-target";
      action = "查看课程资料";
      destination = () => onCourses(courseId);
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
        selector = ".grading-report-page .report-header h2";
        heading =
          report.ready && report.phase === "complete" && report.latestGraded
            ? "本轮报告已显示"
            : "本轮报告仍待完成";
        detail =
          report.ready && report.phase === "complete" && report.latestGraded
            ? "本轮已完成，可逐题对照原答与反馈。"
            : "本轮报告尚未完成，请核对状态或重新读取。";
        if (!report.ready && report.phase === "complete") {
          heading = "正在更新本轮报告";
          detail = "已保存的报告可查看，正在读取最新状态。";
        }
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
        if (report.ready && report.hasSubmission === false) {
          heading = report.nonTextOnly ? "本轮选择已记录" : "本轮文字尚未批改";
          detail = report.nonTextOnly
            ? "不会与未作答分别保留，本轮没有发起批改。"
            : "返回本轮，由你决定是否批改已写答案。";
          selector = report.nonTextOnly
            ? ".first-practice-no-target"
            : ".grading-report-page .report-summary-actions .report-action-primary";
          destination = report.nonTextOnly
            ? () => onCourses(courseId)
            : () => onPractice(materialId || undefined, sessionId);
          action = report.nonTextOnly ? "返回课程资料" : "返回本轮作答";
        }
      }
    }
  }
  if (location.view === "practice" && answer?.ended) {
    step = 5;
    heading = "本次作答已结束";
    detail = "保存状态见本轮概览，可继续作答或暂停引导。";
    selector = '[data-first-practice="resume-practice"]';
    destination = () =>
      onPractice(materialId || undefined, sessionId || undefined);
    action = "继续本轮作答";
  }
  if (
    location.view === "practice" &&
    !location.mid &&
    !location.psid &&
    !followingTransfer &&
    library?.ready &&
    !library.error &&
    library.materials.length > 0
  ) {
    step = 4;
    heading = "选择本次练习的资料";
    detail = "选择课件开始；已有作答可从续答入口恢复。";
    selector =
      ".practice-root-entry select:enabled, .practice-root-entry button";
    destination = () => onCourses(courseId);
    action = "选择课程资料";
  }
  if (
    location.view === "practice" &&
    !answer?.ended &&
    answer?.resultsAvailable &&
    answer.saved > 0 &&
    !answer.gradeable &&
    !answer.job &&
    !answer.dirty &&
    !answer.saving &&
    !answer.blocked
  ) {
    step = 6;
    heading = "查看本轮结果";
    detail = "按实际选择显示不会与未作答，不会自动批改。";
    selector = '[data-first-practice="view-results"]';
    destination = () => onReport(answer.sessionId);
    action = "查看本轮结果";
  }
  const waitingForSession = Boolean(
    location.view === "practice" &&
    location.mode !== "drill" &&
    sessionId &&
    (!practiceRead ||
      practiceRead.state !== "ready" ||
      !answer ||
      answer.revision !== practiceRead.revision),
  );
  if (waitingForSession) {
    step = 5;
    const unavailable = practiceRead?.state === "unavailable";
    const failed = practiceRead?.state === "failed";
    heading = unavailable
      ? "这轮练习暂不可用"
      : failed
        ? "本轮练习暂未读到"
        : "正在读取本轮练习";
    detail = unavailable
      ? "请从课程资料选择可用练习，原有记录不会被删除。"
      : failed
        ? "尚未确认本轮状态，请重试读取。不会重新开始或提交批改。"
        : "正在读取已保存的轮次，原有作答保留。";
    selector = failed
      ? '[data-first-practice="session-read-retry"], [data-practice-feedback-trigger]'
      : ".first-practice-no-target";
    waitingForCurrentPage = !failed && !unavailable;
    action = unavailable
      ? "查看课程资料"
      : failed
        ? "重新读取本轮练习"
        : "正在读取…";
    destination = unavailable ? () => onCourses(courseId) : () => {};
  }
  const complete = Boolean(
    report?.ready && report.phase === "complete" && report.latestGraded,
  );
  const finished = choice?.status === "done" || complete;
  useEffect(() => {
    if (!complete || choice?.status === "done") return;
    const next: Choice = { ...choice, status: "done" };
    // Only the confirmed current report completes the guide. Persist before a
    // later route/read can replace that evidence; answer text is never stored.
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
    let current = true;
    queueMicrotask(() => {
      if (current) setChoice(next);
    });
    return () => {
      current = false;
    };
  }, [complete, choice, key]);
  // Keep one presentation scope while prerequisites first become known. A
  // deliberate change of an established source starts a separate journey.
  const attentionMaterial =
    (!followingTransfer && routeMaterial) ||
    (queueItem?.state === "archived"
      ? queueItem.materialVersionId
      : undefined) ||
    (!uploadReference ? choice?.materialId : undefined);
  const attentionIntake = followedLocalId || uploadReference;
  const [attentionScope, setAttentionScope] = useState({
    accountId,
    courseId,
    materialId: attentionMaterial,
    intakeId: attentionIntake,
    sessionId,
    epoch: 0,
  });
  const previousScope = attentionScope;
  const changedScope =
    previousScope.accountId !== accountId ||
    Boolean(
      newTransfer &&
      (previousScope.materialId ||
        previousScope.sessionId ||
        previousScope.intakeId),
    ) ||
    Boolean(
      previousScope.courseId && courseId && previousScope.courseId !== courseId,
    ) ||
    Boolean(
      previousScope.materialId &&
      attentionMaterial &&
      previousScope.materialId !== attentionMaterial,
    ) ||
    Boolean(
      previousScope.intakeId &&
      attentionIntake &&
      previousScope.intakeId !== attentionIntake,
    ) ||
    Boolean(
      previousScope.sessionId &&
      sessionId &&
      previousScope.sessionId !== sessionId,
    ) ||
    Boolean(
      previousScope.sessionId &&
      !sessionId &&
      ["processing", "practice"].includes(location.view),
    );
  const nextAttentionScope = {
    accountId,
    courseId,
    materialId: attentionMaterial,
    intakeId: attentionIntake,
    sessionId,
    epoch: previousScope.epoch + (changedScope ? 1 : 0),
  };
  if (JSON.stringify(previousScope) !== JSON.stringify(nextAttentionScope))
    setAttentionScope(nextAttentionScope);
  const questionReady = Boolean(
    (!materialRead || materialRead.state === "ready") &&
    preparation?.ready &&
    (!generation || generation.state === "ready"),
  );
  const attentionKey = complete
    ? "report-complete"
    : step === 4 && location.view === "practice"
      ? questionReady
        ? "practice-ready"
        : generation?.state === "empty"
          ? "generate-empty"
          : "questions-unconfirmed"
      : step === 3 && queueItem?.state === "needs_review"
        ? "upload-review"
        : `step-${step}`;
  const attentionReady =
    !waitingForSession &&
    (complete ||
      (step === 1 || step === 2
        ? Boolean(library?.ready && !library.error && !followingTransfer)
        : step === 3
          ? Boolean(
              acceptedUpload ||
              (queueItem &&
                !evidence.queue?.error &&
                ["queued", "processing", "needs_review"].includes(
                  queueItem.state,
                )),
            )
          : step === 4
            ? location.view === "practice"
              ? Boolean(
                  (!materialRead || materialRead.state === "ready") &&
                  (questionReady || generation?.state === "empty"),
                )
              : Boolean(
                  (queueItem?.state === "archived" && !evidence.queue?.error) ||
                  (library?.ready &&
                    !library.error &&
                    library.materials.some(
                      (item) => item.materialVersionId === materialId,
                    )),
                )
            : step === 5 || step === 6
              ? Boolean(
                  answer &&
                  !answer.failed &&
                  !answer.blocked &&
                  !answer.dirty &&
                  !answer.saving,
                )
              : Boolean(
                  (report?.ready &&
                    ["queued", "running", "saving"].includes(report.phase)) ||
                  (answer?.job &&
                    ["queued", "running", "validated"].includes(answer.job)),
                )));
  const { regionRef, headingRef, cancelPendingAttention } = useGuideAttention({
    scopeKey: `${accountId}:${attentionScope.epoch}`,
    step: complete ? 8 : step,
    stepKey: attentionKey,
    active: active && !finished,
    ready: attentionReady,
  });
  const inPlace = targetFound;
  // Outline a real control without a modal, overlay, auto-click or focus theft.
  useEffect(() => {
    if (!active || finished) {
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
        selector
          .split(",")
          .flatMap((part) =>
            Array.from(document.querySelectorAll<HTMLElement>(part.trim())),
          )
          .find(visible) ?? null;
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
      const reviewDialog = next?.closest<HTMLDialogElement>(
        "dialog[data-guide-review-intake]",
      );
      const modalText = reviewDialog
        ? "本次上传尚未归档。请核对课程、资料和待办；仅在你确认归档成功后，引导才会进入练习。"
        : uploadFailed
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
  }, [active, finished, selector, hint, locateTick, location.view]);
  const locate = () => {
    if (waitingForCurrentPage) return;
    // An explicit request to reach the control takes priority over a deferred
    // announcement from the step that just completed.
    cancelPendingAttention();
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
  if (finished) return null;
  if (!active)
    return (
      <section
        className="first-use-guide first-practice-guide-idle"
        aria-label="新手练习引导"
      >
        <span>
          {choice?.status === "paused" ? "练习引导已暂停" : "新手练习引导"}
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
        <button
          ref={currentAction}
          className="first-practice-primary"
          type="button"
          disabled={
            waitingForCurrentPage ||
            (location.view === "practice" &&
              !sessionId &&
              !followingTransfer &&
              Boolean(routeMaterial) &&
              materialRead?.state !== "unavailable" &&
              !targetFound)
          }
          onClick={locate}
        >
          {waitingForCurrentPage ? action : inPlace ? "定位当前操作" : action}
        </button>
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
