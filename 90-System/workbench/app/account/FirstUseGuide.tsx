"use client";
import { useEffect, useId, useRef, useState } from "react";

import {
  ArrowRight,
  BookOpen,
  Check,
  Pause,
  RefreshCw,
  RotateCcw,
} from "lucide-react";

import { ControlIcon } from "../../components/control-icon";
import { useBackgroundIntakeUploads } from "../../hooks/use-background-intake-uploads";
import { useGuideAttention } from "../../hooks/use-guide-attention";
import { guideControl, useGuideLocator } from "../../hooks/use-guide-locator";
import "./guide-attention.css";
import type { WorkbenchLocation } from "../../hooks/use-workbench-location";
import { readSharedLearningHistory } from "../../lib/learning/shared-history";
import { uuid, type UploadQueueItem } from "../../lib/stage2-contracts";
import {
  useFirstPracticeState,
  useGuideLibraryControls,
} from "./first-practice-state";
import "./first-use-guide.css";

type Choice = {
  status: "active" | "paused" | "started" | "done";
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
    if (
      !value ||
      !["active", "paused", "started", "done"].includes(value.status)
    )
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
  grantRevision,
  csrfToken,
  location,
  onCourses,
  onProcessing,
  onClearProcessing,
  onPractice,
  onReport,
  onActiveChange,
  onRecognitionSuggestion,
}: {
  accountId: string;
  grantRevision?: string;
  csrfToken: string;
  location: WorkbenchLocation;
  onCourses: (courseId?: string) => void;
  onProcessing: (intakeId?: string) => void;
  onClearProcessing?: () => void;
  onPractice: (materialId?: string, sessionId?: string) => void;
  onReport: (sessionId: string) => void;
  onActiveChange?: (active: boolean) => void;
  onRecognitionSuggestion?: (suggest: boolean) => void;
}) {
  const key = `unnc:first-practice-guide:v2:${accountId}`;
  const [choice, setChoice] = useState<Choice | null>(() => load(key));
  const readChoice = useRef(choice);
  const externalUpdate = useRef(false);
  const [syncState, setSyncState] = useState<"pending" | "retrying" | "failed">(
    "pending",
  );
  const [syncAttempt, setSyncAttempt] = useState(0);
  const [openReportHelp, setOpenReportHelp] = useState("");
  const [slowHistory, setSlowHistory] = useState(false);
  const [historyState, setHistoryState] = useState("loading");
  const [historyComplete, setHistoryComplete] = useState(false);
  const [completionNotice, setCompletionNotice] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [locateTick, setLocateTick] = useState(0);
  const [targetElement, setTargetElement] = useState<HTMLElement | null>(null);
  const targetFound = Boolean(targetElement);
  const target = useRef<HTMLElement | null>(null);
  const resumeButton = useRef<HTMLButtonElement>(null);
  const currentAction = useRef<HTMLButtonElement>(null);
  const beginFocus = useRef(false);
  const restoreFocus = useRef(false);
  const title = useId();
  const hint = useId();
  const evidence = useFirstPracticeState(accountId);
  const library = evidence.library;
  const guideLibrary = useGuideLibraryControls();
  const currentLibrary = () =>
    guideLibrary.current?.accountId === accountId ? guideLibrary.current : null;
  const active = choice?.status === "active";
  const pause = (status: "paused" | "done") => {
    restoreFocus.current = true;
    setChoice((previous) => ({ ...previous, status }));
  };
  useEffect(() => {
    if (active && beginFocus.current) {
      beginFocus.current = false;
      const disclosure =
        currentAction.current?.closest<HTMLDetailsElement>(
          "details.task-guide",
        );
      if (disclosure) disclosure.open = true;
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
    const slow = setTimeout(() => setSlowHistory(true), 1500);
    const timeout = setTimeout(() => {
      controller.abort();
      setHistoryState("failed");
    }, 12000);
    Promise.all([
      readSharedLearningHistory({
        accountId,
        grantRevision,
        csrfToken,
        signal: controller.signal,
      }),
      fetch("/api/local/v2/learning/tutorial-completion", {
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      }).then(async (response) => {
        if (!response.ok) throw new Error("completion unavailable");
        const value = (await response.json()) as {
          contractVersion?: unknown;
          complete?: unknown;
        };
        if (
          value?.contractVersion !== "unnc-stage2-v1" ||
          typeof value.complete !== "boolean"
        )
          throw new Error("invalid completion");
        return value.complete as boolean;
      }),
    ])
      .then(([history, completed]) => {
        if (controller.signal.aborted) return;
        setHistoryComplete(completed);
        setHistoryState(history.length ? "experienced" : "empty");
        if (completed) {
          setChoice((previous) => ({ ...previous, status: "done" }));
          return;
        }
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
      .finally(() => {
        clearTimeout(slow);
        clearTimeout(timeout);
      });
    return () => {
      clearTimeout(slow);
      clearTimeout(timeout);
      controller.abort();
    };
  }, [accountId, grantRevision, csrfToken, retry]);
  useEffect(() => {
    const update = () => {
      const incoming = load(key);
      if (
        !incoming ||
        JSON.stringify(incoming) === JSON.stringify(readChoice.current)
      )
        return;
      const previous = readChoice.current;
      readChoice.current = incoming;
      externalUpdate.current = true;
      setChoice(incoming);
      if (incoming.status === "done") setRetry((value) => value + 1);
      if (
        previous?.courseId !== incoming.courseId ||
        previous?.materialId !== incoming.materialId ||
        previous?.status !== incoming.status
      ) {
        const controls = guideLibrary.current;
        if (controls?.accountId === accountId) controls.refresh();
      }
    };
    const stored = (event: StorageEvent) => {
      if (event.key === key) update();
    };
    const visible = () => {
      if (document.visibilityState === "visible") update();
    };
    window.addEventListener("storage", stored);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("storage", stored);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [key, accountId, guideLibrary]);
  useEffect(() => {
    if (!choice) return;
    // Do not echo this tab's route or local file selection back over another
    // tab's newer preference. Recheck storage even if its event is queued.
    if (externalUpdate.current) {
      externalUpdate.current = false;
      return;
    }
    try {
      const persisted = load(key);
      if (
        persisted &&
        JSON.stringify(persisted) !== JSON.stringify(readChoice.current) &&
        choice.status !== "done"
      ) {
        let current = true;
        queueMicrotask(() => {
          if (!current) return;
          const latest = load(key);
          if (!latest) return;
          readChoice.current = latest;
          externalUpdate.current = true;
          setChoice(latest);
        });
        return () => {
          current = false;
        };
      }
      localStorage.setItem(key, JSON.stringify(choice));
      readChoice.current = load(key);
    } catch {}
  }, [choice, key]);

  useEffect(() => {
    const removed = (event: Event) => {
      const detail = (
        event as CustomEvent<{ accountId?: string; localId?: string }>
      ).detail;
      if (detail?.accountId !== accountId || !isLocalUploadId(detail.localId))
        return;
      if (location.view === "processing" && location.intake === detail.localId)
        onClearProcessing?.();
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
  }, [accountId, location.view, location.intake, onClearProcessing]);
  const transfer = evidence.uploadTransfer;
  const newTransfer = Boolean(
    transfer &&
    choice &&
    choice.status !== "done" &&
    transfer.localId !== choice.handledUploadLocalId,
  );
  const followedLocalId = newTransfer
    ? transfer?.localId
    : choice?.uploadLocalId;
  const followedTransfer =
    transfer?.localId === followedLocalId ? transfer : undefined;
  const background = useBackgroundIntakeUploads();
  const localUpload = followedLocalId
    ? background.get(followedLocalId)
    : undefined;
  const followedReference = followedLocalId
    ? followedTransfer?.intakeId ||
      (choice?.uploadLocalId === followedLocalId
        ? choice.intakeId
        : undefined) ||
      followedLocalId
    : undefined;
  const uploadReference =
    followedReference ||
    (location.view === "processing" && !isLocalUploadId(location.intake)
      ? location.intake
      : choice?.intakeId);
  const acceptedUpload =
    evidence.upload?.intakeId === uploadReference ? evidence.upload : null;
  const listedUpload = evidence.queue?.items.find(
    (item) => item.intakeId === uploadReference,
  );
  // A local id alone is never a receipt. On a cold page, re-establish the
  // previously confirmed intake-to-version link against this account's library.
  const savedInLibrary = Boolean(
    uploadReference &&
    uploadReference === choice?.intakeId &&
    choice.materialId &&
    location.view !== "processing" &&
    library?.confirmed &&
    library.ready &&
    !library.error &&
    library.materials.some(
      (item) =>
        item.courseId === choice.courseId &&
        item.materialVersionId === choice.materialId,
    ),
  );
  const [recovered, setRecovered] = useState<UploadQueueItem | null>(null);
  const lookup =
    active &&
    !listedUpload &&
    !acceptedUpload &&
    !savedInLibrary &&
    location.view !== "processing" &&
    library?.confirmed &&
    uploadReference &&
    !isLocalUploadId(uploadReference) &&
    choice?.intakeId === uploadReference
      ? uploadReference
      : undefined;
  useEffect(() => {
    if (!lookup) return;
    let current = true;
    void import("../../lib/intake/client")
      .then(({ createIntakeClient }) =>
        createIntakeClient({ accountId, csrfToken }).queue(undefined, 50),
      )
      .then((page) => {
        if (!current) return;
        const item = page.items.find((row) => row.intakeId === lookup);
        if (item?.state === "archived" && item.materialVersionId)
          setRecovered(item);
      })
      .catch(() => {
        // The queue remains available for an explicit read. Never resubmit here.
      });
    return () => {
      current = false;
    };
  }, [lookup, accountId, csrfToken]);
  const routeQueue =
    listedUpload ??
    (lookup && recovered?.intakeId === lookup ? recovered : undefined);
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
        if (next.intakeId !== location.intake) delete next.materialId;
        next.intakeId = location.intake;
        delete next.sessionId;
        if (routeQueue?.state === "archived" && routeQueue.materialVersionId)
          next.materialId = routeQueue.materialVersionId;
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
  // An empty catalog is enough to start. Never infer an empty library
  // from a pending read, or bypass recovery of a saved practice.
  const canStartCourse =
    library?.coursesReady &&
    !library.courses.length &&
    !courseId &&
    !materialId &&
    !sessionId &&
    !uploadReference;
  let step = 1,
    heading = "建一门课程",
    detail = "打开“新建课程”，填写名称后创建。",
    selector =
      '[data-first-practice="create-course"] input, [data-first-practice="open-course"]',
    destination = () => onCourses();
  let action = "前往课程";
  let waitingForCurrentPage = false;
  if (followingTransfer && followedTransfer?.state === "rejected") {
    step = 2;
    heading = "换一个支持的文件";
    detail = "这份文件的格式未被接收。请检查文件能否打开，再重新选择。";
    selector = '[data-first-practice="upload"]';
    action = "回课程换个文件";
    destination = () => onCourses(courseId);
  } else if (
    followingTransfer &&
    isLocalUploadId(uploadReference) &&
    !queueItem
  ) {
    step = 2;
    heading =
      followedTransfer?.state === "uploading"
        ? "正在上传这份资料"
        : "本次上传尚未确认接收";
    detail =
      followedTransfer?.state === "uploading"
        ? "文件正在准备或传送中，服务器尚未确认接收。可继续浏览，进度会保留在本次上传中，请勿重复选择上传。"
        : "上传结果尚未确认，请先查看上传进度再决定是否重试。";
    if (
      localUpload?.phase === "failed" &&
      localUpload.outcomeUnconfirmed === false &&
      !localUpload.intakeId
    ) {
      heading = "上传未完成";
      detail = localUpload.message;
    }
    selector = `[data-guide-local-upload="${selectorId(followedLocalId)}"] [data-guide-local-action]`;
    destination = () => onProcessing(followedLocalId);
    action = "查看本次上传";
  } else if (uploadReference && !queueItem && !savedInLibrary) {
    step = 3;
    heading = evidence.queue?.error ? "处理状态暂未确认" : "正在核对本次上传";
    detail = acceptedUpload
      ? "上传已接收，保存结果仍待确认。请查看本次处理状态，无需重复上传。"
      : "正在核对这次上传的实际状态，尚不能确认已保存到课程。可重新读取或暂停引导。";
    selector = `[data-guide-upload-status="${selectorId(uploadReference)}"]`;
    destination = () => onProcessing(uploadReference);
    action = "查看本次处理状态";
  } else if (
    (!library?.ready || library.error) &&
    !queueItem &&
    !canStartCourse
  ) {
    // Some views suspend material reads until the course page opens.
    if (library?.error && !library.busy) {
      heading = "课程资料暂未读到";
      detail = "请重新读取课程资料，已有进度会保留。";
      selector = ".first-practice-no-target";
      action = "重新读取课程资料";
      destination = () => {
        if (location.view !== "courses" && location.view !== "today")
          onCourses();
        currentLibrary()?.refresh();
      };
    } else if (
      library?.coursesReady &&
      courseId &&
      library.courses.some((c) => c.courseId === courseId)
    ) {
      heading = "查看课程资料";
      detail = "可以先打开课程。资料更新后，引导会自动继续。";
      selector =
        location.view === "courses" && location.course === courseId
          ? '[data-first-practice="course-materials"]'
          : ".first-practice-no-target";
      action = "打开这门课程";
      destination = () => onCourses(courseId);
    } else {
      heading = "选择或新建课程";
      detail = "先选一门已有课程。如果还没有课程，点击“新建课程”。";
      if (location.view !== "courses") selector = ".first-practice-no-target";
    }
  } else if (library?.courses.length || queueItem) {
    step = 2;
    heading = "上传一份课程资料";
    detail = "选择资料并核对课程，保存后继续。";
    selector =
      'dialog.practice-upload-card[open] input[type=file], [data-first-practice="upload"]';
    destination = () => onCourses(courseId);
    action = "打开这门课程";
    if (queueItem && queueItem.state !== "archived") {
      step = 3;
      heading = evidence.queue?.error
        ? "处理状态暂未确认"
        : queueItem.state === "needs_review"
          ? "核对这次上传，再保存到课程"
          : ["queued", "processing"].includes(queueItem.state)
            ? "等待资料处理与保存"
            : "这份资料还需要处理";
      detail = evidence.queue?.error
        ? "暂时无法更新状态，以下是上次读取的结果。请重新核对，无需再次上传。"
        : queueItem.state === "needs_review"
          ? "资料已接收，还没有保存。打开本次核对，检查课程与资料，再由你保存到课程。"
          : ["queued", "processing"].includes(queueItem.state)
            ? "处理中，尚未保存。稍后可恢复引导，无需重复上传。"
            : "尚未保存，请核对本次处理状态。";
      const reviewScope = `dialog[open][data-guide-review-intake="${selectorId(queueItem.intakeId)}"]`;
      const processing = ["queued", "processing"].includes(queueItem.state);
      selector = evidence.queue?.error
        ? '[data-first-practice="queue-refresh"]'
        : processing
          ? ".first-practice-no-target"
          : `${reviewScope} [data-first-practice="intake-review-action"]:not(:disabled), ${reviewScope} select:enabled, [data-guide-review-open="${selectorId(queueItem.intakeId)}"]`;

      destination = () => onProcessing(queueItem.intakeId);
      action = "查看这份处理状态";
      if (evidence.queue?.error && location.view === "processing") {
        waitingForCurrentPage = !targetElement?.matches(selector);
        action = waitingForCurrentPage ? "正在读取…" : "重新读取处理状态";
      }
      if (
        processing &&
        location.view === "processing" &&
        !evidence.queue?.error
      ) {
        waitingForCurrentPage = true;
        action = "正在处理…";
      }
      if (
        !evidence.queue?.error &&
        (["cancelled", "deleted"].includes(queueItem.state) ||
          queueItem.errorCode === "RECLAIMED")
      ) {
        heading =
          queueItem.state === "deleted"
            ? "资料已移入回收站"
            : "这份资料已停止处理";
        detail =
          queueItem.state === "deleted"
            ? "回课程资料查看回收站，或选择其他资料。"
            : "回课程资料重新选择文件，或选择其他资料。";
        selector = ".first-practice-no-target";
        waitingForCurrentPage = false;
        action = "返回课程资料";
        destination = () => {
          setChoice((previous) => {
            if (!previous) return previous;
            const next = { ...previous };
            delete next.intakeId;
            delete next.uploadLocalId;
            delete next.uploadOriginMaterialId;
            delete next.uploadOriginSessionId;
            return next;
          });
          onCourses(courseId);
        };
      }
    } else if (materialId) {
      step = 4;
      heading = "从这份资料进入练习";
      detail = "已保存到课程，接着用这份资料练习。";
      selector = `[data-guide-material="${selectorId(materialId)}"]`;
      if (location.view === "processing")
        selector = `[data-guide-intake="${selectorId(queueItem?.intakeId)}"] [data-first-practice="archived-practice"]`;
      destination = () => onCourses(courseId);
      action = "返回这份课程资料";
      const directory = library?.directory;
      const source = library?.materials.find(
        (item) =>
          item.materialVersionId === materialId && item.courseId === courseId,
      );
      if (
        source?.sourceReady &&
        source.sourceReady !== "questions" &&
        location.view !== "processing"
      ) {
        heading = "打开资料，准备练习题";
        detail =
          source.sourceReady === "none"
            ? "资料已保存。打开资料详情，先补识别，再准备练习题。"
            : "资料已保存。打开资料详情，选择“生成练习题”，无需再次上传。";
      }
      if (
        location.view === "courses" &&
        location.ctab === "materials" &&
        directory &&
        courseId &&
        directory.courseId === courseId &&
        source
      ) {
        const filtered = directory.filteredOut.includes(materialId);
        action = filtered ? "清除搜索并定位" : "定位这份资料";
        if (filtered)
          detail = "这份资料被搜索条件隐藏了。定位后可恢复上次搜索。";
        if (directory.locked) {
          waitingForCurrentPage = true;
          action = "请先完成当前操作";
        }
        destination = () => currentLibrary()?.reveal(materialId);
      }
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
          ? "资料已保存到课程，但还没有练习题。由你按“生成练习题”，无需重新上传；也可以暂停，资料仍保留。"
          : generation?.state === "generating" ||
              generation?.state === "pending"
            ? "本次生成还没有确认可用题目。只核对原操作，不会自动重新生成；未完成前不能作答。"
            : "请使用当前页面的重新读取或核对操作。已有资料保留，不需要重复返回本页。";
    selector = loading
      ? ".first-practice-no-target"
      : questionsReady
        ? '[data-first-practice="start-practice"]'
        : `[data-question-preparation="${selectorId(materialId)}"] [data-first-practice="generate-questions"], [data-question-preparation="${selectorId(materialId)}"] [data-first-practice="prepare-retry"]`;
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
    if (
      answer?.failed ||
      answer?.blocked ||
      answer?.pending ||
      answer?.saving ||
      answer?.dirty
    ) {
      detail = answer.failed
        ? "保存未成功，输入仍保留。请重试或核对。"
        : answer.saving || answer.dirty
          ? "作答正在保存，确认后再继续。"
          : answer.pending
            ? "正在确认本次操作，请稍候；如需核对可打开“保存与恢复”。"
            : "当前暂不可写，请打开“保存与恢复”核对原操作。";
      if (
        answer.failed ||
        (answer.blocked && !answer.saving && !answer.pending)
      )
        selector = '[data-first-practice="save-recovery"]';
    } else if (answer && answer.saved === answer.total && answer.gradeable) {
      step = 6;
      heading = "由你开始 AI 批改";
      detail = "本轮已确认保存。核对额度后，由你开始 AI 批改。";
      selector = '[data-first-practice="grade"]';
    }
    if (answer?.gradeRequestPending && !answer.job) {
      step = 6;
      heading = "正在提交批改";
      detail = "正在确认批改请求，请稍候，不需要重复点击。";
      selector = ".first-practice-no-target";
      waitingForCurrentPage = true;
      action = "正在确认…";
    }
    if (
      (answer?.job &&
        (["queued", "running", "validated", "unknown"].includes(answer.job) ||
          (answer.job === "complete" &&
            answer.latestGraded &&
            !answer.dirty &&
            !answer.saving &&
            !answer.blocked &&
            !answer.pending) ||
          (["failed", "cancelled"].includes(answer.job) &&
            !answer.gradeable &&
            !answer.dirty))) ||
      report
    ) {
      step = 7;
      heading = "查看本轮批改报告";
      detail = "批改已提交，请查看本次报告状态。";
      selector = '[data-first-practice="view-results"]';
      destination = () => onReport(sessionId);
      action = "打开本轮报告";
      if (report) {
        selector = ".first-practice-no-target";
        destination = () => onPractice(materialId || undefined, sessionId);
        action = "返回本轮作答";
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
        if (!report.ready) {
          selector = '[data-first-practice="report-read-retry"]';
          waitingForCurrentPage = !targetElement?.matches(selector);
          action = waitingForCurrentPage ? "正在读取…" : "重新读取报告";
        } else if (
          ["checking", "queued", "running", "saving"].includes(report.phase)
        ) {
          waitingForCurrentPage = true;
          action = "等待报告…";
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
          selector = ".first-practice-no-target";
          destination = report.nonTextOnly
            ? () => onCourses(courseId)
            : () => onPractice(materialId || undefined, sessionId);
          action = report.nonTextOnly ? "返回课程资料" : "返回本轮作答";
        }
        if (report.allRecorded) {
          heading = "本轮选择已记录";
          detail =
            "选了「不会」的题已保留。可以在报告中安排复测，也可以回看或修改作答。";
          destination = () => onPractice(materialId || undefined, sessionId);
          action = "回看或修改作答";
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
    detail = "搜索或选择课件；已有作答可从续答入口恢复。";
    selector =
      '[data-first-practice="adjust-material-search"], .practice-root-entry select[aria-label="练习资料"]:enabled:has(option:not(:disabled)), [data-first-practice="choose-course-material"]';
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
    !answer.blocked &&
    !answer.pending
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
    const currentEvidence = evidence.answer;
    const gradePending = Boolean(
      currentEvidence &&
      currentEvidence.sessionId === sessionId &&
      currentEvidence.gradeRequestPending,
    );
    const gradeJob = Boolean(
      currentEvidence &&
      currentEvidence.sessionId === sessionId &&
      currentEvidence.job &&
      ["queued", "running", "validated", "unknown"].includes(
        currentEvidence.job,
      ),
    );
    step = gradeJob ? 7 : gradePending ? 6 : 5;
    const unavailable = practiceRead?.state === "unavailable";
    const failed = practiceRead?.state === "failed";
    heading = unavailable
      ? "这轮练习暂不可用"
      : failed
        ? "本轮练习暂未读到"
        : gradeJob
          ? "正在读取批改状态"
          : gradePending
            ? "正在提交批改"
            : "正在读取本轮练习";
    detail = unavailable
      ? "请从课程资料选择可用练习，原有记录不会被删除。"
      : failed
        ? "尚未确认本轮状态，请重试读取。不会重新开始或提交批改。"
        : gradeJob || gradePending
          ? "正在核对批改状态，请稍候，不需要重复点击。"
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
  // A real, matching answer page ends the local checklist. The server still
  // receives completion only after it can verify a graded session.
  const firstQuestion = Boolean(
    active &&
    sessionId &&
    answer &&
    answer.total > 0 &&
    routeAnswer === answer &&
    !answer.ended,
  );
  if (firstQuestion && sessionId && choice?.status === "active")
    setChoice({ ...choice, sessionId, status: "started" });
  const finished =
    firstQuestion ||
    choice?.status === "started" ||
    choice?.status === "done" ||
    complete ||
    historyComplete;
  const activeChange = useRef(onActiveChange);
  useEffect(() => {
    activeChange.current = onActiveChange;
  }, [onActiveChange]);
  const guideActive =
    active && !finished && ["empty", "experienced"].includes(historyState);
  const suggestRecognition =
    guideActive && step === 2 && !followingTransfer && !materialId;
  useEffect(() => {
    activeChange.current?.(guideActive);
  }, [guideActive, accountId]);
  useEffect(() => {
    onRecognitionSuggestion?.(suggestRecognition);
    return () => onRecognitionSuggestion?.(false);
  }, [onRecognitionSuggestion, suggestRecognition]);
  useEffect(() => () => activeChange.current?.(false), []);
  useEffect(() => {
    if (!complete || !choice || choice.status === "done" || !sessionId) return;
    const next: Choice = { ...choice, sessionId, status: "done" };
    // Only the confirmed current report completes the guide. Persist before a
    // later route/read can replace that evidence; answer text is never stored.
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
    let current = true;
    queueMicrotask(() => {
      if (current) {
        if (choice.status === "active") setCompletionNotice(sessionId);
        setChoice(next);
      }
    });
    return () => {
      current = false;
    };
  }, [complete, choice, key, sessionId]);
  useEffect(() => {
    if (
      historyState === "loading" ||
      historyComplete ||
      choice?.status !== "done" ||
      !choice.sessionId
    )
      return;
    const controller = new AbortController();
    let timer = 0;
    let retries = 0;
    const delays = [2000, 5000, 15000];
    const sync = () =>
      void fetch("/api/local/v2/learning/tutorial-completion", {
        method: "POST",
        credentials: "same-origin",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(15000),
        ]),
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrfToken,
        },
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          sessionId: choice.sessionId,
        }),
      })
        .then(async (response) => {
          if (!response.ok) {
            const body = (await response.json().catch(() => null)) as {
              error?: { retryable?: unknown };
            } | null;
            if (controller.signal.aborted) return;
            if (
              body?.error?.retryable === false ||
              (response.status < 500 && ![408, 429].includes(response.status))
            ) {
              setSyncState("failed");
              return;
            }
            throw new Error("completion sync failed");
          }
          const value = (await response.json()) as {
            contractVersion?: unknown;
            complete?: unknown;
          };
          if (
            !controller.signal.aborted &&
            value?.contractVersion === "unnc-stage2-v1" &&
            value.complete === true
          )
            setHistoryComplete(true);
          else if (!controller.signal.aborted)
            throw new Error("invalid completion response");
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          if (retries >= delays.length) {
            setSyncState("failed");
            return;
          }
          setSyncState("retrying");
          timer = window.setTimeout(sync, delays[retries++]);
        });
    sync();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    accountId,
    csrfToken,
    choice?.status,
    choice?.sessionId,
    historyState,
    historyComplete,
    syncAttempt,
  ]);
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
                  !answer.pending &&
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
    // Evidence can arrive while the learner is working elsewhere. Keep the
    // live status update, but leave scrolling and focus to explicit actions.
    deferred: true,
  });
  const { locate: locateControl, cancel: cancelLocate } = useGuideLocator(
    `${accountId}:${guideActive}:${attentionKey}:${selector}:${location.view}:${location.course}:${location.mid}:${location.psid}`,
  );
  // On the catalog itself, reveal the loading/recovery controls instead of
  // replaying a navigation to the same URL before the target is mounted.
  if (
    step === 1 &&
    location.view === "courses" &&
    !location.course &&
    !targetFound &&
    action === "前往课程"
  ) {
    action = "查看课程目录";
    destination = () =>
      document
        .getElementById("course-library")
        ?.scrollIntoView({ block: "nearest" });
  }
  const inPlace = targetFound;
  // Resolve a real control; passive discovery never scrolls, focuses or adds layout.
  useEffect(() => {
    if (!guideActive) {
      target.current = null;
      return;
    }
    let marked: HTMLElement | null = null;
    let oldDescription: string | null = null;
    const clear = () => {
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
          .map(guideControl)
          .find((candidate): candidate is HTMLElement =>
            Boolean(candidate && visible(candidate)),
          ) ?? null;
      const uploadDialog = selector.includes('first-practice="upload"')
        ? document.querySelector<HTMLDialogElement>(
            "dialog.practice-upload-card[open]",
          )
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
      next = guideControl(next);
      target.current = next;
      setTargetElement(next);
      if (next === marked) return;
      cancelLocate();
      clear();
      marked = next;
      if (next) {
        oldDescription = next.getAttribute("aria-describedby");
        next.setAttribute("data-first-practice-target", "true");
        next.setAttribute(
          "aria-describedby",
          [oldDescription, hint].filter(Boolean).join(" "),
        );
      }
    };
    locate();
    let locateFrame = 0;
    const observer = new MutationObserver(() => {
      if (locateFrame) return;
      locateFrame = requestAnimationFrame(() => {
        locateFrame = 0;
        locate();
      });
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "open",
        "disabled",
        "hidden",
        "inert",
        "aria-hidden",
        "data-state",
        "class",
        "style",
      ],
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(locateFrame);
      cancelLocate();
      clear();
      target.current = null;
    };
  }, [guideActive, selector, hint, locateTick, location.view, cancelLocate]);
  useEffect(() => {
    if (!guideActive) return;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        !(event.target instanceof Node) ||
        !regionRef.current?.contains(event.target)
      )
        return;
      // A modal owns Escape, including its native cancel event. The guide is
      // not a global keyboard shortcut for closing the user's current work.
      if (
        Array.from(
          document.querySelectorAll<HTMLElement>(
            'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
          ),
        ).some(
          (element) =>
            element.getClientRects().length > 0 &&
            !element.closest('[hidden], [inert], [aria-hidden="true"]'),
        )
      )
        return;
      event.preventDefault();
      pause("paused");
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [guideActive, regionRef]);
  if (
    completionNotice &&
    (location.view !== "report" || location.rroute !== completionNotice)
  )
    setCompletionNotice(null);
  const pendingLocate = useRef(false);
  useEffect(() => {
    if (
      !pendingLocate.current ||
      !guideActive ||
      !targetElement ||
      target.current !== targetElement ||
      waitingForCurrentPage
    )
      return;
    pendingLocate.current = false;
    locateControl(targetElement);
  }, [guideActive, targetElement, waitingForCurrentPage, locateControl]);
  useEffect(() => {
    if (!pendingLocate.current) return;
    const cancel = () => {
      pendingLocate.current = false;
    };
    for (const event of ["pointerdown", "keydown", "wheel", "touchstart"])
      document.addEventListener(event, cancel, true);
    const timer = window.setTimeout(cancel, 10000);
    return () => {
      clearTimeout(timer);
      for (const event of ["pointerdown", "keydown", "wheel", "touchstart"])
        document.removeEventListener(event, cancel, true);
    };
  }, [locateTick]);
  const locate = () => {
    if (waitingForCurrentPage) return;
    // An explicit request to reach the control takes priority over a deferred
    // announcement from the step that just completed.
    cancelPendingAttention();
    const element = target.current;
    if (!element || !visible(element)) {
      pendingLocate.current = true;
      destination();
      setLocateTick((value) => value + 1);
      return;
    }
    const details = element.closest("details");
    if (details) details.open = true;
    locateControl(element);
  };
  if (
    completionNotice &&
    syncState !== "failed" &&
    location.view === "report" &&
    location.rroute === completionNotice &&
    complete
  )
    return (
      <section
        className="first-use-guide first-practice-guide first-practice-complete"
        role="status"
      >
        <div>
          <strong>新手引导已完成</strong>
          <p>
            本轮练习和批改已完成。你可以在下方查看报告，之后随时从练习记录回顾。
          </p>
        </div>
        <button type="button" onClick={() => setCompletionNotice(null)}>
          <ControlIcon icon={Check} />
          知道了
        </button>
      </section>
    );
  if (historyComplete) return null;
  if (
    historyState === "loading" &&
    slowHistory &&
    !finished &&
    (!choice || active) &&
    location.view === "today"
  )
    return (
      <div className="guide-space" data-intro data-slow>
        <section className="first-use-guide first-practice-guide-idle">
          <span role="status">正在核对练习进度，可以先去选课。</span>
          <button type="button" onClick={() => onCourses()}>
            <ControlIcon icon={ArrowRight} />
            前往课程
          </button>
        </section>
      </div>
    );
  if (historyState === "loading")
    return finished ? null : (
      <div
        className="guide-space"
        data-task-guide={location.view === "tasks" || undefined}
        data-intro={
          (location.view !== "tasks" &&
            (active ||
              (!choice && ["today", "courses"].includes(location.view)))) ||
          undefined
        }
        aria-hidden="true"
      />
    );
  if (choice?.status === "done" && !historyComplete && choice.sessionId)
    return (
      <section
        className="first-use-guide first-practice-guide-idle"
        role="status"
      >
        <span>
          {syncState === "failed"
            ? "本机已完成引导，账号同步未成功。"
            : syncState === "retrying"
              ? "本机已完成引导，稍后将重试同步。"
              : "引导已完成，正在同步账号状态。"}
        </span>
        {syncState === "failed" && (
          <button
            type="button"
            onClick={() => {
              setSyncState("pending");
              setSyncAttempt((value) => value + 1);
            }}
          >
            <ControlIcon icon={RefreshCw} />
            重新同步
          </button>
        )}
      </section>
    );
  if (finished) return null;
  if (historyState === "failed")
    return (
      <section
        className="first-use-guide first-practice-guide-idle"
        aria-label="新手练习引导"
      >
        <span>暂时无法核对引导状态</span>
        <button
          type="button"
          onClick={() => {
            setSlowHistory(false);
            setHistoryState("loading");
            setRetry((value) => value + 1);
          }}
        >
          <ControlIcon icon={RefreshCw} />
          重新核对引导状态
        </button>
      </section>
    );
  if (!active)
    return (
      <section
        className="first-use-guide first-practice-guide-idle"
        aria-label="新手练习引导"
        data-paused={choice?.status === "paused" || undefined}
      >
        <span className="idle-guide-title">
          {choice?.status === "paused" ? (
            <>
              <span className="guide-resume-detail">练习</span>引导已暂停
            </>
          ) : (
            "新手练习引导"
          )}
        </span>
        <button
          ref={resumeButton}
          aria-label={choice?.status === "paused" ? "恢复本轮引导" : undefined}
          type="button"
          onClick={() => {
            beginFocus.current = true;
            setChoice((previous) => ({ ...previous, status: "active" }));
          }}
        >
          <ControlIcon
            icon={choice?.status === "paused" ? RotateCcw : BookOpen}
          />
          {choice?.status === "paused" ? (
            <>
              恢复<span className="guide-resume-detail">本轮引导</span>
            </>
          ) : (
            "带我开始第一题"
          )}
        </button>
        {historyState === "failed" && (
          <button
            type="button"
            onClick={() => {
              setSlowHistory(false);
              setHistoryState("loading");
              setRetry((value) => value + 1);
            }}
          >
            <ControlIcon icon={RefreshCw} />
            重新核对引导状态
          </button>
        )}
      </section>
    );
  const stage = step === 1 ? 1 : step <= 3 ? 2 : 3;
  const compactReport =
    location.view === "report" &&
    report?.allRecorded &&
    openReportHelp !== report.sessionId;
  if (compactReport)
    return (
      <section
        className="first-use-guide first-practice-guide-idle guide-recorded"
        ref={regionRef}
        data-guide-step={stage}
        aria-label="新手引导"
      >
        <button
          type="button"
          aria-expanded="false"
          onClick={() => setOpenReportHelp(report.sessionId)}
        >
          本轮已记录 · 展开引导
        </button>
        <button type="button" onClick={() => pause("paused")}>
          暂停引导
        </button>
      </section>
    );
  return (
    <section
      ref={regionRef}
      className="first-use-guide first-practice-guide"
      aria-labelledby={title}
      data-guide-step={stage}
    >
      <div className="first-practice-heading">
        <span>新手引导 · 第 {stage}/3 步</span>
        {report?.allRecorded && (
          <button
            type="button"
            aria-expanded="true"
            onClick={() => setOpenReportHelp("")}
          >
            收起引导
          </button>
        )}
        <button
          type="button"
          onClick={() => pause("paused")}
          aria-label="暂停引导"
        >
          <ControlIcon icon={Pause} />
          暂停引导
        </button>
      </div>
      <ol className="first-practice-stages" aria-label="新手引导步骤">
        {["选课或建课", "上传资料", "开始第一题"].map((label, index) => (
          <li
            key={label}
            aria-current={index + 1 === stage ? "step" : undefined}
          >
            {index + 1 < stage ? (
              <Check aria-label="已完成" size={15} />
            ) : (
              index + 1
            )}{" "}
            {label}
          </li>
        ))}
      </ol>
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
            (step !== 1 &&
              location.view === "practice" &&
              !sessionId &&
              !followingTransfer &&
              Boolean(routeMaterial) &&
              materialRead?.state !== "unavailable" &&
              !targetFound)
          }
          onClick={locate}
        >
          <ControlIcon icon={ArrowRight} />
          {waitingForCurrentPage ? action : inPlace ? "定位当前操作" : action}
        </button>
      </div>
    </section>
  );
}
