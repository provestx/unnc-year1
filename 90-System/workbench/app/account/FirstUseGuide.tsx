"use client";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  BookOpen,
  Check,
  Pause,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { ControlIcon } from "../../components/control-icon";
import { useGuideAttention } from "../../hooks/use-guide-attention";
import { guideControl, useGuideLocator } from "../../hooks/use-guide-locator";
import "./guide-attention.css";
import type { WorkbenchLocation } from "../../hooks/use-workbench-location";
import { readSharedLearningHistory } from "../../lib/learning/shared-history";
import {
  subscribeForegroundPause,
  subscribeForegroundResume,
} from "../../lib/foreground-resume";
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
type ScreenRect = { left: number; top: number; width: number; height: number };
function compactMetrics(element: HTMLElement | null) {
  if (!element) return { rect: undefined, scale: 1 };
  let rect = element.getBoundingClientRect();
  const width = parseFloat(getComputedStyle(element).width);
  const scale = width > 0 && rect.width > 0 ? rect.width / width : 1;
  const desired = `min(300px, ${Math.max(0, (innerWidth - 24) / scale)}px)`;
  if (element.style.width !== desired) {
    element.style.width = desired;
    rect = element.getBoundingClientRect();
  }
  return { rect, scale };
}
type Placement = {
  key: string;
  target?: HTMLElement;
  width: number;
  height: number;
  rect: ScreenRect;
  pending?: { signature: string; since: number };
};
// Do not chase moving content: hide until the replacement position settles.
function placementDelay(
  position: ScreenRect | undefined,
  pin: Placement | null,
) {
  if (!pin) return 0;
  const signature = position
    ? [position.left, position.top, position.width, position.height]
        .map(Math.round)
        .join(":")
    : "";
  const current = [pin.rect.left, pin.rect.top, pin.rect.width, pin.rect.height]
    .map(Math.round)
    .join(":");
  if (!pin.pending && signature === current) return 0;
  if (!pin.pending || pin.pending.signature !== signature)
    pin.pending = { signature, since: performance.now() };
  return Math.max(0, 250 - (performance.now() - pin.pending.since));
}
function restoreCompactFocus(candidates: Array<HTMLElement | null>) {
  const previous = candidates.find((element) => {
    const bounds = element?.getBoundingClientRect();
    return Boolean(
      element?.isConnected &&
      bounds &&
      bounds.top >= 0 &&
      bounds.bottom <= innerHeight &&
      bounds.left >= 0 &&
      bounds.right <= innerWidth &&
      visible(element) &&
      !element.matches(':disabled, [aria-disabled="true"]') &&
      !element.matches(
        'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]',
      ),
    );
  });
  previous?.focus({ preventScroll: true });
}
function CompactGuide({
  cardRef,
  beforeRef,
  target,
  rect,
  scale,
  step,
  heading,
  instruction,
  onPause,
}: {
  cardRef: RefObject<HTMLElement | null>;
  beforeRef: RefObject<HTMLElement | null>;
  target: RefObject<HTMLElement | null>;
  rect: ScreenRect;
  scale: number;
  step: number;
  heading: string;
  instruction: string;
  onPause: (keyboard: boolean) => void;
}) {
  const node = useRef<HTMLElement | null>(null);
  useLayoutEffect(
    () => () => {
      if (node.current?.contains(document.activeElement))
        restoreCompactFocus([beforeRef.current, target.current]);
    },
    [beforeRef, target],
  );
  return (
    <div className="paper-workbench first-practice-context-host">
      <aside
        ref={(element) => {
          node.current = element;
          cardRef.current = element;
        }}
        onFocus={(event) => {
          if (
            event.relatedTarget instanceof HTMLElement &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            beforeRef.current = event.relatedTarget;
        }}
        className="first-practice-context"
        aria-label={`新手引导，第 ${step} 步`}
        style={{
          top: rect.top / scale,
          left: rect.left / scale,
          width: rect.width / scale,
          height: rect.height / scale,
        }}
      >
        <div className="first-practice-context-heading">
          <span>一轮练习 · {step}/7</span>
          <button
            type="button"
            onClick={(event) => onPause(event.detail === 0)}
            aria-label="暂停引导"
          >
            <ControlIcon icon={Pause} />
            暂停
          </button>
        </div>
        <div className="first-practice-context-message">
          <strong>{heading}</strong>
          <span>{instruction}</span>
        </div>
      </aside>
    </div>
  );
}
const apart = (a: ScreenRect, b: ScreenRect) =>
  a.left + a.width <= b.left ||
  a.left >= b.left + b.width ||
  a.top + a.height <= b.top ||
  a.top >= b.top + b.height;
const guideOnlyMutation = (record: MutationRecord) => {
  const owned = (node: Node) =>
    node instanceof Element &&
    Boolean(
      node.closest(
        ".first-use-guide, .first-practice-context-host, .first-practice-context, .first-practice-overlay",
      ),
    );
  if (owned(record.target)) return true;
  const changed = [...record.addedNodes, ...record.removedNodes];
  return changed.length > 0 && changed.every(owned);
};
const movesGeometry = (name: string) =>
  /^(transform|translate|rotate|scale|top|left|right|bottom|inset|width|height|blocksize|inlinesize|minwidth|maxwidth|minheight|maxheight|minblocksize|maxblocksize|mininlinesize|maxinlinesize|margin|padding|gap|rowgap|columngap|flexbasis|gridtemplate)/i.test(
    name.replaceAll("-", ""),
  );
const protectedContent =
  'button, a[href], input:not([type="hidden"]), textarea, select, summary, [contenteditable="true"], [role="button"], [role="combobox"], [role="alert"], [role="status"], [aria-live], header, nav, h1, h2, h3, [role="heading"], .processing-item-heading, .processing-course, .processing-item-note';
const movementTarget = (element: EventTarget | null): element is HTMLElement =>
  element instanceof HTMLElement &&
  !element.closest(".first-use-guide, .first-practice-context") &&
  Boolean(
    element.matches(protectedContent) ||
    element.querySelector(protectedContent),
  );
const geometryAnimation = (animation: Animation) => {
  const effect = animation.effect;
  return (
    animation.playState === "running" &&
    effect instanceof KeyframeEffect &&
    movementTarget(effect.target) &&
    effect
      .getKeyframes()
      .some((frame) => Object.keys(frame).some(movesGeometry))
  );
};
function compactPosition(
  r: DOMRect,
  element: HTMLElement,
  measured: DOMRect | undefined,
  pinned?: ScreenRect,
  allowContentOverlap = false,
) {
  if (document.getAnimations().some(geometryAnimation)) return undefined;
  if (!measured || !measured.width || !measured.height) return undefined;
  const width = measured.width,
    height = measured.height,
    gap = 16;
  // Keep contextual hints in the content pane, away from persistent navigation.
  const pane = document
    .querySelector<HTMLElement>('[data-slot="sidebar-inset"]')
    ?.getBoundingClientRect();
  const leftEdge = Math.max(12, pane?.left ?? 12);
  const rightEdge = Math.min(innerWidth - 12, pane?.right ?? innerWidth - 12);
  const bounds = Array.from(
    document.querySelectorAll<HTMLElement>(protectedContent),
  )
    .filter(
      (control) =>
        control !== element &&
        !control.closest(".first-use-guide, .first-practice-context") &&
        visible(control),
    )
    .map((control) => control.getBoundingClientRect());
  const guide = document
    .querySelector<HTMLElement>(".first-practice-guide")
    ?.getBoundingClientRect();
  if (guide) bounds.push(guide);
  const centered = Math.max(leftEdge, Math.min(r.left, rightEdge - width));
  const scan = Array.from(
    { length: Math.max(0, Math.floor((innerHeight - height - 64) / 8) + 1) },
    (_, i) => ({ left: leftEdge, top: 16 + i * 8 }),
  ).sort(
    (a, b) =>
      Math.abs(a.top + height / 2 - (r.top + r.height / 2)) -
      Math.abs(b.top + height / 2 - (r.top + r.height / 2)),
  );
  const candidates =
    innerWidth <= 600
      ? [
          { left: leftEdge, top: innerHeight - height - 48 },
          { left: leftEdge, top: 16 },
          { left: centered, top: r.bottom + gap },
          { left: centered, top: r.top - gap - height },
          ...scan,
        ]
      : [
          {
            left: r.right + gap,
            top: Math.max(12, Math.min(r.top, innerHeight - height - 12)),
          },
          {
            left: r.left - gap - width,
            top: Math.max(12, Math.min(r.top, innerHeight - height - 12)),
          },
          { left: centered, top: r.bottom + gap },
          { left: centered, top: r.top - gap - height },
          { left: leftEdge, top: innerHeight - height - 16 },
          ...scan,
        ];
  const usable = [...(pinned ? [pinned] : []), ...candidates]
    .map((item) => ({ ...item, width, height }))
    .filter(
      (item) =>
        item.left >= leftEdge &&
        item.top >= 8 &&
        item.left + width <= rightEdge &&
        item.top + height <= innerHeight - 8 &&
        apart(item, r),
    );
  const clear = usable.find((item) =>
    bounds.every((bound) => apart(item, bound)),
  );
  if (clear || !allowContentOverlap) return clear;
  // Dense lists may have no empty area. Keep the instruction visible without
  // covering its target; prefer the placement obscuring the least content.
  const overlap = (item: ScreenRect, bound: DOMRect) =>
    Math.max(
      0,
      Math.min(item.left + item.width, bound.right) -
        Math.max(item.left, bound.left),
    ) *
    Math.max(
      0,
      Math.min(item.top + item.height, bound.bottom) -
        Math.max(item.top, bound.top),
    );
  return usable.sort(
    (a, b) =>
      bounds.reduce((sum, bound) => sum + overlap(a, bound), 0) -
      bounds.reduce((sum, bound) => sum + overlap(b, bound), 0),
  )[0];
}
export function FirstUseGuide({
  accountId,
  grantRevision,
  csrfToken,
  location,
  onCourses,
  onProcessing,
  onPractice,
  onReport,
  onActiveChange,
}: {
  accountId: string;
  grantRevision?: string;
  csrfToken: string;
  location: WorkbenchLocation;
  onCourses: (courseId?: string) => void;
  onProcessing: (intakeId?: string) => void;
  onPractice: (materialId?: string, sessionId?: string) => void;
  onReport: (sessionId: string) => void;
  onActiveChange?: (active: boolean) => void;
}) {
  const key = `unnc:first-practice-guide:v2:${accountId}`;
  const [choice, setChoice] = useState<Choice | null>(() => load(key));
  const [historyState, setHistoryState] = useState("loading");
  const [historyComplete, setHistoryComplete] = useState(false);
  const [completionNotice, setCompletionNotice] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [locateTick, setLocateTick] = useState(0);
  const [targetElement, setTargetElement] = useState<HTMLElement | null>(null);
  const targetFound = Boolean(targetElement);
  const [spotlight, setSpotlight] = useState<{
    target: HTMLElement;
    key: string;
    rect: { top: number; left: number; width: number; height: number };
    card: { top: number; left: number; width: number; height: number };
    viewport: { width: number; height: number };
    compact: boolean;
    scale: number;
  } | null>(null);
  const [waitingCard, setWaitingCard] = useState<{
    key: string;
    rect: ScreenRect;
    scale: number;
  } | null>(null);
  const [movingControls, setMovingControls] = useState(false);
  const floatingCard = useRef<HTMLElement>(null);
  const compactCard = useRef<HTMLElement>(null);
  const compactMeasure = useRef<HTMLElement>(null);
  const pinnedSpot = useRef<Placement | null>(null);
  const pinnedWait = useRef<Placement | null>(null);
  const beforeCompact = useRef<HTMLElement | null>(null);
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
  const pause = (
    status: "paused" | "done",
    fromCompact = false,
    keyboard = false,
  ) => {
    restoreFocus.current = !fromCompact;
    if (fromCompact && keyboard)
      restoreCompactFocus([target.current, beforeCompact.current]);
    // Re-measure on resume instead of showing an old position for a frame.
    setSpotlight(null);
    setWaitingCard(null);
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
      .finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [accountId, grantRevision, csrfToken, retry]);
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
    selector = `[data-guide-local-upload="${selectorId(followedLocalId)}"] [data-guide-local-action]`;
    destination = () => onProcessing(followedLocalId);
    action = "查看本次上传";
  } else if (uploadReference && !queueItem) {
    step = 3;
    heading = evidence.queue?.error ? "处理状态暂未确认" : "正在核对本次上传";
    detail = acceptedUpload
      ? "上传已接收，归档结果仍待确认。请查看本次处理状态，无需重复上传。"
      : "正在核对这次上传的实际状态，尚不能确认已归档。可重新读取或暂停引导。";
    selector = `[data-guide-upload-status="${selectorId(uploadReference)}"]`;
    destination = () => onProcessing(uploadReference);
    action = "查看本次处理状态";
  } else if ((!library?.ready || library.error) && !queueItem) {
    heading = library?.error ? "课程资料暂未读到" : "正在核对课程与资料";
    detail = library?.error
      ? "尚未确认进度，请重新读取课程资料。"
      : "正在读取账号数据，稍后可暂停或重试。";
    selector = ".first-practice-no-target";
    waitingForCurrentPage = !library?.error;
  } else if (library?.courses.length || queueItem) {
    step = 2;
    heading = "上传一份课程资料";
    detail = "选择资料并核对课程，归档确认后继续。";
    selector =
      'dialog.practice-upload-card[open] input[type=file], [data-first-practice="upload"]';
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
      detail = "已归档，接着用这份资料练习。";
      selector = `[data-guide-material="${selectorId(materialId)}"]`;
      if (location.view === "processing")
        selector = `[data-guide-intake="${selectorId(queueItem?.intakeId)}"] [data-first-practice="archived-practice"]`;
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
      selector = '.recall-answer-next a[href*="/practice/reports/"]';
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
      '[data-first-practice="adjust-material-search"], .practice-root-entry select[aria-label="练习课件"]:enabled:has(option:not(:disabled)), [data-first-practice="choose-course-material"]';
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
  const finished = choice?.status === "done" || complete || historyComplete;
  const activeChange = useRef(onActiveChange);
  useEffect(() => {
    activeChange.current = onActiveChange;
  }, [onActiveChange]);
  const guideActive =
    active && !finished && ["empty", "experienced"].includes(historyState);
  useEffect(() => {
    activeChange.current?.(guideActive);
  }, [guideActive, accountId]);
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
    const sync = () =>
      void fetch("/api/local/v2/learning/tutorial-completion", {
        method: "POST",
        credentials: "same-origin",
        signal: controller.signal,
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
          if (!response.ok) throw new Error("completion sync failed");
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
          if (!controller.signal.aborted)
            timer = window.setTimeout(sync, 10000);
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
        (!regionRef.current?.contains(event.target) &&
          !compactCard.current?.contains(event.target))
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
      pause(
        "paused",
        Boolean(compactCard.current?.contains(event.target)),
        true,
      );
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [guideActive, regionRef]);
  const spotlightKey = `${selector}:${heading}:${detail}`;
  // An animated control can move underneath a previously safe compact card.
  // Hide that card during relevant motion and choose a new position once it
  // ends, without polling every control on every animation frame.
  useEffect(() => {
    if (!guideActive) return;
    const motions = new Map<HTMLElement, Set<string>>();
    const key = (event: Event) =>
      event instanceof TransitionEvent
        ? `t:${event.propertyName}`
        : `a:${(event as AnimationEvent).animationName}`;
    const start = (event: Event) => {
      if (!movementTarget(event.target)) return;
      if (
        event instanceof TransitionEvent
          ? !movesGeometry(event.propertyName)
          : !event.target.getAnimations().some(geometryAnimation)
      )
        return;
      const entries = motions.get(event.target) ?? new Set<string>();
      entries.add(key(event));
      motions.set(event.target, entries);
      setMovingControls(true);
    };
    const end = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return;
      const entries = motions.get(event.target);
      entries?.delete(key(event));
      if (!entries?.size) motions.delete(event.target);
      setMovingControls(motions.size > 0);
    };
    const sweep = new MutationObserver(() => {
      for (const element of motions.keys())
        if (
          !element.isConnected ||
          getComputedStyle(element).display === "none" ||
          getComputedStyle(element).visibility === "hidden"
        )
          motions.delete(element);
      setMovingControls(motions.size > 0);
    });
    sweep.observe(document.body, { childList: true, subtree: true });
    for (const name of ["transitionrun", "animationstart"])
      document.addEventListener(name, start, true);
    for (const name of [
      "transitionend",
      "transitioncancel",
      "animationend",
      "animationcancel",
    ])
      document.addEventListener(name, end, true);
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setMovingControls(motions.size > 0);
    });
    return () => {
      cancelled = true;
      sweep.disconnect();
      for (const name of ["transitionrun", "animationstart"])
        document.removeEventListener(name, start, true);
      for (const name of [
        "transitionend",
        "transitioncancel",
        "animationend",
        "animationcancel",
      ])
        document.removeEventListener(name, end, true);
    };
  }, [guideActive]);
  // Attention announcements wait for confirmed progress. A retry or recovery
  // control is nevertheless a real next action; allow those explicit markers
  // to be highlighted without treating the failed operation as complete.
  const spotlightReady =
    attentionReady ||
    Boolean(
      targetElement?.matches(
        '[data-guide-local-action], [data-guide-review-open], [data-first-practice="queue-refresh"], [data-first-practice="save-recovery"], [data-first-practice="session-read-retry"], [data-first-practice="report-read-retry"], [data-first-practice="adjust-material-search"], [data-first-practice="choose-course-material"], .practice-root-entry select[aria-label="练习课件"]',
      ),
    );
  const shownSpotlight =
    guideActive &&
    targetFound &&
    spotlightReady &&
    !waitingForCurrentPage &&
    (!spotlight?.compact || !movingControls) &&
    spotlight?.key === spotlightKey &&
    spotlight.target === targetElement
      ? spotlight
      : null;
  const trackingSpotlight = Boolean(shownSpotlight);
  useEffect(() => {
    if (
      !guideActive ||
      !targetFound ||
      !spotlightReady ||
      waitingForCurrentPage
    )
      return;
    let frame = 0;
    let trackingFrame = 0;
    let stableTimer = 0;
    const measure = () => {
      const element = target.current;
      if (!element || !visible(element)) {
        setSpotlight(null);
        return;
      }
      // Dialogs already provide their own focus and interaction context. A
      // floating card there can cover another field or the submit button.
      if (element.closest('dialog[open], [role="dialog"]')) {
        setSpotlight(null);
        return;
      }
      const r = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        r.left + r.width / 2,
        r.top + r.height / 2,
      );
      if (!hit || !element.contains(hit)) {
        setSpotlight(null);
        return;
      }
      const focused = document.activeElement;
      const viewport = window.visualViewport;
      if (
        (focused instanceof HTMLElement &&
          (focused.isContentEditable ||
            focused.matches(
              'input:not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, select, [role="textbox"], [role="combobox"]',
            ))) ||
        (viewport &&
          (viewport.height < innerHeight - 80 ||
            viewport.width < innerWidth - 80))
      ) {
        setSpotlight(null);
        return;
      }
      // A bounding rectangle can be inside the window yet clipped by a
      // scrolling or overflow-hidden ancestor. Never advertise an unclickable
      // portion as a lit target.
      for (
        let parent = element.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent);
        const bounds = parent.getBoundingClientRect();
        if (
          (/auto|scroll|hidden|clip/.test(style.overflowX) &&
            (r.left < bounds.left + parent.clientLeft ||
              r.right >
                bounds.left + parent.clientLeft + parent.clientWidth)) ||
          (/auto|scroll|hidden|clip/.test(style.overflowY) &&
            (r.top < bounds.top + parent.clientTop ||
              r.bottom > bounds.top + parent.clientTop + parent.clientHeight))
        ) {
          setSpotlight(null);
          return;
        }
      }
      // Keep the original card in flow. When it is offscreen, a compact
      // contextual card can occupy an unused part of the viewport instead.
      const cardElement = floatingCard.current;
      const card = cardElement?.getBoundingClientRect();
      const margin = 8;
      if (
        !card ||
        r.top < margin ||
        r.bottom > innerHeight - margin ||
        r.left < margin ||
        r.right > innerWidth - margin
      ) {
        setSpotlight(null);
        return;
      }
      const inline =
        card.top >= margin &&
        card.bottom <= innerHeight - margin &&
        card.left >= margin &&
        card.right <= innerWidth - margin &&
        apart(card, r);
      const metrics = compactMetrics(compactMeasure.current);
      let shownCard = {
        top: card.top,
        left: card.left,
        width: card.width,
        height: card.height,
      };
      if (!inline) {
        if (movingControls) {
          setSpotlight(null);
          return;
        }
        const previous = pinnedSpot.current;
        const pinKey = `${step}:${location.view}`;
        const pin =
          previous?.key === pinKey &&
          previous.target === element &&
          Math.abs(previous.width - innerWidth) < 40 &&
          Math.abs(previous.height - innerHeight) < 80
            ? previous
            : null;
        const position = compactPosition(
          r,
          element,
          metrics.rect,
          pin?.rect,
          true,
        );
        const delay = placementDelay(position, pin);
        if (delay > 0) {
          clearTimeout(stableTimer);
          stableTimer = window.setTimeout(schedule, delay + 1);
          setSpotlight(null);
          return;
        }
        if (!position) {
          setSpotlight(null);
          return;
        }
        pinnedSpot.current = {
          key: pinKey,
          target: element,
          width: innerWidth,
          height: innerHeight,
          rect: position,
        };
        shownCard = position;
      }
      const next = {
        target: element,
        key: spotlightKey,
        rect: { top: r.top, left: r.left, width: r.width, height: r.height },
        card: shownCard,
        compact: !inline,
        scale: metrics.scale,
        viewport: { width: innerWidth, height: innerHeight },
      };
      setSpotlight((previous) => {
        return previous &&
          previous.target === next.target &&
          previous.key === next.key &&
          previous.compact === next.compact &&
          previous.scale === next.scale &&
          JSON.stringify(previous.rect) === JSON.stringify(next.rect) &&
          JSON.stringify(previous.card) === JSON.stringify(next.card) &&
          JSON.stringify(previous.viewport) === JSON.stringify(next.viewport)
          ? previous
          : next;
      });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    // ResizeObserver does not report transform animations. Compare only the
    // two rectangles on animation frames and remeasure when either moves.
    let lastGeometry = "";
    const track = () => {
      if (document.visibilityState !== "visible") return;
      const element = target.current;
      const card = floatingCard.current;
      if (element && card) {
        const r = element.getBoundingClientRect();
        const c = card.getBoundingClientRect();
        const geometry = [
          r.left,
          r.top,
          r.width,
          r.height,
          c.left,
          c.top,
          c.width,
          c.height,
        ].join(":");
        if (geometry !== lastGeometry) {
          lastGeometry = geometry;
          schedule();
        }
      }
      trackingFrame = requestAnimationFrame(track);
    };
    const visibilityChange = () => {
      cancelAnimationFrame(trackingFrame);
      if (document.visibilityState === "visible") {
        schedule();
        if (trackingSpotlight) trackingFrame = requestAnimationFrame(track);
      }
    };
    const observer = new ResizeObserver(schedule);
    if (target.current) observer.observe(target.current);
    if (compactMeasure.current) observer.observe(compactMeasure.current);
    observer.observe(document.body);
    const layoutObserver = new MutationObserver((records) => {
      if (records.some((record) => !guideOnlyMutation(record))) schedule();
    });
    layoutObserver.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden", "open"],
    });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    const stopResume = subscribeForegroundResume(visibilityChange);
    const stopPause = subscribeForegroundPause(visibilityChange);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    document.addEventListener("transitionend", schedule, true);
    document.addEventListener("transitioncancel", schedule, true);
    document.addEventListener("animationend", schedule, true);
    document.addEventListener("animationcancel", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    schedule();
    if (trackingSpotlight) trackingFrame = requestAnimationFrame(track);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(trackingFrame);
      clearTimeout(stableTimer);
      observer.disconnect();
      layoutObserver.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      stopResume();
      stopPause();
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      document.removeEventListener("transitionend", schedule, true);
      document.removeEventListener("transitioncancel", schedule, true);
      document.removeEventListener("animationend", schedule, true);
      document.removeEventListener("animationcancel", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [
    guideActive,
    targetFound,
    targetElement,
    attentionReady,
    spotlightReady,
    trackingSpotlight,
    waitingForCurrentPage,
    movingControls,
    selector,
    locateTick,
    heading,
    detail,
    spotlightKey,
    step,
    location.view,
  ]);
  const spotlightTarget = shownSpotlight?.target;
  useEffect(() => {
    if (!spotlightTarget || !floatingCard.current) return;
    const observer = new ResizeObserver(() =>
      window.dispatchEvent(new Event("resize")),
    );
    observer.observe(floatingCard.current);
    return () => observer.disconnect();
  }, [spotlightTarget]);
  if (
    completionNotice &&
    (location.view !== "report" || location.rroute !== completionNotice)
  )
    setCompletionNotice(null);
  const waitKey = `${queueItem?.intakeId}:${queueItem?.state}:${location.view}`;
  const waitIntakeId = queueItem?.intakeId;
  const showWaitingCard =
    guideActive &&
    !movingControls &&
    location.view === "processing" &&
    waitingForCurrentPage &&
    !evidence.queue?.error &&
    Boolean(queueItem && ["queued", "processing"].includes(queueItem.state));
  useEffect(() => {
    if (!showWaitingCard || !waitIntakeId) return;
    let frame = 0;
    let stableTimer = 0;
    const measure = () => {
      const guide = floatingCard.current?.getBoundingClientRect();
      const focused = document.activeElement;
      const viewport = window.visualViewport;
      const anchor = document.querySelector<HTMLElement>(
        `[data-guide-intake="${CSS.escape(waitIntakeId)}"] .processing-item-heading`,
      );
      const r = anchor?.getBoundingClientRect();
      if (
        !guide ||
        (guide.top >= 8 &&
          guide.bottom <= innerHeight - 8 &&
          guide.left >= 8 &&
          guide.right <= innerWidth - 8) ||
        !anchor ||
        !r ||
        r.bottom <= 8 ||
        r.top >= innerHeight - 8 ||
        !visible(anchor) ||
        document.querySelector(
          'dialog[open], [role="dialog"][data-state="open"]',
        ) ||
        (focused instanceof HTMLElement &&
          (focused.isContentEditable ||
            focused.matches(
              'input, textarea, select, [role="textbox"], [role="combobox"]',
            ))) ||
        (viewport &&
          (viewport.height < innerHeight - 80 ||
            viewport.width < innerWidth - 80))
      ) {
        setWaitingCard(null);
        return;
      }
      const previous = pinnedWait.current;
      const pinKey = `${waitIntakeId}:${location.view}`;
      const pin =
        previous?.key === pinKey &&
        Math.abs(previous.width - innerWidth) < 40 &&
        Math.abs(previous.height - innerHeight) < 80
          ? previous
          : null;
      const metrics = compactMetrics(compactMeasure.current);
      const rect = compactPosition(r, anchor, metrics.rect, pin?.rect);
      const delay = placementDelay(rect, pin);
      if (delay > 0) {
        clearTimeout(stableTimer);
        stableTimer = window.setTimeout(schedule, delay + 1);
        setWaitingCard(null);
        return;
      }
      if (!rect) {
        setWaitingCard(null);
        return;
      }
      pinnedWait.current = {
        key: pinKey,
        width: innerWidth,
        height: innerHeight,
        rect,
      };
      setWaitingCard((previous) =>
        previous?.key === waitKey &&
        previous.scale === metrics.scale &&
        JSON.stringify(previous.rect) === JSON.stringify(rect)
          ? previous
          : { key: waitKey, rect, scale: metrics.scale },
      );
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      clearTimeout(stableTimer);
      frame = requestAnimationFrame(measure);
    };
    const observer = new MutationObserver((records) => {
      if (records.some((record) => !guideOnlyMutation(record))) schedule();
    });
    const resizeObserver = new ResizeObserver(schedule);
    if (compactMeasure.current) resizeObserver.observe(compactMeasure.current);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "open"],
    });
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    document.addEventListener("transitionend", schedule, true);
    document.addEventListener("transitioncancel", schedule, true);
    document.addEventListener("animationend", schedule, true);
    document.addEventListener("animationcancel", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(stableTimer);
      observer.disconnect();
      resizeObserver.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      document.removeEventListener("transitionend", schedule, true);
      document.removeEventListener("transitioncancel", schedule, true);
      document.removeEventListener("animationend", schedule, true);
      document.removeEventListener("animationcancel", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
    };
  }, [showWaitingCard, waitKey, waitIntakeId, location.view]);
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
        <span>引导已完成，正在同步账号状态。</span>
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
            "带我完成一轮练习"
          )}
        </button>
        {historyState === "failed" && (
          <button
            type="button"
            onClick={() => {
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
  const guide = (
    <section
      ref={(element) => {
        regionRef.current = element;
        floatingCard.current = element;
      }}
      className={`first-use-guide first-practice-guide${shownSpotlight ? " first-practice-focus" : ""}`}
      aria-labelledby={title}
      data-guide-step={step}
    >
      <div className="first-practice-heading">
        <span>一轮练习 · 第 {step}/7 步</span>
        <button
          type="button"
          onClick={() => pause("paused")}
          aria-label="暂停引导"
        >
          <ControlIcon icon={Pause} />
          暂停引导
        </button>
      </div>
      <div className="first-practice-progress" aria-hidden="true">
        <span style={{ width: `${(step / 7) * 100}%` }} />
      </div>
      <h2 id={title} ref={headingRef} tabIndex={-1}>
        {heading}
      </h2>
      <p id={hint} role="status">
        {detail}
      </p>
      <div className="first-practice-instruction" aria-hidden="true">
        {shownSpotlight ? "请点击亮起的位置" : "\u00a0"}
      </div>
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
          <ControlIcon icon={ArrowRight} />
          {waitingForCurrentPage ? action : inPlace ? "定位当前操作" : action}
        </button>
      </div>
    </section>
  );
  return (
    <>
      {location.view === "tasks" && !shownSpotlight ? (
        <details className="task-guide">
          <DisclosureSummary>练习引导 · 第 {step}/7 步</DisclosureSummary>
          {guide}
        </details>
      ) : (
        guide
      )}
      {typeof document !== "undefined" &&
        createPortal(
          <div className="paper-workbench first-practice-context-host">
            <aside
              ref={compactMeasure}
              className="first-practice-context first-practice-context-measure"
              data-guide-measure
              aria-hidden="true"
            >
              <div className="first-practice-context-heading">
                <span>一轮练习 · {step}/7</span>
                <button tabIndex={-1} type="button">
                  <ControlIcon icon={Pause} />
                  暂停
                </button>
              </div>
              <div className="first-practice-context-message">
                <strong>{showWaitingCard ? "资料处理中" : heading}</strong>
                <span>
                  {showWaitingCard
                    ? "完成后继续，可先离开页面。"
                    : "请点击亮起的位置"}
                </span>
              </div>
            </aside>
          </div>,
          document.body,
        )}
      {showWaitingCard &&
        waitingCard?.key === waitKey &&
        !shownSpotlight &&
        createPortal(
          <CompactGuide
            cardRef={compactCard}
            beforeRef={beforeCompact}
            target={target}
            rect={waitingCard.rect}
            scale={waitingCard.scale}
            step={3}
            heading="资料处理中"
            instruction="完成后继续，可先离开页面。"
            onPause={(keyboard) => pause("paused", true, keyboard)}
          />,
          document.body,
        )}
      {shownSpotlight
        ? createPortal(
            <>
              <div
                className="first-practice-overlay"
                aria-hidden="true"
                style={{
                  left: shownSpotlight.rect.left - 5,
                  top: shownSpotlight.rect.top - 5,
                  width: shownSpotlight.rect.width + 10,
                  height: shownSpotlight.rect.height + 10,
                }}
              />
              {shownSpotlight.compact && (
                <CompactGuide
                  cardRef={compactCard}
                  beforeRef={beforeCompact}
                  target={target}
                  rect={shownSpotlight.card}
                  scale={shownSpotlight.scale}
                  step={step}
                  heading={heading}
                  instruction="请点击亮起的位置"
                  onPause={(keyboard) => pause("paused", true, keyboard)}
                />
              )}
            </>,
            document.body,
          )
        : null}
    </>
  );
}
