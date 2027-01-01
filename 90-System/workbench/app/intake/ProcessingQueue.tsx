"use client";
import { ListPagination } from "../list-pagination";
import {
  StudioLedger,
  StudioLedgerRow,
  StudioEmptyState,
  StatusPill,
  StudioResponsiveSheet,
  StudioCallout,
  StudioActionMenu,
  FileTypeEmblem,
  QueueSummaryTabs,
  QueueCardShell,
} from "@/components/ui/studio";
import { matchesWords, searchWords } from "../../lib/catalog-search";
import { DisclosureSummary } from "../../components/disclosure-summary";
import {
  readCancelJournal,
  writeCancelJournal,
  type CancelAttempt,
} from "../../lib/intake/cancel-journal";
import {
  BackgroundUploadList,
  backgroundUploadMessage,
} from "./BackgroundUploadList";
import { useBackgroundIntakeUploads } from "../../hooks/use-background-intake-uploads";
import { useAutoExpandOnActive } from "../../hooks/use-auto-expand";
import { ArchivedPracticeButton } from "./ArchivedPracticeButton";
import { useFirstPracticeEvidence } from "../account/first-practice-state";
import { intakeCoverageMessage } from "../../lib/intake/coverage";
import { describeIntakeFailure } from "../../lib/intake/failure-diagnostic";
import { failedTextBatchRetryVisible } from "../../lib/intake/failed-text-batch-retry";
import { FailedTextBatchRetryButton } from "./FailedTextBatchRetryButton";
import {
  queueActiveProgressNote,
  queueArchivedQuestionNote,
  queueCourseCaption,
  queueFailedParseNote,
  queueItemIsArchivedReady,
  queueItemIsBackgroundWork,
  queueItemNeedsAttention,
  queueNeedsClientVisualContinuation,
  queueSummaryCounts,
} from "../../lib/intake/queue-presentation";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Archive,
  BookOpen,
  Check,
  Clock3,
  Copy,
  FileText,
  FileUp,
  FilterX,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { QueueControlBar, type QueueSortMode } from "./QueueControlBar";
import { QueueProgressStrip } from "./QueueProgressStrip";
import { Button } from "../../components/ui/button";
import {
  ActionLive,
  ActionPendingLabel,
} from "../../components/action-control";
import { ControlIcon } from "../../components/control-icon";
import type { ActionResult } from "../../hooks/use-action-pending";
import { ContentLoading } from "../../components/content-loading";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import {
  createIntakeClient,
  canUseIntake,
  IntakeClientError,
} from "../../lib/intake/client";
import type {
  CourseIdentity,
  IntakeStatus,
  TrustedPrincipal,
  UploadQueueItem,
  UploadQueuePage,
} from "../../lib/stage2-contracts";
import {
  useRetainedState,
  useRetainedOperation,
} from "../../hooks/use-retained-state";
import {
  subscribeForegroundPause,
  subscribeForegroundResume,
} from "../../lib/foreground-resume";
import { ReviewReasons } from "./ReviewReasons";
import { IntakePanel } from "./IntakePanel";
import { MaterialLifecyclePanel } from "../materials/MaterialLifecyclePanel";
import "../../components/practice-upload-card.css";
import "./processing-queue.css";

const completedDraft = (status: IntakeStatus) =>
  status.state === "awaiting_confirmation" &&
  Boolean(status.draft) &&
  status.modelJob?.state === "complete";

const cancelMessage = (remove: boolean, stoppedRetention: boolean) =>
  remove
    ? stoppedRetention
      ? "移出这条已停止的记录。不会重新识别或扣额；超过暂存期的文件可能已经回收。确认移除？"
      : "移除将停止这条待处理记录，并清除未保存的草稿和题目。原件按原暂存期限保留，已发生的用量不变。确认移除？"
    : "取消将清除这份资料未保存的草稿和题目。原件按原暂存期限保留。已发生的用量不变。确认取消处理？";
const labels: Record<UploadQueueItem["state"], string> = {
  queued: "排队中",
  processing: "处理中",
  archived: "已保存到课程",
  deleted: "已移入回收站",
  cancelled: "已取消处理",
  needs_review: "需要核对",
  failed: "处理失败",
  unknown: "结果待确认",
  paused: "已暂停",
};
const stages = {
  parse: "读取文件",
  recognize: "识别整理",
  archive: "保存到课程",
};
const active = (item: UploadQueueItem) => queueItemIsBackgroundWork(item);
const attention = (item: UploadQueueItem) => queueItemNeedsAttention(item);
// Resume through visual-progress after a confirmed zero-send. A parse
// checkpoint on the same row does not mean the original needs another read.
const visualRecognitionStopped = (item: UploadQueueItem) =>
  item.state === "failed" &&
  (item.failureDiagnostic === "model_not_sent" ||
    item.errorCode === "UNSAFE_OUTPUT") &&
  item.recognitionProgress?.kind === "visual";
const failedImageResult = (item: UploadQueueItem) =>
  item.state === "failed" &&
  item.stage === "recognize" &&
  item.errorCode === "UNSAFE_OUTPUT" &&
  !item.recognitionProgress &&
  /\.(?:png|jpe?g)$/i.test(item.filename);

function continueParseError(item: UploadQueueItem, failure: unknown) {
  const code = failure instanceof IntakeClientError ? failure.code : null;
  if (failedImageResult(item)) {
    if (code === "RECLAIMED") return "原图已过期，请重新上传。";
    if (code === "REVISION_CONFLICT") return "图片状态已变化，请刷新进度。";
    return "暂时无法确认是否已开始识别，请先刷新进度。";
  }
  const resume = Boolean(item.parseProgress);
  if (code === "RECLAIMED")
    return resume
      ? "原件已超过保留期或已回收，无法从上次进度继续。"
      : "原件已超过保留期或已回收，无法从头重新处理。";
  if (code === "UNAVAILABLE")
    return "暂时无法核对已上传的原件。可打开处理详情核对后重试，必要时重新选择文件上传。";
  if (code === "REVISION_CONFLICT") {
    const reason =
      failure instanceof IntakeClientError ? failure.reason : undefined;
    if (reason === "still-processing")
      return resume
        ? "后台仍在处理这份资料，请稍候再继续读取。"
        : "后台仍在处理这份资料，请稍候再重新处理。";
    if (reason === "state-changed")
      return resume
        ? "状态已变，请刷新后查看最新进度再继续读取。"
        : "状态已变，请刷新后查看最新进度再重新处理。";
    return resume
      ? "记录已变化，或仍有一次读取在进行。请查看最新状态后再继续读取。"
      : "记录已变化，或仍有一次读取在进行。请查看最新状态后再重新处理。";
  }
  return resume
    ? "未能从上次读取进度继续。可打开处理详情核对后重试。"
    : "未能从头重新处理。可打开处理详情核对后重试。";
}
function visibleReasons(item: UploadQueueItem) {
  return (item.reviewReasons ?? []).filter(
    (reason) =>
      item.generateExercises ||
      !["CONFIDENCE_LOW", "CONFIDENCE_MEDIUM", "SOURCE_EVIDENCE"].includes(
        reason,
      ),
  );
}
function reviewSummary(item: UploadQueueItem) {
  const descriptions = {
    CONFIDENCE_MEDIUM: "请核对资料类型",
    CONFIDENCE_LOW: "资料类型可能有误",
    SOURCE_EVIDENCE: "分类依据不足",
    COURSE_CONFLICT: "课程与所选课程不同",
    COURSE_DETAILS_CHANGED: "上传后课程设置已更改",
    YEAR_CONFLICT: "学年与所选课程不同",
    TERM_CONFLICT: "学期与所选课程不同",
    TASK_SELECTION: "含待办建议",
    MODEL_NOTES:
      item.reviewWarningCount === undefined
        ? "附识别提示"
        : `${item.reviewWarningCount} 条识别提示`,
  };
  return visibleReasons(item)
    .map((reason) => descriptions[reason])
    .join("；");
}
const date = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

function relativeTimeLabel(value: string): string {
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) return date(value);
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 0 || diffSec >= 86400) return date(value);
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  return `${Math.floor(diffSec / 3600)} 小时前`;
}

const privacyAttributes = [
  "data-workbench-revalidating",
  "data-workbench-session-hidden",
  "data-workbench-maintenance",
];
const privacyBlocked = () =>
  privacyAttributes.some((name) => document.documentElement.hasAttribute(name));
const activeCancelOperations = new Set<string>();

function focusReviewEntry(element: HTMLButtonElement | null) {
  if (
    !element?.isConnected ||
    document.visibilityState !== "visible" ||
    privacyBlocked() ||
    element.closest('[hidden], [inert], [aria-hidden="true"]') ||
    !element.getClientRects().length
  )
    return;
  element.scrollIntoView({ behavior: "instant", block: "nearest" });
  element.focus({ preventScroll: true });
}

// Counts alone cannot distinguish server-side processing from a client handoff.
function ClientHandoff({
  client,
  item,
  children,
}: {
  client: ReturnType<typeof createIntakeClient>;
  item: UploadQueueItem;
  children: ReactNode;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { intakeId, visualProgress } = item;
  useEffect(() => {
    let live = true;
    void client
      .visualProgress(intakeId)
      .then((progress) => {
        if (live)
          setConfirmed(
            progress.state === "collecting" &&
              progress.stagedThrough === visualProgress?.preparedPages &&
              progress.totalPages === visualProgress?.totalPages &&
              !progress.workDeadline,
          );
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [
    client,
    intakeId,
    visualProgress?.preparedPages,
    visualProgress?.totalPages,
    retry,
  ]);
  if (failed)
    return (
      <Button
        variant="ghost"
        onClick={() => {
          setFailed(false);
          setRetry((value) => value + 1);
        }}
      >
        重新核对扫描状态
      </Button>
    );
  return confirmed ? children : null;
}

function VisualResumeButton({
  client,
  intakeId,
  revision,
  onRefresh,
}: {
  client: ReturnType<typeof createIntakeClient>;
  intakeId: string;
  revision: string;
  onRefresh: () => void;
}) {
  const [progress, setProgress] = useState<Awaited<
    ReturnType<typeof client.visualProgress>
  > | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const operation = useRef<{ id: string; revision: string } | null>(null);
  useEffect(() => {
    let active = true;
    void client
      .visualProgress(intakeId)
      .then((value) => {
        if (active) setProgress(value);
      })
      .catch(() => {
        if (active) setMessage("暂时无法确认能否继续扫描，请刷新队列核对。");
      });
    return () => {
      active = false;
    };
  }, [client, intakeId, revision]);
  if (!progress?.resumable)
    return message ? <span role="status">{message}</span> : null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => {
          if (busy) return;
          const attempt =
            operation.current?.revision === progress.revision
              ? operation.current
              : { id: crypto.randomUUID(), revision: progress.revision };
          operation.current = attempt;
          setBusy(true);
          setMessage("");
          void client
            .resumeVisual({
              contractVersion: "unnc-stage2-v1",
              operationId: attempt.id,
              intakeId,
              expectedRevision: attempt.revision,
            })
            .then(() => {
              setProgress(null);
              onRefresh();
            })
            .catch(async () => {
              try {
                const latest = await client.visualProgress(intakeId);
                setProgress(latest);
                setMessage(
                  latest.resumable
                    ? "暂未继续，已完成的页面会保留。可稍后重试。"
                    : "状态已变化，请查看最新进度。",
                );
                if (latest.revision !== attempt.revision)
                  operation.current = null;
                onRefresh();
              } catch {
                setMessage("暂时无法确认是否已继续，请稍后查看进度。");
              }
            })
            .finally(() => setBusy(false));
        }}
      >
        <ControlIcon icon={RefreshCw} />
        <ActionPendingLabel pending={busy} pendingLabel="正在继续…">
          继续处理剩余扫描页
        </ActionPendingLabel>
      </Button>
      {message && <span role="status">{message}</span>}
    </>
  );
}

function QueueItemDetails({
  initialOpen,
  onToggle,
  children,
}: {
  initialOpen: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <details
      className="processing-item-details"
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        setOpen(next);
        onToggle(next);
      }}
    >
      {children}
    </details>
  );
}

export function ProcessingQueue({
  principal,
  csrfToken,
  courses,
  onCourses,
  onPractice,
  onArchived,
  onProtectionChange,
  onBeforeWithdraw,
  getWithdrawWarning,
  onMaterialChange,
  targetIntakeId,
}: {
  targetIntakeId?: string;
  principal: TrustedPrincipal;
  csrfToken: string;
  courses: readonly CourseIdentity[];
  onCourses: (courseId?: string, materialVersionId?: string) => void;
  onPractice: (materialVersionId?: string) => void;
  onArchived: () => void;
  onBeforeWithdraw: (materialVersionId: string) => Promise<boolean>;
  getWithdrawWarning?: () => string;
  onMaterialChange: (change: {
    materialVersionId: string;
    action: "withdraw" | "restore";
  }) => void;
  onProtectionChange: (
    active: boolean,
    contents?: Array<{ id: string; content: string }>,
  ) => void;
}) {
  const client = useMemo(
    () =>
      createIntakeClient({
        csrfToken,
        accountId:
          principal.kind === "account" ? principal.accountId : undefined,
        includeUploadReceipts: true,
      }),
    [csrfToken, principal],
  );
  const background = useBackgroundIntakeUploads();
  const localTarget = targetIntakeId?.startsWith("local:")
    ? background.get(targetIntakeId)
    : undefined;
  // Only this mounted queue's validated GET can link a lost response to a
  // local operation. Device and retained rows are for presentation only.
  // Only attach revision evidence to the exact row object accepted during
  // this mount. Retained/device rows and older Workers use the status path.
  const cancelRevisions = useRef(new WeakMap<UploadQueueItem, string>());
  const [verifiedUploads, setVerifiedUploads] = useState<UploadQueueItem[]>([]);
  // A validated GET can beat the POST response. Link presentation only:
  // the uploader still owns acknowledgment, retries and continuation work.
  const linkedUploads = new Map<string, string>();
  if (principal.kind === "account") {
    for (const entry of background.entries) {
      if (
        entry.intakeId ||
        entry.phase !== "uploading" ||
        entry.continuationPending
      )
        continue;
      const match = verifiedUploads.find(
        (item) =>
          item.uploadReceipt?.accountId === principal.accountId &&
          item.uploadReceipt.operationId === entry.operationId &&
          item.courseId === entry.courseId &&
          item.generateExercises === entry.generateExercises,
      );
      if (match) linkedUploads.set(entry.localId, match.intakeId);
    }
  }
  const currentIntakeId = targetIntakeId?.startsWith("local:")
    ? (localTarget?.intakeId ?? linkedUploads.get(targetIntakeId))
    : targetIntakeId;
  const currentInBackground = Boolean(
    currentIntakeId &&
    (background.entries.some(
      (entry) => entry.intakeId === currentIntakeId && !entry.acknowledged,
    ) ||
      background.confirmations.some(
        (entry) =>
          entry.intakeId === currentIntakeId && entry.phase !== "confirmed",
      )),
  );
  const reviewCacheScope =
    principal.kind === "account"
      ? principal.accountId + ":" + principal.grantRevision
      : "none";
  const reviewSnapshots = useRef({
    scope: reviewCacheScope,
    values: new Map<string, IntakeStatus>(),
  });
  const [page, setPage, beginPageRead] =
    useRetainedState<UploadQueuePage | null>("queue:page", null);
  const [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [refreshResult, setRefreshResult] = useState<ActionResult | null>(null);
  const [filter, setFilter] = useRetainedState("ui:queue:filter", "all");
  const [courseFilter, setCourseFilter] = useRetainedState(
    "ui:queue:course",
    "all",
  );
  const [sortMode, setSortMode] = useRetainedState<QueueSortMode>(
    "ui:queue:sort",
    "uploaded_desc",
  );
  const [searchQuery, setSearchQuery] = useRetainedState("ui:queue:query", "");
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [storedGroups, setGroupOpenOverrides] = useRetainedState<
    Record<string, boolean>
  >("ui:queue:groups", {});
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);
  const [review, setReview] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [archivedVersion, setArchivedVersion] = useState<string | null>(null);
  const [archivedCourseId, setArchivedCourseId] = useState<string | undefined>(
    undefined,
  );
  const [reviewState, setReviewState] = useState<string | null>(null);
  const [reviewActions, setReviewActions] = useState<HTMLDivElement | null>(
    null,
  );
  const [reviewRecovery, setReviewRecovery] = useState({
    only: false,
    preserveDraft: false,
  });
  const [reviewEntryRequest, setReviewEntryRequest] = useState(0);
  const reviewRegionId = useId();
  const reviewTitleId = useId();
  const reviewDescriptionId = useId();
  const reviewDialog = useRef<HTMLDialogElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const reviewEntry = useRef<HTMLButtonElement | null>(null);
  const [managed, setManaged] = useState<UploadQueueItem | null>(null);
  const journalAccount =
    principal.kind === "account" ? principal.accountId : "";
  const [cancelAttempts, setCancelAttempts] = useState<
    Record<string, CancelAttempt>
  >(() => readCancelJournal(journalAccount));
  const attemptsRef = useRef(cancelAttempts);
  const waitingForCancel = useRef(new Set<string>());
  const accountRef = useRef(journalAccount);
  useLayoutEffect(() => {
    accountRef.current = journalAccount;
  }, [journalAccount]);
  const [cancelling, setCancelling] = useState<Record<string, boolean>>({});
  const [cancelErrors, setCancelErrors] = useState<Record<string, string>>({});
  const [rowBusy, setRowBusy] = useState<Record<string, string>>({});
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgress, setBatchProgress] = useState("");
  const [notice, setNotice] = useState("");
  // Mutation tokens stay in the verified document, never in the device cache.
  const archiveIds = useRetainedOperation(
    "intake:confirmation-ids",
    () => new Map<string, string>(),
    (ids) => ids.clear(),
  );
  const confirming = useRef(new Set<string>());
  const queueRoot = useRef<HTMLElement>(null);
  // Preserve only the scroll range that the browser would otherwise clamp
  // on collapse. Release it as the reader scrolls up or content grows.
  const tail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = queueRoot.current;
    if (!root) return;
    const trim = () => {
      const node = tail.current;
      if (!node?.style.paddingBottom) return;
      const excess =
        document.documentElement.scrollHeight - innerHeight - scrollY;
      if (excess < 1) return;
      const remaining = Math.max(
        0,
        parseFloat(node.style.paddingBottom) - Math.floor(excess),
      );
      node.style.paddingBottom = remaining ? remaining + "px" : "";
    };
    const observer = new ResizeObserver(trim);
    observer.observe(root);
    window.addEventListener("scroll", trim, { passive: true });
    window.addEventListener("resize", trim);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", trim);
      window.removeEventListener("resize", trim);
    };
  }, []);
  const reserveCollapse = (summary: HTMLElement) => {
    const group = summary.parentElement;
    const node = tail.current;
    if (
      !node ||
      !(group instanceof HTMLDetailsElement) ||
      !group.open ||
      !scrollY
    )
      return;
    const lost = group.offsetHeight - summary.offsetHeight;
    const available =
      document.documentElement.scrollHeight - innerHeight - scrollY;
    if (lost > available)
      node.style.paddingBottom =
        (parseFloat(node.style.paddingBottom) || 0) +
        Math.ceil(lost - available) +
        "px";
  };
  const [batchPreview, setBatchPreview] = useState<UploadQueueItem[] | null>(
    null,
  );
  const batchTrigger = useRef<HTMLButtonElement | null>(null);
  const closePreview = () => {
    setBatchPreview(null);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body)
        batchTrigger.current?.focus({ preventScroll: true });
    });
  };

  const changeAttempt = (id: string, attempt: CancelAttempt | null) => {
    const next = { ...attemptsRef.current };
    if (attempt) next[id] = attempt;
    else delete next[id];
    attemptsRef.current = next;
    setCancelAttempts(next);
    return writeCancelJournal(journalAccount, id, attempt);
  };
  const reviewProtected = useRef(false),
    mounted = useRef(true),
    reading = useRef<number | null>(null),
    revision = useRef(0);
  const queueWindow = useRef({
    pages: Math.max(1, Math.ceil((page?.items.length ?? 0) / 20)),
    oldestId: page?.items.at(-1)?.intakeId ?? null,
    nextCursor: page?.nextCursor ?? null,
  });
  const protectedSlots = useRef(
    new Map<string, { id: string; content: string }>(),
  );
  const reviewIds = useRef<string[]>([]),
    lifecycleIds = useRef(new Set<string>()),
    cancelLock = useRef(new Set<string>());
  const reportProtection = useCallback(
    () =>
      onProtectionChange(protectedSlots.current.size > 0, [
        ...protectedSlots.current.values(),
      ]),
    [onProtectionChange],
  );
  const invalidateReads = useCallback(() => {
    revision.current++;
    reading.current = null;
  }, []);
  const [detailsOpen, setDetailsOpen] = useRetainedState<string[]>(
    "ui:queue:details",
    [],
  );
  const pendingVisibleRefresh = useRef(false);
  // Keep one request for the next page across a background read. Its cursor
  // belongs to the last accepted window and can change while the poll runs.
  const moreRequested = useRef(false);
  const [moreState, setMoreState] = useState<"idle" | "loading" | "error">(
    "idle",
  );
  // Only an explicit refresh needs a success announcement. A first read or
  // a background reconciliation should not displace the list or its receipt.
  const refreshRequested = useRef(false);
  const refresh = useCallback(
    async (cursor?: string, silent = false) => {
      if (cursor) {
        if (reading.current !== null && moreRequested.current) return;
        moreRequested.current = true;
      }
      if (!silent)
        beginPending(() => {
          setBusy(true);
          if (cursor) setMoreState("loading");
        });
      if (reading.current !== null) {
        if (!silent && !cursor) pendingVisibleRefresh.current = true;
        return;
      }
      const request = ++revision.current;
      reading.current = request;
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const confirmPage = beginPageRead();
          // On refresh combine already expanded pages into larger reads.
          // A user-requested next page still adds at most twenty items.
          const windowSize = cursor ? 20 : queueWindow.current.pages * 20;
          const batchSize = (loaded: number) =>
            loaded < windowSize ? Math.min(50, windowSize - loaded) : 20;
          let next = await client.queue(cursor, batchSize(0));
          if (!mounted.current || request !== revision.current) return;
          if (cursor && next.nextCursor === cursor)
            throw new Error("Queue cursor did not advance");
          let pages = 1;
          const seenCursors = new Set<string>();
          // A poll must cover the already visible older rows. New uploads can
          // shift page boundaries, so continue to the previous oldest item.
          const oldest = cursor ? null : queueWindow.current.oldestId;
          while (
            oldest &&
            next.nextCursor &&
            !next.items.some((item) => item.intakeId === oldest)
          ) {
            // Bounded reads: on excessive churn or a cyclic cursor preserve the
            // entire confirmed window and keep its active polling/error state.
            if (
              pages >= queueWindow.current.pages + 4 ||
              seenCursors.has(next.nextCursor)
            )
              throw new Error("Queue window changed during refresh");
            seenCursors.add(next.nextCursor);
            const older = await client.queue(
              next.nextCursor,
              batchSize(next.items.length),
            );
            if (!mounted.current || request !== revision.current) return;
            next = {
              ...older,
              items: Array.from(
                new Map(
                  [...next.items, ...older.items].map((item) => [
                    item.intakeId,
                    item,
                  ]),
                ).values(),
              ),
            };
            pages++;
          }
          const nextWindow = {
            nextCursor: next.nextCursor ?? null,
            pages: cursor
              ? queueWindow.current.pages + 1
              : Math.max(pages, Math.ceil(next.items.length / 20)),
            oldestId:
              next.items.at(-1)?.intakeId ??
              (cursor ? queueWindow.current.oldestId : null),
          };
          const verified: UploadQueueItem[] = [];
          next = {
            ...next,
            items: next.items.map((item) => {
              if (!item.uploadReceipt && !item.cancelRevision) return item;
              if (item.uploadReceipt) verified.push(item);
              const row = { ...item };
              delete row.uploadReceipt;
              delete row.cancelRevision;
              if (item.cancelRevision)
                cancelRevisions.current.set(row, item.cancelRevision);
              return row;
            }),
          };
          const accepted = confirmPage((previous) => {
            const merged =
              cursor && previous
                ? {
                    ...next,
                    items: Array.from(
                      new Map(
                        [...previous.items, ...next.items].map((item) => [
                          item.intakeId,
                          item,
                        ]),
                      ).values(),
                    ),
                  }
                : previous && !cursor
                  ? {
                      ...next,
                      items: next.items.map((item) => {
                        const prior = previous.items.find(
                          (value) => value.intakeId === item.intakeId,
                        );
                        if (
                          prior &&
                          prior.state === item.state &&
                          prior.stage === item.stage &&
                          (prior.parseProgress?.parsedPages ?? -1) >
                            (item.parseProgress?.parsedPages ?? -1)
                        )
                          return {
                            ...item,
                            parseProgress: prior.parseProgress,
                          };
                        // A question job or lifecycle receipt can change without
                        // changing the parent upload timestamp.
                        return item;
                      }),
                    }
                  : next;
            return merged;
          });
          if (!accepted) {
            if (attempt === 2)
              throw new Error("Queue read superseded; verification paused");
            continue;
          }
          queueWindow.current = nextWindow;
          // The upload response can be lost after this read resolves. Keep
          // its receipt in memory so that phase change can reconcile too.
          setVerifiedUploads((previous) => {
            if (!cursor) return verified;
            const changed = new Set(next.items.map((item) => item.intakeId));
            return [
              ...previous.filter((item) => !changed.has(item.intakeId)),
              ...verified,
            ];
          });
          if (!cursor) setError("");
          if (cursor || !next.nextCursor) setMoreState("idle");
          if (!silent && !cursor) {
            setRefreshResult(
              refreshRequested.current
                ? { tone: "status", message: "进度已更新" }
                : null,
            );
            refreshRequested.current = false;
          }
          return;
        }
      } catch {
        if (mounted.current && request === revision.current) {
          if (cursor) {
            setMoreState("error");
            return;
          }
          setError(
            "暂时无法更新进度，列表仍显示上次的结果。请稍后刷新，不会重复识别。",
          );
          if (!silent) {
            setRefreshResult(
              refreshRequested.current
                ? { tone: "alert", message: "刷新失败，请重试" }
                : null,
            );
            refreshRequested.current = false;
          }
        }
      } finally {
        if (reading.current === request) reading.current = null;
        if (!mounted.current || request !== revision.current) return;
        if (cursor) moreRequested.current = false;
        if (pendingVisibleRefresh.current) {
          pendingVisibleRefresh.current = false;
          void refresh();
          return;
        }
        if (moreRequested.current) {
          const next = queueWindow.current.nextCursor;
          if (next) {
            void refresh(next);
            return;
          }
          // The poll already covered the end of the queue.
          moreRequested.current = false;
          setMoreState("idle");
          setBusy(false);
          return;
        }
        if (!silent) setBusy(false);
      }
    },
    [client, beginPageRead],
  );
  useEffect(() => {
    mounted.current = true;
    let current = true;
    void Promise.resolve().then(() => {
      if (current) void refresh();
    });
    return () => {
      current = false;
      mounted.current = false;
      moreRequested.current = false;
      pendingVisibleRefresh.current = false;
      invalidateReads();
      onProtectionChange(false, []);
    };
  }, [refresh, onProtectionChange, invalidateReads]);
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (
        principal.kind !== "account" ||
        detail?.accountId !== principal.accountId
      )
        return;
      if (detail.confirmed) {
        invalidateReads();
        onArchived();
      }
      void refresh();
    };
    window.addEventListener("workbench-background-upload-received", changed);
    window.addEventListener(
      "workbench-background-confirmation-settled",
      changed,
    );
    return () => {
      window.removeEventListener(
        "workbench-background-upload-received",
        changed,
      );
      window.removeEventListener(
        "workbench-background-confirmation-settled",
        changed,
      );
    };
  }, [principal, refresh, onArchived, invalidateReads]);
  const isPolling = (item: UploadQueueItem) =>
    active(item) &&
    !(
      item.state === "archived" && item.questionGeneration?.state === "unknown"
    );
  const hasRunningItems = page?.items.some(isPolling) ?? false;
  useEffect(() => {
    let timer = 0;
    const pollMs = () => (document.visibilityState === "hidden" ? 30000 : 6000);
    const arm = () => {
      if (timer) window.clearInterval(timer);
      timer = 0;
      if (!hasRunningItems) return;
      timer = window.setInterval(() => {
        void refresh(undefined, true);
      }, pollMs());
    };
    const onVisible = (event?: { reason?: string }) => {
      if (event?.reason === "focus") return;
      if (document.visibilityState === "visible") void refresh(undefined, true);
      arm();
    };
    const stopResume = subscribeForegroundResume(onVisible);
    const stopPause = subscribeForegroundPause(arm);
    arm();
    return () => {
      if (timer) window.clearInterval(timer);
      stopResume();
      stopPause();
    };
  }, [hasRunningItems, refresh]);
  useLayoutEffect(() => {
    const element = reviewDialog.current;
    if (!element) return;
    if (
      reviewOpen &&
      !privacyBlocked() &&
      document.visibilityState === "visible"
    ) {
      if (!element.open) element.showModal();
      element.scrollTop = 0;
      reviewHeading.current?.focus({ preventScroll: true });
    } else if (element.open) {
      element.close();
      focusReviewEntry(reviewEntry.current);
    }
  }, [review, reviewOpen, reviewEntryRequest]);
  useLayoutEffect(() => {
    const closeForPrivacy = () => {
      if (!privacyBlocked() && document.visibilityState === "visible") return;
      // Close the top layer immediately, preserving the mounted private editor.
      const element = reviewDialog.current;
      element?.close();
      // Native close may restore focus to the now-concealed trigger itself.
      const focused = document.activeElement;
      if (
        focused instanceof HTMLElement &&
        (element?.contains(focused) || focused === reviewEntry.current)
      )
        focused.blur();
      setReviewOpen(false);
    };
    const observer = new MutationObserver(closeForPrivacy);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: privacyAttributes,
    });
    return () => {
      observer.disconnect();
    };
  }, []);
  const protectReview = useCallback(
    (value: boolean, contents: Array<{ id: string; content: string }> = []) => {
      reviewProtected.current = value;
      reviewIds.current.forEach((id) => protectedSlots.current.delete(id));
      reviewIds.current = value ? contents.map((item) => item.id) : [];
      if (value)
        contents.forEach((item) => protectedSlots.current.set(item.id, item));
      reportProtection();
    },
    [reportProtection],
  );
  const protectLifecycle = useCallback(
    (value: boolean, contents: Array<{ id: string; content: string }>) => {
      for (const item of contents) {
        if (value) {
          lifecycleIds.current.add(item.id);
          protectedSlots.current.set(item.id, item);
        } else {
          lifecycleIds.current.delete(item.id);
          protectedSlots.current.delete(item.id);
        }
      }
      reportProtection();
    },
    [reportProtection],
  );
  const canCancel = canUseIntake(principal, "own:uploads:write");
  const canConfirm = canUseIntake(principal, "own:intake:confirm");
  const setRowAction = (intakeId: string, action: string | null) =>
    setRowBusy((previous) => {
      const next = { ...previous };
      if (action) next[intakeId] = action;
      else delete next[intakeId];
      return next;
    });
  const copyStateCode = async (item: UploadQueueItem) => {
    if (!item.errorCode) return;
    try {
      await navigator.clipboard.writeText(item.errorCode);
      setCopiedCodeId(item.intakeId);
      setNotice("已复制状态代码。");
      window.setTimeout(
        () =>
          setCopiedCodeId((current) =>
            current === item.intakeId ? null : current,
          ),
        2000,
      );
    } catch {
      setNotice("复制失败，请在技术详情中手动复制状态代码。");
    }
  };
  const openOriginal = async (item: UploadQueueItem) => {
    const target = window.open("", "_blank");
    try {
      if (item.materialVersionId) {
        const response = await fetch(
          "/api/local/v2/materials/preview?materialVersionId=" +
            encodeURIComponent(item.materialVersionId),
          { credentials: "same-origin", cache: "no-store" },
        );
        if (response.ok) {
          const data = (await response.json()) as {
            personalOriginal?: { originalId?: string };
          };
          if (data.personalOriginal?.originalId) {
            const href =
              "/api/local/v2/materials/original?originalId=" +
              encodeURIComponent(data.personalOriginal.originalId);
            if (target) {
              target.location.href = href;
            } else {
              const link = document.createElement("a");
              link.href = href;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              link.click();
            }
            return;
          }
        }
      }
      const status = await client.status(item.intakeId);
      if (status.receipt?.originalId) {
        const href =
          "/api/local/v2/materials/original?originalId=" +
          encodeURIComponent(status.receipt.originalId);
        if (target) {
          target.location.href = href;
        } else {
          const link = document.createElement("a");
          link.href = href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.click();
        }
        return;
      }
      throw new Error("Original file not available");
    } catch {
      target?.close();
      setError("原件暂时无法打开，请稍后重试。");
    }
  };
  const applyArchive = (intakeId: string, materialVersionId: string) => {
    // Do not let an older poll put the row back into the actionable group.
    invalidateReads();
    setPage((current) =>
      current
        ? {
            ...current,
            items: current.items.map((entry) =>
              entry.intakeId === intakeId
                ? {
                    ...entry,
                    state: "archived" as const,
                    materialVersionId,
                    stage: null,
                    errorCode: null,
                    reviewRequired: false,
                    reviewReasons: [],
                  }
                : entry,
            ),
          }
        : current,
    );
    setCancelErrors((previous) => ({ ...previous, [intakeId]: "" }));
    onArchived();
    void refresh();
  };
  const confirmOriginal = async (item: UploadQueueItem) => {
    if (
      !canConfirm ||
      rowBusy[item.intakeId] ||
      item.generateExercises ||
      confirming.current.has(item.intakeId) ||
      !mounted.current ||
      accountRef.current !== journalAccount
    )
      return;
    confirming.current.add(item.intakeId);
    beginPending(() => {
      setRowAction(item.intakeId, "archive");
      setCancelErrors((previous) => ({ ...previous, [item.intakeId]: "" }));
    });
    try {
      const status = await client.status(item.intakeId);
      if (!mounted.current || accountRef.current !== journalAccount) return;
      if (status.state === "committed") {
        setNotice(
          "资料状态已变为已保存到课程，请查看课程资料。本次未再次提交。",
        );
        invalidateReads();
        void refresh();
        return false;
      }
      if (
        status.state !== "awaiting_confirmation" ||
        !status.draft ||
        !status.receipt
      )
        throw new IntakeClientError("REVISION_CONFLICT");
      // A retry of this exact original-only operation must reuse the ID.
      const key = JSON.stringify([
        item.intakeId,
        status.receipt.receiptId,
        item.courseId,
        status.revision,
        status.draft.revision,
      ]);
      const operationId = archiveIds.get(key) ?? crypto.randomUUID();
      archiveIds.set(key, operationId);
      const receipt = await client.confirm(
        {
          contractVersion: status.contractVersion,
          operationId,
          intakeId: item.intakeId,
          expectedRevision: status.revision,
          draftRevision: status.draft.revision,
          classification: {
            ...status.draft.value.classification,
            courseId: item.courseId,
          },
          tasks: [],
        },
        status.receipt.receiptId,
      );
      if (!mounted.current || accountRef.current !== journalAccount) return;
      archiveIds.delete(key);
      applyArchive(item.intakeId, receipt.materialVersionId);
      setNotice(`已保存到课程：${item.filename}`);
      return true;
    } catch (failure) {
      setCancelErrors((previous) => ({
        ...previous,
        [item.intakeId]:
          failure instanceof IntakeClientError &&
          failure.code === "REVISION_CONFLICT"
            ? "记录已变化，请查看最新状态后再保存到课程。"
            : "保存结果未确认。请刷新进度核对，原件仍保留。",
      }));
    } finally {
      confirming.current.delete(item.intakeId);
      setRowAction(item.intakeId, null);
    }
  };
  const continueParse = async (item: UploadQueueItem) => {
    if (!canCancel || rowBusy[item.intakeId]) return;
    beginPending(() => setRowAction(item.intakeId, "resume"));
    setCancelErrors((previous) => ({ ...previous, [item.intakeId]: "" }));
    try {
      const status = await client.status(item.intakeId);
      await client.enqueue({
        contractVersion: status.contractVersion,
        operationId: crypto.randomUUID(),
        intakeId: item.intakeId,
        expectedRevision: status.revision,
        autoProcess: {
          courseId: item.courseId,
          generateExercises: item.generateExercises,
          ...(failedImageResult(item) ? { reviewBeforeArchive: true as const } : {}),
        },
      });
      setNotice(
        failedImageResult(item)
          ? `图片已加入识别队列：${item.filename}`
          : item.parseProgress
          ? `已继续读取：${item.filename}`
          : `已重新处理：${item.filename}`,
      );
      void refresh(undefined, true);
    } catch (failure) {
      setCancelErrors((previous) => ({
        ...previous,
        [item.intakeId]: continueParseError(item, failure),
      }));
    } finally {
      setRowAction(item.intakeId, null);
    }
  };
  const cancel = async (
    intakeId: string,
    remove = false,
    verifyOnly = false,
    row?: UploadQueueItem,
  ) => {
    const operationKey = `${journalAccount}:${intakeId}`;
    if (
      !canCancel ||
      cancelLock.current.has(operationKey) ||
      activeCancelOperations.has(operationKey)
    )
      return;
    activeCancelOperations.add(operationKey);
    cancelLock.current.add(operationKey);
    beginPending(() => {
      setCancelling((previous) => ({ ...previous, [intakeId]: true }));
      setCancelErrors((previous) => ({ ...previous, [intakeId]: "" }));
    });
    let attempt: CancelAttempt = attemptsRef.current[intakeId] ??
      readCancelJournal(journalAccount)[intakeId] ?? {
        intakeId,
        remove,
      };
    const hadPendingAttempt = Boolean(attempt.input);
    changeAttempt(intakeId, attempt);
    let posting = false;
    try {
      const revisionAtClick =
        row &&
        !verifyOnly &&
        !hadPendingAttempt &&
        !row.materialVersionId &&
        row.intakeId === intakeId
          ? cancelRevisions.current.get(row)
          : undefined;
      let clearingStoppedRecord = false;
      if (revisionAtClick && row) {
        // The row action is the intent. Send exactly the displayed revision;
        // a newer running attempt must never be cancelled on its behalf.
        clearingStoppedRecord = row.errorCode === "RECLAIMED";
        attempt = {
          intakeId,
          remove,
          input: {
            contractVersion: "unnc-stage2-v1",
            intakeId,
            operationId: crypto.randomUUID(),
            expectedRevision: revisionAtClick,
          },
        };
      } else {
        const current = await client.status(intakeId);
        if (!mounted.current || accountRef.current !== journalAccount) return;
        if (
          current.state === "committed" ||
          current.receipt?.materialVersionId
        ) {
          changeAttempt(intakeId, null);
          setCancelErrors((previous) => ({
            ...previous,
            [intakeId]: "资料已保存到课程，请在资料管理中处理。",
          }));
          return;
        } else if (current.state === "cancelled") {
          if (current.draft) throw new IntakeClientError("INVALID_RESPONSE");
          changeAttempt(intakeId, null);
          setNotice("此条待处理记录已移除，原件按原暂存期限保留。");
          if (review === intakeId) {
            protectReview(false);
            setReviewOpen(false);
            setReview(null);
          }
          invalidateReads();
          void refresh();
          return;
        } else if (attempt.confirmed) {
          changeAttempt(intakeId, null);
          setCancelErrors((previous) => ({
            ...previous,
            [intakeId]: "原移除已确认，但记录随后发生变化，请查看最新状态。",
          }));
          void refresh();
          return;
        } else if (verifyOnly) {
          setCancelErrors((previous) => ({
            ...previous,
            [intakeId]: "移除结果尚未确认，可重试同一次操作。",
          }));
          return;
        } else {
          const stoppedRetention = ["reclaim_pending", "reclaimed"].includes(
            current.state,
          );
          if (
            !attempt.input &&
            ![
              "staged",
              "validating",
              "parsing",
              "awaiting_confirmation",
              "failed",
              "reclaim_pending",
              "reclaimed",
            ].includes(current.state)
          ) {
            changeAttempt(intakeId, null);
            setCancelErrors((previous) => ({
              ...previous,
              [intakeId]: "当前状态不支持移除，请查看处理状态。",
            }));
            return;
          }
          if (
            !attempt.input &&
            !window.confirm(
              current.draft
                ? "删除这份草稿和未保存的练习题吗？原文件会保留到原定日期。"
                : cancelMessage(Boolean(attempt.remove), stoppedRetention),
            )
          ) {
            changeAttempt(intakeId, null);
            return;
          }
          const latest = attempt.input
            ? current
            : await client.status(intakeId);
          if (!mounted.current || accountRef.current !== journalAccount) return;
          if (latest.state === "cancelled" && !latest.draft) {
            changeAttempt(intakeId, null);
            setNotice("此条待处理记录已移除，原件按原暂存期限保留。");
            invalidateReads();
            void refresh();
            return;
          }
          if (
            latest.state === "committed" ||
            latest.receipt?.materialVersionId
          ) {
            changeAttempt(intakeId, null);
            setCancelErrors((previous) => ({
              ...previous,
              [intakeId]: "资料已保存到课程，请在资料管理中处理。",
            }));
            return;
          }
          // Confirm only the draft the user saw. A completed draft alone is
          // not a conflict. The POST also checks the revision atomically.
          const changedDraft =
            (completedDraft(current) || completedDraft(latest)) &&
            (completedDraft(current) !== completedDraft(latest) ||
              latest.revision !== current.revision ||
              latest.draft?.revision !== current.draft?.revision ||
              latest.attempt !== current.attempt ||
              latest.modelJob?.operationId !== current.modelJob?.operationId);
          const restarted =
            ["staged", "validating", "parsing"].includes(latest.state) &&
            ["failed", "awaiting_confirmation"].includes(current.state);
          if (!attempt.input && (restarted || changedDraft)) {
            changeAttempt(intakeId, null);
            setCancelErrors((previous) => ({
              ...previous,
              [intakeId]: completedDraft(latest)
                ? "草稿已更新，本次未删除。请核对新内容后再删除。"
                : "文件处理进度已更新，本次未移除。请查看最新进度。",
            }));
            void refresh();
            return;
          }
          attempt = {
            intakeId,
            remove: attempt.remove,
            input: attempt.input ?? {
              contractVersion: latest.contractVersion,
              intakeId,
              operationId: crypto.randomUUID(),
              expectedRevision: latest.revision,
            },
          };
          clearingStoppedRecord = ["reclaim_pending", "reclaimed"].includes(
            latest.state,
          );
        }
        if (!attempt.input) return;
      }
      if (!changeAttempt(intakeId, attempt)) {
        if (!hadPendingAttempt) changeAttempt(intakeId, null);
        setCancelErrors((previous) => ({
          ...previous,
          [intakeId]: "无法保存本次操作的恢复信息，请检查浏览器存储后重试。",
        }));
        return;
      }

      posting = true;
      const original = attempt.input!;
      const result = await client.cancel(original).catch(async (failure) => {
        if (
          !revisionAtClick ||
          !(failure instanceof IntakeClientError) ||
          !["NETWORK_ERROR", "UNAVAILABLE", "INVALID_RESPONSE"].includes(
            failure.code,
          ) ||
          !mounted.current ||
          accountRef.current !== journalAccount
        )
          throw failure;
        // Resolve a lost reply before retrying. Even if the first POST is
        // still committing, the same operation ID cannot cancel a later run.
        const saved = await client.status(intakeId).catch(() => null);
        if (!saved || !mounted.current || accountRef.current !== journalAccount)
          throw failure;
        if (saved.state === "cancelled" && !saved.draft) return saved;
        if (
          saved.revision !== original.expectedRevision ||
          saved.receipt?.materialVersionId ||
          saved.state === "committed" ||
          attemptsRef.current[intakeId]?.input?.operationId !==
            original.operationId
        )
          throw failure;
        return client.cancel(original);
      });
      posting = false;
      if (!mounted.current || accountRef.current !== journalAccount) return;
      const clearedStoppedRecord =
        clearingStoppedRecord &&
        ["reclaim_pending", "reclaimed", "cancelled"].includes(result.state) &&
        !result.draft;
      if (result.state !== "cancelled" && !clearedStoppedRecord)
        throw new IntakeClientError("INVALID_RESPONSE");
      if (
        revisionAtClick &&
        !result.draft &&
        !result.receipt?.materialVersionId
      ) {
        // The original POST returned a validated cancellation receipt.
        // Do not wait on another status GET or a full list before updating.
        invalidateReads();
        changeAttempt(intakeId, null);
        setPage((previous) =>
          previous
            ? {
                ...previous,
                items: previous.items.map((entry) =>
                  entry.intakeId === intakeId && !entry.materialVersionId
                    ? {
                        ...entry,
                        state: "cancelled" as const,
                        stage: null,
                        errorCode: "CANCELLED",
                        reviewRequired: false,
                        reviewReasons: [],
                      }
                    : entry,
                ),
              }
            : previous,
        );
        if (review === intakeId) {
          protectReview(false);
          setReviewOpen(false);
          setReview(null);
        }
        setNotice(
          clearedStoppedRecord
            ? "已从待处理列表移出。不会重新识别或扣额。"
            : "已移出待处理列表。原件按原暂存期限保留。",
        );
        // A manual refresh superseded above must have its busy state
        // cleared by this replacement request.
        void refresh(undefined, !refreshRequested.current && !busy);
        return;
      }
      attempt = { ...attempt, confirmed: true };
      changeAttempt(intakeId, attempt);
      const confirmed = await client.status(intakeId);
      if (!mounted.current || accountRef.current !== journalAccount) return;
      if (confirmed.state === "cancelled" && confirmed.draft)
        throw new IntakeClientError("INVALID_RESPONSE");
      changeAttempt(intakeId, null);
      if (review === intakeId && confirmed.state === "cancelled") {
        protectReview(false);
        setReviewOpen(false);
        setReview(null);
      }
      setNotice(
        confirmed.state === "cancelled" || clearedStoppedRecord
          ? clearedStoppedRecord
            ? "已从待处理列表移出。不会重新识别或扣额。"
            : "已移出待处理列表。原件按原暂存期限保留。"
          : "原移除已确认，但记录随后发生变化，请查看最新状态。",
      );
      invalidateReads();
      void refresh();
    } catch (failure) {
      if (!mounted.current || accountRef.current !== journalAccount) return;
      const definitelyRejected =
        posting &&
        failure instanceof IntakeClientError &&
        !failure.retryable &&
        (!hadPendingAttempt || failure.code === "REVISION_CONFLICT") &&
        !["NETWORK_ERROR", "INVALID_RESPONSE", "UNAVAILABLE"].includes(
          failure.code,
        );
      if (!attempt.input || definitelyRejected) changeAttempt(intakeId, null);
      if (
        definitelyRejected &&
        failure instanceof IntakeClientError &&
        failure.code === "REVISION_CONFLICT"
      )
        void refresh(undefined, true);
      if (
        posting &&
        attempt.input &&
        !attempt.confirmed &&
        !definitelyRejected &&
        !verifyOnly
      ) {
        try {
          const current = await client.status(intakeId);
          if (!mounted.current || accountRef.current !== journalAccount) return;
          if (current.state === "cancelled" && !current.draft) {
            changeAttempt(intakeId, null);
            setNotice("此条待处理记录已移除，原件按原暂存期限保留。");
            invalidateReads();
            void refresh();
            return;
          }
        } catch {
          /* Keep the exact operation for read-only recovery. */
        }
      }
      setCancelErrors((previous) => ({
        ...previous,
        [intakeId]:
          posting &&
          failure instanceof IntakeClientError &&
          failure.code === "REVISION_CONFLICT"
            ? "记录已变化，本次未移除。请核对最新内容。"
            : attempt.confirmed
              ? "移除已确认，最新状态读取失败，请核对状态。"
              : hadPendingAttempt &&
                  posting &&
                  failure instanceof IntakeClientError &&
                  !failure.retryable
                ? "本次重试被拒，原移除结果仍待确认；请稍后重试同一次操作。"
                : attempt.input && !definitelyRejected
                  ? "移除结果尚未确认，可重试同一次操作。"
                  : "移除未完成，请查看状态后重试。",
      }));
    } finally {
      cancelLock.current.delete(operationKey);
      activeCancelOperations.delete(operationKey);
      if (mounted.current && accountRef.current === journalAccount)
        setCancelling((previous) => ({ ...previous, [intakeId]: false }));
      window.dispatchEvent(
        new CustomEvent("intake-cancel-settled", {
          detail: {
            accountId: journalAccount,
            intakeId,
          },
        }),
      );
    }
  };
  useEffect(() => {
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      const attempts = readCancelJournal(journalAccount);
      attemptsRef.current = attempts;
      waitingForCancel.current.clear();
      setCancelAttempts(attempts);
      setCancelling({});
      setCancelErrors({});
      for (const attempt of Object.values(attempts)) {
        if (!attempt.input) continue;
        if (
          activeCancelOperations.has(`${journalAccount}:${attempt.intakeId}`)
        ) {
          waitingForCancel.current.add(attempt.intakeId);
          setCancelling((previous) => ({
            ...previous,
            [attempt.intakeId]: true,
          }));
        } else void cancel(attempt.intakeId, false, true);
      }
    });
    return () => {
      current = false;
    };
    // Recover only the original account-scoped journal, never resend on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [journalAccount]);
  useEffect(() => {
    const settled = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (
        detail?.accountId !== journalAccount ||
        !waitingForCancel.current.has(detail.intakeId)
      )
        return;
      if (activeCancelOperations.has(`${journalAccount}:${detail.intakeId}`))
        return;
      waitingForCancel.current.delete(detail.intakeId);
      const attempt = readCancelJournal(journalAccount)[detail.intakeId];
      changeAttempt(detail.intakeId, attempt ?? null);
      setCancelling((previous) => ({ ...previous, [detail.intakeId]: false }));
      if (attempt?.input) void cancel(detail.intakeId, false, true);
      else {
        invalidateReads();
        void refresh();
      }
    };
    window.addEventListener("intake-cancel-settled", settled);
    return () => window.removeEventListener("intake-cancel-settled", settled);
    // Reconcile only operations from the same account and a different mounted instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [journalAccount, client]);
  const closeReview = () => setReviewOpen(false);
  const openReview = (
    id: string,
    entry: HTMLButtonElement,
    recovery = false,
    preserveDraft = false,
    expectedState: string | null = null,
  ) => {
    if (
      review &&
      review !== id &&
      reviewProtected.current &&
      !window.confirm("当前核对内容尚未保存。是否切换资料？")
    )
      return;
    setReviewState(expectedState);
    reviewEntry.current = entry;
    setReviewRecovery({ only: recovery, preserveDraft });
    setReview(id);
    setReviewOpen(true);
    setReviewEntryRequest((value) => value + 1);
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"]',
        ) ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        reviewOpen
      )
        return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      )
        return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [reviewOpen]);
  useFirstPracticeEvidence(principal.accountId ?? "", "queue", {
    ready: Boolean(page),
    error: Boolean(error),
    items: page?.items ?? [],
  });
  const items = useMemo(() => page?.items ?? [], [page?.items]);
  // A row changes groups after confirmation. Restore keyboard focus only
  // when its control disappeared, never after the user moved elsewhere.
  const lastRow = useRef<string | null>(null);
  const lastGroup = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = queueRoot.current;
    if (!root) return;
    const track = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      lastGroup.current = target.closest<HTMLElement>("[data-group]");
      lastRow.current =
        target.closest<HTMLElement>("[data-guide-intake]")?.dataset
          .guideIntake ??
        target.closest<HTMLElement>("[data-guide-review-intake]")?.dataset
          .guideReviewIntake ??
        target.closest<HTMLElement>("[data-guide-upload-status]")?.dataset
          .guideUploadStatus ??
        null;
    };
    document.addEventListener("focusin", track);
    return () => document.removeEventListener("focusin", track);
  }, []);
  useLayoutEffect(() => {
    if (
      !lastRow.current ||
      document.activeElement !== document.body ||
      privacyBlocked() ||
      reviewOpen ||
      document.visibilityState !== "visible"
    )
      return;
    const row = Array.from(
      queueRoot.current?.querySelectorAll<HTMLElement>("[data-guide-intake]") ??
        [],
    ).find((node) => node.dataset.guideIntake === lastRow.current);
    // A cancelled card moves to history. Keep the reader in the current
    // viewport, even when the server refresh finishes after they scroll.
    const cancelled = items.some(
      (item) => item.intakeId === lastRow.current && item.state === "cancelled",
    );
    lastRow.current = null;
    if (cancelled || (!row && lastGroup.current)) {
      const group = lastGroup.current;
      const visible = (node: HTMLElement) => {
        const rect = node.getBoundingClientRect();
        return rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight;
      };
      const nearby = Array.from(
        (group?.isConnected ? group : queueRoot.current)
          ?.querySelectorAll<HTMLElement>('[data-guide-intake]:not([data-state="cancelled"])') ?? [],
      ).find(visible);
      const summary = group?.querySelector<HTMLElement>("summary");
      const next = nearby ?? (summary && visible(summary) ? summary : null);
      next?.focus({ preventScroll: true });
      return;
    }
    const target = row?.getClientRects().length
      ? row
      : queueRoot.current?.querySelector<HTMLElement>(
          "[data-first-practice=queue-refresh]:enabled, .processing-summary button",
        );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }, [items, reviewOpen]);
  const courseOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of courses) {
      map.set(c.courseId.toLowerCase(), c.name);
    }
    for (const item of items) {
      const key = item.courseId.toLowerCase();
      if (!map.has(key)) map.set(key, item.courseName);
    }
    return [...map.entries()]
      .map(([id, name]) => ({
        courseId:
          courses.find((c) => c.courseId.toLowerCase() === id)?.courseId ??
          items.find((i) => i.courseId.toLowerCase() === id)?.courseId ??
          id,
        name,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }, [courses, items]);
  const normalizedSearch = searchWords(searchQuery);
  const hasActiveFilters =
    filter !== "all" || courseFilter !== "all" || normalizedSearch.length > 0;
  const resetFilters = () => {
    searchInputRef.current?.focus();
    setFilter("all");
    setCourseFilter("all");
    setSearchQuery("");
  };
  const isCurrent = (item: UploadQueueItem) =>
    item.intakeId === currentIntakeId ||
    Boolean(archivedVersion && item.materialVersionId === archivedVersion);
  const scopedItems = items.filter((item) => {
    if (
      normalizedSearch.length &&
      !matchesWords(
        normalizedSearch,
        item.filename,
        queueCourseCaption(courses, item),
      )
    )
      return false;
    const matchesCourse =
      courseFilter === "all" ||
      item.courseId.toLowerCase() === courseFilter.toLowerCase();
    return matchesCourse;
  });
  const filtered = scopedItems.filter(
    (item) =>
      filter === "all" ||
      (filter === "active"
        ? active(item)
        : filter === "attention"
          ? attention(item)
          : filter === "archived"
            ? queueItemIsArchivedReady(item)
            : item.state === filter),
  );
  const visible = useMemo(() => {
    if (sortMode === "uploaded_desc") return filtered;
    const copy = [...filtered];
    if (sortMode === "updated_desc") {
      copy.sort(
        (a, b) =>
          (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
      );
    } else if (sortMode === "name_asc") {
      copy.sort((a, b) => a.filename.localeCompare(b.filename, "zh-CN"));
    }
    return copy;
  }, [filtered, sortMode]);
  const pendingTarget =
    localTarget ??
    background.entries.find(
      (entry) => currentIntakeId && entry.intakeId === currentIntakeId,
    );
  const pendingCard =
    pendingTarget &&
    !pendingTarget.acknowledged &&
    !pendingTarget.continuationPending &&
    !hasActiveFilters &&
    !error &&
    ["preparing", "uploading", "accepted"].includes(pendingTarget.phase) &&
    !items.some(isCurrent)
      ? pendingTarget
      : undefined;
  const linkedLocalIds = new Set(
    Array.from(linkedUploads)
      .filter(([, id]) => visible.some((item) => item.intakeId === id))
      .map(([local]) => local),
  );
  const remaining = visible.filter((item) => !isCurrent(item));
  const groups = [
    {
      id: "current",
      title: "本次上传",
      description: "先看这份资料的处理结果和下一步。",
      items: visible.filter(isCurrent),
    },
    {
      id: "attention",
      title: "需要你处理",
      description: "",
      items: remaining.filter((item) => attention(item)),
    },
    {
      id: "active",
      title: "正在后台整理",
      description: "可以离开本页，整理完成后再回来查看。",
      items: remaining.filter((item) => queueItemIsBackgroundWork(item)),
    },
    {
      id: "ready",
      title: "已保存到课程，可以继续学习",
      description: "查看课程资料，或进入练习页检查题目与生成选项。",
      items: remaining.filter((item) => queueItemIsArchivedReady(item)),
    },
    {
      id: "history",
      title: "已结束的处理记录",
      description: "取消与回收站记录仍保留，可查看恢复选项。",
      items: remaining.filter((item) =>
        ["deleted", "cancelled"].includes(item.state),
      ),
    },
  ];
  const resumingFiles = useRef(new Set<string>());
  const queuePageSize = 5;
  const pageScope = JSON.stringify([
    filter,
    courseFilter,
    searchQuery,
    sortMode,
  ]);
  const [groupPages, setGroupPages] = useRetainedState<{
    scope: string;
    pages: Record<string, number>;
  }>("ui:queue:pages", { scope: pageScope, pages: {} });
  const visibleGroups = groups
    .filter(
      (group) =>
        group.items.length > 0 || (group.id === "current" && pendingCard),
    )
    .map((group) => {
      const page = Math.min(
        Math.ceil(group.items.length / queuePageSize),
        groupPages.scope === pageScope ? (groupPages.pages[group.id] ?? 1) : 1,
      );
      return {
        ...group,
        page,
        rows: group.items.slice(
          (page - 1) * queuePageSize,
          page * queuePageSize,
        ),
      };
    });
  const summary = queueSummaryCounts(scopedItems);
  const activeCount =
    groups.find((group) => group.id === "active")?.items.length ?? 0;
  const runningCount = items.filter(isPolling).length;
  const batchTargets = visible.filter(
    (item) => item.state === "needs_review" && !item.generateExercises,
  );
  const [activeGroupOpen, setActiveGroupOpen] = useAutoExpandOnActive(
    activeCount,
    true,
    storedGroups.active,
    !!page,
  );
  // A new upload should not inherit the previous target's collapsed state.
  const targetKey = "current:" + (targetIntakeId || archivedVersion || "");
  const groupOpenOverrides: Record<string, boolean> = {
    ...storedGroups,
    current: storedGroups[targetKey] ?? true,
  };
  const allGroupsExpanded = visibleGroups.every((group) =>
    group.id === "active"
      ? activeGroupOpen
      : (groupOpenOverrides[group.id] ?? true),
  );
  const toggleAllGroups = () => {
    const nextOpen = !allGroupsExpanded;
    setActiveGroupOpen(nextOpen);
    const nextOverrides: Record<string, boolean> = { ...storedGroups };
    for (const group of visibleGroups) {
      nextOverrides[group.id === "current" ? targetKey : group.id] = nextOpen;
    }
    setGroupOpenOverrides(nextOverrides);
  };
  const emptyQueue = Boolean(
    page &&
    !items.length &&
    !page.nextCursor &&
    !background.entries.length &&
    !hasActiveFilters &&
    !currentIntakeId &&
    !archivedVersion &&
    !error,
  );
  // An unsuccessful refresh cannot establish that the queue is empty.
  // Keep any previously loaded rows and local uploads available.
  const unavailable = Boolean(error && !items.length && !page?.nextCursor);
  const commitBatch = (targets: UploadQueueItem[]) => {
    if (batchBusy || !targets.length) return;
    setBatchBusy(true);
    void (async () => {
      let confirmed = 0;
      for (const [index, entry] of targets.entries()) {
        if (!mounted.current || accountRef.current !== journalAccount) break;
        setBatchProgress(`正在保存到课程 ${index + 1}/${targets.length}…`);
        if (await confirmOriginal(entry)) confirmed++;
      }
      const remaining = targets.length - confirmed;
      setNotice(
        `本批已保存到课程 ${confirmed} / ${targets.length} 份。${remaining ? `另有 ${remaining} 份未确认，请核对处理状态。` : ""}`,
      );
    })().finally(() => {
      setBatchBusy(false);
      setBatchProgress("");
    });
  };
  const batchChanged = batchPreview?.some(
    (entry) =>
      !batchTargets.some(
        (item) =>
          item.intakeId === entry.intakeId &&
          item.courseId === entry.courseId &&
          item.updatedAt === entry.updatedAt,
      ),
  );
  const openBackground = (id: string, clickedEntry?: HTMLButtonElement) => {
    const item = page?.items.find((value) => value.intakeId === id);
    const entry =
      clickedEntry ??
      (document.activeElement instanceof HTMLButtonElement
        ? document.activeElement
        : reviewEntry.current);
    if (!entry) return;
    if (item?.state === "archived") {
      if (item.courseId && item.materialVersionId) {
        onCourses(item.courseId, item.materialVersionId);
      }
      return;
    }
    openReview(id, entry, item?.state !== "needs_review", false, null);
  };
  return (
    <section
      ref={queueRoot}
      className="processing-queue studio-flow-queue"
      aria-label="资料处理队列"
    >
      {batchPreview && (
        <StudioResponsiveSheet
          open
          title="核对本批保存"
          description="包含已读取资料中符合筛选条件的所有页。仅保存下列原件，不生成练习题或待办。每份资料独立确认。"
          onOpenChange={(open) => {
            if (!open) closePreview();
          }}
          bodyClassName="studio-flow-confirm"
          footer={
            <>
              <Button variant="outline" onClick={() => closePreview()}>
                取消
              </Button>
              <Button
                disabled={batchBusy || batchChanged || !canConfirm}
                onClick={() => {
                  closePreview();
                  commitBatch(batchPreview);
                }}
              >
                保存到课程 {batchPreview.length} 份
              </Button>
            </>
          }
        >
          {" "}
          <StudioLedger>
            {batchPreview.map((item) => (
              <StudioLedgerRow
                key={item.intakeId}
                title={item.filename}
                meta={queueCourseCaption(courses, item)}
              />
            ))}
          </StudioLedger>
          {batchChanged && (
            <p role="alert">待处理资料有变化，请取消并重新选择。</p>
          )}
        </StudioResponsiveSheet>
      )}
      {!emptyQueue && (
        <div className="processing-header-bar">
          {unavailable && (
            <p role="alert" className="processing-error">
              队列读取失败，暂时无法判断是否有资料。请重试。
            </p>
          )}
          {(page || pendingCard) && !unavailable && (
            <QueueSummaryTabs
              className="processing-summary studio-flow-counts"
              label="已读取的资料状态"
              value={filter}
              onValueChange={setFilter}
              items={[
                {
                  id: "all",
                  label: "全部",
                  count: scopedItems.length,
                  tone: "default",
                },
                {
                  id: "attention",
                  label: "需处理",
                  count: summary.attention,
                  tone: "amber",
                },
                {
                  id: "active",
                  label: "后台整理",
                  count: summary.background,
                  tone: "primary",
                },
                {
                  id: "archived",
                  label: "已保存到课程",
                  count: summary.archived,
                  tone: "teal",
                },
                {
                  id: "deleted",
                  label: "已删除",
                  count: scopedItems.filter((item) => item.state === "deleted")
                    .length,
                },
                {
                  id: "cancelled",
                  label: "已取消",
                  count: scopedItems.filter(
                    (item) => item.state === "cancelled",
                  ).length,
                },
              ]}
            />
          )}
          <div className="processing-toolbar-actions">
            {canConfirm && (batchBusy || batchTargets.length > 1) && (
              <Button
                type="button"
                {...actionPendingProps(batchBusy)}
                disabled={
                  batchBusy || items.some((item) => rowBusy[item.intakeId])
                }
                title={
                  batchBusy
                    ? "正在批量确认，请稍候"
                    : items.some((item) => rowBusy[item.intakeId])
                      ? "有资料正在处理，请稍后再批量确认"
                      : undefined
                }
                onClick={(event) => {
                  batchTrigger.current = event.currentTarget;
                  setBatchPreview(batchTargets);
                }}
              >
                <Archive size={15} aria-hidden="true" />
                <ActionPendingLabel
                  pending={batchBusy}
                  pendingLabel={batchProgress || "正在保存到课程…"}
                >
                  {`保存到课程 (${batchTargets.length})`}
                </ActionPendingLabel>
              </Button>
            )}
            {!unavailable && (
              <Button
                variant="ghost"
                className="queue-library"
                onClick={() => onCourses()}
              >
                <BookOpen size={15} aria-hidden="true" /> 课程资料
              </Button>
            )}
            <Button
              variant="outline"
              className="queue-reload"
              aria-label={busy ? "正在刷新…" : "刷新进度"}
              title={busy ? "正在读取队列，请稍候" : "刷新进度"}
              data-first-practice="queue-refresh"
              disabled={busy}
              {...actionPendingProps(busy, { spinner: "icon" })}
              onClick={() => {
                refreshRequested.current = true;
                setRefreshResult(null);
                void refresh();
              }}
            >
              <RefreshCw
                size={15}
                aria-hidden="true"
                className={busy ? "spin" : ""}
              />
              <span className="queue-refresh-caption">
                <ActionPendingLabel pending={busy} pendingLabel="正在刷新…">
                  刷新进度
                </ActionPendingLabel>
              </span>
            </Button>
            {!error && <ActionLive result={refreshResult} />}
          </div>
        </div>
      )}

      {!emptyQueue && (
        <QueueControlBar
          hidden={unavailable}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchInputRef={searchInputRef}
          courseFilter={courseFilter}
          onCourseFilterChange={setCourseFilter}
          courseOptions={courseOptions}
          sortMode={sortMode}
          onSortModeChange={setSortMode}
          hasActiveFilters={hasActiveFilters}
          onResetFilters={resetFilters}
          totalCount={items.length}
          visibleCount={visible.length}
          pendingUpload={!!pendingCard}
          hasRunningItems={hasRunningItems}
          runningCount={runningCount}
          showGroupToggle={visibleGroups.length > 1}
          allGroupsExpanded={allGroupsExpanded}
          onToggleAllGroups={toggleAllGroups}
        />
      )}
      {page &&
        hasActiveFilters &&
        items.some(isCurrent) &&
        !visible.some(isCurrent) && (
          <div className="studio-flow-retained" role="status">
            当前筛选隐藏了本次资料。
            <Button type="button" variant="ghost" onClick={resetFilters}>
              显示本次资料
            </Button>
          </div>
        )}
      <BackgroundUploadList
        excludeLocalIds={
          pendingCard
            ? new Set([...linkedLocalIds, pendingCard.localId])
            : linkedLocalIds
        }
        onOpen={openBackground}
        onReplace={(courseId) => onCourses(courseId)}
        serverIntakeIds={page?.items.map((item) => item.intakeId) ?? []}
        verifiedUploads={verifiedUploads}
      />

      <>
        {archivedVersion &&
          !items.some((item) => item.materialVersionId === archivedVersion) && (
            <section
              className="processing-next-card"
              aria-label="本次保存的下一步"
            >
              <p role="status">资料已保存到课程。</p>
              <ArchivedPracticeButton
                accountId={
                  principal.kind === "account" ? principal.accountId : ""
                }
                csrfToken={csrfToken}
                materialId={archivedVersion}
                inspect
                onPractice={onPractice}
              />
              <Button
                variant="outline"
                onClick={() => onCourses(archivedCourseId, archivedVersion)}
              >
                <ControlIcon icon={BookOpen} />
                查看这份课程资料
              </Button>
            </section>
          )}
        {currentIntakeId &&
          !busy &&
          !currentInBackground &&
          !items.some((item) => item.intakeId === currentIntakeId) && (
            <div className="processing-next-card">
              <p role="status">已读取的列表中没有这份上传，可单独查看状态。</p>
              <Button
                variant="outline"
                data-guide-upload-status={currentIntakeId}
                onClick={(event) =>
                  openReview(currentIntakeId, event.currentTarget, true, true)
                }
              >
                <ControlIcon icon={FileText} />
                查看本次上传
              </Button>
            </div>
          )}
        {error && !unavailable && (
          <p role="alert" className="processing-error">
            {error}
          </p>
        )}
        {notice && (
          <div className="processing-notice-banner" role="status">
            <span>{notice}</span>
            <button
              type="button"
              className="processing-notice-dismiss"
              aria-label="关闭提示"
              onClick={() => setNotice("")}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        )}
        {unavailable ? null : !page && !pendingCard ? (
          busy ? (
            <ContentLoading
              label="正在读取你的处理队列"
              layout="queue"
              rows={4}
              onRetry={() => void refresh()}
            />
          ) : (
            <p role="status" className="processing-empty">
              暂未读取到队列。请刷新进度重试。
            </p>
          )
        ) : !pendingCard &&
          !visible.length &&
          !hasActiveFilters &&
          (background.entries.some(
            (entry) =>
              !entry.acknowledged &&
              (entry.continuationPending ||
                !entry.intakeId ||
                !items.some((item) => item.intakeId === entry.intakeId)),
          ) ||
            background.confirmations.some(
              (entry) => entry.phase !== "confirmed",
            )) ? null : !pendingCard && !visible.length ? (
          <StudioEmptyState
            className="processing-empty"
            icon={<Clock3 size={24} />}
            kind={hasActiveFilters ? "no-match" : "first-time"}
            title={
              items.length || hasActiveFilters
                ? page?.nextCursor
                  ? `已读取的 ${items.length} 份资料中没有匹配项`
                  : "当前筛选条件下暂时没有资料"
                : background.entries.length
                  ? "上传完成后会在这里继续整理"
                  : "队列里还没有资料"
            }
            description={
              items.length || hasActiveFilters
                ? page?.nextCursor
                  ? "可继续读取较早的资料，或调整筛选条件。"
                  : "可以重置筛选或清空搜索关键词，查看全部资料的进度。"
                : "在课程页选择课程并上传，资料会自动进入处理队列。"
            }
            action={
              hasActiveFilters ? (
                <Button variant="outline" type="button" onClick={resetFilters}>
                  <FilterX size={16} aria-hidden="true" />
                  重置全部筛选
                </Button>
              ) : !items.length ? (
                <Button
                  variant="default"
                  type="button"
                  onClick={() => onCourses()}
                >
                  <BookOpen size={16} aria-hidden="true" />
                  前往课程页上传资料
                </Button>
              ) : null
            }
            secondaryAction={
              emptyQueue && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    title={busy ? "正在读取队列，请稍候" : "刷新进度"}
                    data-first-practice="queue-refresh"
                    {...actionPendingProps(busy)}
                    onClick={() => {
                      refreshRequested.current = true;
                      setRefreshResult(null);
                      void refresh();
                    }}
                  >
                    <RefreshCw size={15} aria-hidden="true" />
                    <ActionPendingLabel pending={busy} pendingLabel="正在刷新…">
                      刷新进度
                    </ActionPendingLabel>
                  </Button>
                  <ActionLive result={refreshResult} />
                </>
              )
            }
          />
        ) : (
          <div className="processing-groups" ref={tail}>
            {visibleGroups.map((group) => (
              <details
                key={group.id}
                className="processing-group"
                data-group={group.id}
                open={
                  group.id === "active"
                    ? activeGroupOpen
                    : (groupOpenOverrides[group.id] ?? true)
                }
                onToggle={(event) => {
                  const nextOpen = event.currentTarget.open;
                  if (group.id === "active") setActiveGroupOpen(nextOpen);
                  if (groupOpenOverrides[group.id] !== nextOpen)
                    setGroupOpenOverrides((prev) => ({
                      ...prev,
                      [group.id === "current" ? targetKey : group.id]: nextOpen,
                    }));
                }}
              >
                <DisclosureSummary
                  className="processing-group-heading"
                  onClick={(e) => reserveCollapse(e.currentTarget)}
                >
                  <h2>
                    {group.title} <span>{group.items.length || 1}</span>
                  </h2>
                </DisclosureSummary>
                {group.description && <p className="processing-group-copy">{group.description}</p>}
                <StudioLedger dense divided={false} className="processing-list">
                  {group.id === "current" && pendingCard && (
                    <QueueCardShell
                      className="processing-item processing-transfer"
                      highlighted
                      tone="active"
                      data-background-upload={pendingCard.localId}
                      data-guide-local-upload={pendingCard.localId}
                      data-upload-phase={pendingCard.phase}
                    >
                      <FileTypeEmblem
                        filename={pendingCard.filename}
                        size="md"
                        className="processing-file-icon"
                      />
                      <div className="processing-item-body">
                        <div className="processing-item-heading">
                          <h3>{pendingCard.filename}</h3>
                          <div className="processing-item-badges">
                            <strong className="processing-current-tag">
                              当前上传
                            </strong>
                            <StatusPill
                              tone="primary"
                              className="processing-state"
                            >
                              {pendingCard.phase === "accepted"
                                ? "已接收"
                                : pendingCard.phase === "preparing"
                                  ? "准备中"
                                  : "上传中"}
                            </StatusPill>
                          </div>
                        </div>
                        <p className="processing-course">
                          <span className="processing-course-badge">
                            <BookOpen size={12} aria-hidden="true" />
                            {courses.find(
                              (c) => c.courseId === pendingCard.courseId,
                            )?.name ?? "课程资料"}
                          </span>
                          {Math.max(
                            1,
                            Math.ceil(pendingCard.size / 1024),
                          ).toLocaleString()}{" "}
                          KB
                        </p>
                        <div className="transfer-status">
                          <span role="status">
                            {pendingCard.phase === "accepted" &&
                            !/\.(?:pdf|png|jpe?g)$/i.test(pendingCard.filename)
                              ? "已接收，等待同步"
                              : backgroundUploadMessage(pendingCard)}
                          </span>
                          {pendingCard.intakeId ? (
                            <Button
                              variant="outline"
                              data-guide-local-action
                              data-guide-upload-status={pendingCard.intakeId}
                              onClick={(event) =>
                                openBackground(
                                  pendingCard.intakeId!,
                                  event.currentTarget,
                                )
                              }
                            >
                              查看处理进度
                            </Button>
                          ) : (
                            <progress
                              className="processing-progress-bar"
                              aria-label="文件传输进度"
                            />
                          )}
                        </div>
                      </div>
                    </QueueCardShell>
                  )}
                  {group.rows.map((item) => {
                    const isCompactArchived =
                      item.state === "archived" &&
                      !(item.reviewRequired && item.generateExercises);
                    const currentRow = group.id === "current";
                    const compactRunning =
                      currentRow &&
                      (item.state === "queued" || item.state === "processing");
                    const cardTone =
                      item.state === "failed" || item.state === "unknown"
                        ? "danger"
                        : item.state === "needs_review" ||
                            item.state === "paused"
                          ? "attention"
                          : active(item)
                            ? "active"
                            : queueItemIsArchivedReady(item)
                              ? "ready"
                              : "neutral";
                    const rowLocked = Boolean(
                      rowBusy[item.intakeId] ||
                      cancelling[item.intakeId] ||
                      batchBusy,
                    );
                    const archived = item.state === "archived";
                    const draftToDelete =
                      item.state === "needs_review" &&
                      (item.reviewWarningCount !== undefined ||
                        (item.generateExercises && Boolean(item.reviewReasons?.length)));
                    const imageFailed = failedImageResult(item);
                    const quickMenuItems = [
                      ...((archived && !isCompactArchived) ||
                      item.state === "needs_review"
                        ? [
                            {
                              id: "open-course",
                              label:
                                archived && item.materialVersionId
                                  ? "前往课程资料"
                                  : "查看所属课程",
                              icon: <BookOpen size={14} aria-hidden="true" />,
                              disabled: rowLocked,
                              onSelect: () =>
                                onCourses(
                                  item.courseId,
                                  archived
                                    ? (item.materialVersionId ?? undefined)
                                    : undefined,
                                ),
                            },
                          ]
                        : []),
                      ...(archived && !isCompactArchived
                        ? [
                            {
                              id: "open-original",
                              label: "查看原件",
                              icon: <FileText size={14} aria-hidden="true" />,
                              disabled: rowLocked,
                              onSelect: () => void openOriginal(item),
                            },
                          ]
                        : []),
                      ...(item.errorCode
                        ? [
                            {
                              id: "copy-code",
                              label:
                                copiedCodeId === item.intakeId
                                  ? "已复制状态代码"
                                  : "复制状态代码",
                              icon:
                                copiedCodeId === item.intakeId ? (
                                  <Check size={14} aria-hidden="true" />
                                ) : (
                                  <Copy size={14} aria-hidden="true" />
                                ),
                              onSelect: () => void copyStateCode(item),
                            },
                          ]
                        : []),
                    ];
                    const fallback = item.errorCode !== "RECLAIMED" &&
                      item.errorCode !== "CANCELLED" &&
                      !visualRecognitionStopped(item) &&
                      item.state !== "unknown" &&
                      !item.recognitionProgress?.completed &&
                      ((item.parseProgress &&
                        ["failed", "paused"].includes(item.state)) ||
                        (item.state === "failed" && !item.parseProgress)) && (
                        <Button
                          type="button"
                          {...actionPendingProps(
                            rowBusy[item.intakeId] === "resume",
                          )}
                          disabled={rowLocked}
                          title={
                            rowBusy[item.intakeId]
                              ? "正在处理这条资料，请稍候"
                              : undefined
                          }
                          variant={imageFailed ? "outline" : "default"}
                          onClick={() => void continueParse(item)}
                        >
                          <ControlIcon icon={RefreshCw} />
                          <ActionPendingLabel
                            pending={rowBusy[item.intakeId] === "resume"}
                            pendingLabel={
                              imageFailed ? "正在提交识别请求…" : item.parseProgress
                                ? "正在继续读取…"
                                : "正在重新处理…"
                            }
                          >
                            {imageFailed ? "重新识别图片" : item.parseProgress ? "继续读取" : "重新处理"}
                          </ActionPendingLabel>
                        </Button>
                      );
                    return (
                      <QueueCardShell
                        key={item.intakeId}
                        tone={cardTone}
                        compact={isCompactArchived}
                        highlighted={item.intakeId === currentIntakeId}
                        className={
                          isCompactArchived
                            ? "processing-item processing-item-compact"
                            : "processing-item"
                        }
                        tabIndex={-1}
                        data-guide-intake={item.intakeId}
                        data-state={item.state}
                        data-concise={
                          compactRunning ||
                          (currentRow && isCompactArchived) ||
                          undefined
                        }
                      >
                        <FileTypeEmblem
                          filename={item.filename}
                          size={isCompactArchived ? "sm" : "md"}
                          className="processing-file-icon"
                        />
                        <div className="processing-item-body">
                          <div className="processing-item-heading">
                            <h3>{item.filename}</h3>
                            <div className="processing-item-badges">
                              {item.intakeId === currentIntakeId && (
                                <strong className="processing-current-tag">
                                  当前上传
                                </strong>
                              )}
                              <StatusPill
                                dot={
                                  !isPolling(item) &&
                                  (attention(item) ||
                                    queueItemIsArchivedReady(item))
                                }
                                tone={
                                  item.state === "failed" ||
                                  item.state === "unknown"
                                    ? "danger"
                                    : attention(item)
                                      ? "warning"
                                      : active(item)
                                        ? "primary"
                                        : queueItemIsArchivedReady(item)
                                          ? "success"
                                          : "neutral"
                                }
                                className="processing-state"
                              >
                                {isPolling(item) && (
                                  <RefreshCw
                                    className="spin"
                                    size={13}
                                    aria-hidden="true"
                                  />
                                )}
                                {imageFailed ? "图片已上传，AI 整理失败" : item.state === "failed" &&
                                item.errorCode === "RECLAIMED"
                                  ? "暂存已结束"
                                  : item.state === "archived"
                                    ? item.coverage?.textLayerEmptyPages
                                      ? `已保存到课程 · ${item.coverage.textLayerEmptyPages} 页未提取到文字`
                                      : "已保存到课程"
                                    : item.state === "needs_review" &&
                                        !item.generateExercises
                                      ? "可保存到课程"
                                      : item.state === "needs_review" &&
                                          item.reviewReasons?.length
                                        ? "待核对"
                                        : labels[item.state]}
                              </StatusPill>
                              {quickMenuItems.length > 0 && (
                                <StudioActionMenu
                                  size="sm"
                                  triggerLabel={`${item.filename} 更多快捷操作`}
                                  items={quickMenuItems}
                                />
                              )}
                            </div>
                          </div>
                          <p className="processing-course">
                            <span
                              className="processing-course-badge"
                              title={`关联课程：${queueCourseCaption(courses, item)}`}
                            >
                              <BookOpen size={12} aria-hidden="true" />
                              <span>
                                课程：{queueCourseCaption(courses, item)}
                              </span>
                            </span>
                            <span
                              className="processing-meta-sep"
                              aria-hidden="true"
                            >
                              ·
                            </span>
                            <time
                              dateTime={item.uploadedAt}
                              title={`${date(item.uploadedAt)} 上传`}
                            >
                              {relativeTimeLabel(item.uploadedAt)} 上传
                            </time>
                            {item.state === "archived" &&
                              queueArchivedQuestionNote(item) && (
                                <>
                                  <span
                                    className="processing-meta-sep"
                                    aria-hidden="true"
                                  >
                                    ·
                                  </span>
                                  <span>{queueArchivedQuestionNote(item)}</span>
                                </>
                              )}
                          </p>
                          {!compactRunning && (
                            <QueueProgressStrip item={item} />
                          )}
                          {item.recognitionProgress &&
                            ["failed", "unknown", "paused"].includes(
                              item.state,
                            ) && (
                              <p className="processing-item-note">
                                已完成 {item.recognitionProgress.completed}/
                                {item.recognitionProgress.total}{" "}
                                部分。{item.recognitionProgress.completed > 0 && "已保留识别结果。"}
                                {item.errorCode === "UNSAFE_OUTPUT" &&
                                  item.recognitionProgress.kind === "visual" &&
                                  "模型返回的内容未通过检查，重新读取原件无法修复此问题。"}
                              </p>
                            )}
                          {!compactRunning &&
                            !(
                              item.state === "archived" &&
                              !(item.reviewRequired && item.generateExercises)
                            ) &&
                            !(
                              item.state === "needs_review" &&
                              (item.reviewReasons?.length ||
                                !item.generateExercises)
                            ) && (
                              <p className="processing-item-note">
                                {item.state === "archived"
                                  ? (queueArchivedQuestionNote(item) ??
                                    "资料已保存到课程。")
                                  : item.state === "deleted"
                                    ? "此资料已移入回收站，关联练习题已隐藏，作答历史保留。可在 30 天内恢复。"
                                    : item.state === "cancelled"
                                      ? "已取消处理，不会自动整理或保存。"
                                      : ((active(item) &&
                                        item.visualProgress &&
                                        item.stage === "parse"
                                          ? "原件已保存，可离开本页，返回后会更新进度。"
                                          : queueActiveProgressNote(item)) ??
                                        (item.state === "processing"
                                          ? `正在${item.stage ? (item.generateExercises === false && item.stage !== "parse" ? "保存原件" : stages[item.stage]) : "处理资料"}，可以离开本页。`
                                          : item.state === "queued"
                                            ? "等待服务器处理，无需保持页面打开。"
                                            : item.state === "unknown"
                                              ? "还没查到处理结果。请稍后刷新进度，无需重复上传。"
                                              : item.state === "paused"
                                                ? "处理已暂停，文件仍在。请稍后刷新进度。"
                                                : item.state === "failed"
                                                  ? item.errorCode ===
                                                    "RECLAIMED"
                                                    ? "文件已过保留期，系统已停止处理，原件可能已删除。如需继续，请重新选择文件上传。"
                                                    : imageFailed
                                                      ? "原图还在，无需重新上传。再次识别会调用 AI，结果由你确认后再保存。"
                                                    : item.failureDiagnostic
                                                      ? describeIntakeFailure(
                                                          item.failureDiagnostic,
                                                          item.parseProgress,
                                                          item.visualProgress,
                                                        )
                                                      : item.errorCode ===
                                                          "PDF_PASSWORD_REQUIRED"
                                                        ? "PDF 需要密码才能读取。请先在本机解锁，再选择解锁后的文件上传。"
                                                        : item.errorCode ===
                                                            "UNSAFE_OUTPUT"
                                                          ? "文件已上传，但 AI 没能生成可用的整理结果。"
                                                          : "没能完成处理。请点击“查看处理状态”，检查已保留的内容。"
                                                  : "请查看处理结果。"))}
                              </p>
                            )}
                          {item.state === "needs_review" &&
                            !item.generateExercises && (
                              <p className="processing-item-note">
                                文件已上传。请确认课程，再点击“保存到课程”。
                              </p>
                            )}
                          {item.state === "needs_review" &&
                            item.generateExercises &&
                            Boolean(item.reviewReasons?.length) && (
                              <p className="processing-item-note">
                                {reviewSummary(item)}。
                              </p>
                            )}
                          {item.state === "needs_review" &&
                            item.failureDiagnostic && (
                              <p className="processing-item-note">
                                {describeIntakeFailure(
                                  item.failureDiagnostic,
                                  item.parseProgress,
                                  item.visualProgress,
                                )}
                              </p>
                            )}
                          {item.errorCode !== "RECLAIMED" &&
                            ["archived", "needs_review", "failed"].includes(
                              item.state,
                            ) &&
                            intakeCoverageMessage(
                              item.coverage,
                              item.generateExercises,
                            ) && (
                              <p className="processing-item-note">
                                {intakeCoverageMessage(
                                  item.coverage,
                                  item.generateExercises,
                                )}
                              </p>
                            )}
                          {cancelling[item.intakeId] && (
                            <p role="status">
                              正在移除这条记录，可以继续处理其他资料。
                            </p>
                          )}
                          {cancelErrors[item.intakeId] && (
                            <StudioCallout
                              tone="danger"
                              className="processing-item-callout"
                            >
                              {cancelErrors[item.intakeId]}
                            </StudioCallout>
                          )}
                          {!(
                            item.state === "archived" &&
                            !(item.reviewRequired && item.generateExercises)
                          ) && (
                            <div className="processing-item-actions">
                              {compactRunning && (
                                <QueueProgressStrip item={item} compact />
                              )}
                              {item.state === "needs_review" &&
                                !item.generateExercises &&
                                canConfirm && (
                                  <Button
                                    type="button"
                                    {...actionPendingProps(
                                      rowBusy[item.intakeId] === "archive",
                                    )}
                                    disabled={
                                      batchBusy ||
                                      Boolean(rowBusy[item.intakeId])
                                    }
                                    title={
                                      batchBusy
                                        ? "正在批量确认，请稍候"
                                        : rowBusy[item.intakeId]
                                          ? "正在处理这条资料，请稍候"
                                          : undefined
                                    }
                                    onClick={() => void confirmOriginal(item)}
                                  >
                                    <ControlIcon icon={Archive} />
                                    <ActionPendingLabel
                                      pending={
                                        rowBusy[item.intakeId] === "archive"
                                      }
                                      pendingLabel="正在保存到课程…"
                                    >
                                      保存到课程
                                    </ActionPendingLabel>
                                  </Button>
                                )}
                              {!imageFailed && item.recognitionProgress?.kind !== "visual" &&
                              (!item.parseProgress ||
                                item.recognitionProgress?.kind === "text" ||
                                item.stage === "recognize") &&
                              failedTextBatchRetryVisible(item) ? (
                                <FailedTextBatchRetryButton
                                  client={client}
                                  intakeId={item.intakeId}
                                  revision={item.updatedAt}
                                  disabled={rowLocked}
                                  fallback={
                                    fallback || (
                                      <span role="status">
                                        已完成的部分会保留。请查看处理状态，确认剩余内容。
                                      </span>
                                    )
                                  }
                                  onRefresh={() => void refresh()}
                                />
                              ) : (
                                fallback
                              )}
                              {[
                                "needs_review",
                                "failed",
                                "unknown",
                                "paused",
                              ].includes(item.state) &&
                                item.errorCode !== "RECLAIMED" && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    aria-haspopup="dialog"
                                    data-guide-review-open={item.intakeId}
                                    disabled={rowLocked}
                                    aria-expanded={
                                      reviewOpen && review === item.intakeId
                                    }
                                    aria-controls={
                                      review === item.intakeId
                                        ? reviewRegionId
                                        : undefined
                                    }
                                    onClick={(event) =>
                                      openReview(
                                        item.intakeId,
                                        event.currentTarget,
                                        item.state !== "needs_review",
                                      )
                                    }
                                  >
                                    <ControlIcon icon={FileText} />
                                    {item.state === "needs_review"
                                      ? item.generateExercises
                                        ? "查看结果"
                                        : "查看原件"
                                      : imageFailed ? "查看详情" : "查看处理状态"}
                                  </Button>
                                )}
                              {!background.entries.some(
                                (entry) =>
                                  entry.intakeId === item.intakeId &&
                                  entry.hasFile &&
                                  entry.continuationPending,
                              ) &&
                                queueNeedsClientVisualContinuation(item) &&
                                canCancel && (
                                  <ClientHandoff
                                    key={item.updatedAt}
                                    item={item}
                                    client={client}
                                  >
                                    <label className="background-upload-reselect">
                                      <FileUp size={16} aria-hidden="true" />
                                      <span>
                                        选择原文件「{item.filename}」继续
                                      </span>
                                      <input
                                        type="file"
                                        accept=".pdf"
                                        disabled={rowLocked}
                                        onChange={async (event) => {
                                          const file = event.target.files?.[0];
                                          event.target.value = "";
                                          if (
                                            !file ||
                                            rowLocked ||
                                            resumingFiles.current.has(
                                              item.intakeId,
                                            )
                                          )
                                            return;
                                          resumingFiles.current.add(
                                            item.intakeId,
                                          );
                                          const announce = (message: string) =>
                                            setCancelErrors((previous) => ({
                                              ...previous,
                                              [item.intakeId]: message,
                                            }));
                                          announce("");
                                          setNotice(
                                            "正在核对原件和已保存进度…",
                                          );
                                          try {
                                            try {
                                              await background.releaseQueuedVisual(
                                                item,
                                                file,
                                              );
                                              setNotice(
                                                "已核对原件，正在继续读取文字。",
                                              );
                                              void refresh();
                                            } catch (error) {
                                              // Only a fresh read of the same collecting revision permits
                                              // continuation. Never fall through on a lost acknowledgement.
                                              if (
                                                !(
                                                  error instanceof
                                                  IntakeClientError
                                                ) ||
                                                error.code !==
                                                  "REVISION_CONFLICT" ||
                                                error.reason
                                              )
                                                throw error;
                                              await background.continueQueuedVisual(
                                                item,
                                                file,
                                              );
                                              setNotice(
                                                `已核对原件，正在从第 ${item.visualProgress!.preparedPages + 1} 页继续。`,
                                              );
                                            }
                                          } catch (error) {
                                            setNotice("");
                                            announce(
                                              error instanceof
                                                IntakeClientError &&
                                                [
                                                  "INVALID_INPUT",
                                                  "SOURCE_UNAVAILABLE",
                                                ].includes(error.code)
                                                ? `请选择内容与「${item.filename}」一致的原文件。不会新建上传。`
                                                : "进度尚未确认，请刷新队列后再查看。没有新建上传。",
                                            );
                                          } finally {
                                            resumingFiles.current.delete(
                                              item.intakeId,
                                            );
                                          }
                                        }}
                                      />
                                    </label>
                                  </ClientHandoff>
                                )}
                              {item.state === "failed" &&
                                item.failureDiagnostic === "model_not_sent" &&
                                item.recognitionProgress?.kind !== "text" && (
                                  <VisualResumeButton
                                    key={item.updatedAt}
                                    client={client}
                                    intakeId={item.intakeId}
                                    revision={item.updatedAt}
                                    onRefresh={() => void refresh()}
                                  />
                                )}
                              {item.state === "archived" && (
                                <>
                                  <ArchivedPracticeButton
                                    accountId={
                                      principal.kind === "account"
                                        ? principal.accountId
                                        : ""
                                    }
                                    csrfToken={csrfToken}
                                    materialId={item.materialVersionId}
                                    inspect={
                                      item.intakeId === currentIntakeId ||
                                      item.materialVersionId === archivedVersion
                                    }
                                    revision={item.updatedAt}
                                    onPractice={onPractice}
                                  />
                                  <Button
                                    variant="outline"
                                    disabled={!item.materialVersionId}
                                    onClick={() =>
                                      // Open the course recorded for this archive.
                                      // The directory still widens if the saved
                                      // version belongs to another course.
                                      onCourses(
                                        item.courseId,
                                        item.materialVersionId ?? undefined,
                                      )
                                    }
                                  >
                                    <ControlIcon icon={BookOpen} />
                                    查看这份课程资料
                                  </Button>
                                </>
                              )}
                              {!item.materialVersionId &&
                                canCancel &&
                                !cancelAttempts[item.intakeId] &&
                                ["failed", "unknown", "paused"].includes(
                                  item.state,
                                ) && (
                                  <Button
                                    variant="outline"
                                    {...actionPendingProps(
                                      Boolean(cancelling[item.intakeId]),
                                    )}
                                    disabled={Boolean(
                                      cancelling[item.intakeId],
                                    )}
                                    title={
                                      cancelling[item.intakeId]
                                        ? "正在移除，请稍候"
                                        : undefined
                                    }
                                    onClick={() =>
                                      void cancel(
                                        item.intakeId,
                                        true,
                                        false,
                                        item,
                                      )
                                    }
                                  >
                                    <ControlIcon icon={Trash2} />
                                    <ActionPendingLabel
                                      pending={Boolean(
                                        cancelling[item.intakeId],
                                      )}
                                      pendingLabel="正在移除…"
                                    >
                                      移除上传记录
                                    </ActionPendingLabel>
                                  </Button>
                                )}
                              {!item.materialVersionId &&
                                canCancel &&
                                ([
                                  "queued",
                                  "processing",
                                  "paused",
                                  "needs_review",
                                ].includes(item.state) ||
                                  Boolean(cancelAttempts[item.intakeId])) && (
                                  <Button
                                    variant="outline"
                                    {...actionPendingProps(
                                      Boolean(cancelling[item.intakeId]),
                                    )}
                                    disabled={Boolean(
                                      cancelling[item.intakeId],
                                    )}
                                    title={
                                      cancelling[item.intakeId]
                                        ? "正在取消，请稍候"
                                        : undefined
                                    }
                                    onClick={() =>
                                      void cancel(
                                        item.intakeId,
                                        false,
                                        false,
                                        item,
                                      )
                                    }
                                  >
                                    <ControlIcon
                                      icon={
                                        cancelAttempts[item.intakeId]
                                          ? RefreshCw
                                          : draftToDelete ? Trash2 : X
                                      }
                                    />
                                    <ActionPendingLabel
                                      pending={Boolean(
                                        cancelling[item.intakeId],
                                      )}
                                      pendingLabel="正在移除…"
                                    >
                                      {cancelAttempts[item.intakeId]
                                        ? "核对或重试移除"
                                        : draftToDelete ? "删除草稿" : "取消处理"}
                                    </ActionPendingLabel>
                                  </Button>
                                )}
                            </div>
                          )}
                          {isCompactArchived && (
                            <div className="processing-compact-quick-actions">
                              <Button
                                variant="outline"
                                aria-label="查看这份课程资料"
                                disabled={!item.materialVersionId}
                                onClick={() =>
                                  onCourses(
                                    item.courseId,
                                    item.materialVersionId ?? undefined,
                                  )
                                }
                              >
                                <ControlIcon icon={BookOpen} />
                                {currentRow ? "查看资料" : "查看这份课程资料"}
                              </Button>
                              <Button
                                variant="ghost"
                                aria-label="查看原件"
                                onClick={() => void openOriginal(item)}
                              >
                                <ControlIcon icon={FileText} />
                                {currentRow ? "原件" : "查看原件"}
                              </Button>
                            </div>
                          )}
                          {item.state === "archived" &&
                            item.reviewRequired &&
                            item.generateExercises && (
                              <p className="processing-review-reminder">
                                可对照原件核对保存内容，不影响继续学习。
                              </p>
                            )}
                          <QueueItemDetails
                            initialOpen={detailsOpen.includes(item.intakeId)}
                            onToggle={(open) => {
                              if (detailsOpen.includes(item.intakeId) === open)
                                return;
                              setDetailsOpen((ids) =>
                                open
                                  ? [...ids, item.intakeId]
                                  : ids.filter((id) => id !== item.intakeId),
                              );
                            }}
                          >
                            <DisclosureSummary>
                              <span
                                className={
                                  currentRow ? "processing-sr-only" : undefined
                                }
                              >
                                {item.state === "archived"
                                  ? "保存详情与管理"
                                  : item.state === "deleted"
                                    ? "资料详情与恢复"
                                    : "处理详情"}
                              </span>
                              {currentRow && (
                                <span aria-hidden="true">详情</span>
                              )}
                            </DisclosureSummary>
                            {compactRunning && (
                              <>
                                <QueueProgressStrip item={item} />
                                <p className="processing-item-note">
                                  {queueActiveProgressNote(item) ??
                                    (item.state === "queued"
                                      ? "等待服务器处理，无需保持页面打开。"
                                      : "服务器正在处理，可以离开本页。")}
                                </p>
                              </>
                            )}
                            {item.state !== "archived" && (
                              <div className="processing-meta">
                                <span>
                                  {item.generateExercises ? (
                                    <>
                                      <Sparkles size={14} aria-hidden="true" />
                                      上传时已开启识别整理
                                    </>
                                  ) : (
                                    "上传时未选择生成练习题"
                                  )}
                                </span>
                                <time dateTime={item.uploadedAt}>
                                  {date(item.uploadedAt)} 上传
                                </time>
                              </div>
                            )}
                            {item.state === "needs_review" && (
                              <>
                                <p>
                                  {item.generateExercises
                                    ? "保存到课程会使用已有结果，无需重新识别。"
                                    : "未生成练习题。将把原件保存到提交时选择的课程。"}
                                </p>
                                <ReviewReasons reasons={visibleReasons(item)} />
                              </>
                            )}
                            {item.errorCode && (
                              <details>
                                <DisclosureSummary>
                                  查看技术详情
                                </DisclosureSummary>
                                <div className="processing-code-row">
                                  <small className="processing-code">
                                    状态代码：{item.errorCode}
                                    {queueFailedParseNote(item)
                                      ? `，${queueFailedParseNote(item)}`
                                      : ""}
                                  </small>
                                  <button
                                    type="button"
                                    className="processing-copy-code"
                                    onClick={() => void copyStateCode(item)}
                                  >
                                    {copiedCodeId === item.intakeId ? (
                                      <>
                                        <Check size={12} aria-hidden="true" />
                                        已复制
                                      </>
                                    ) : (
                                      <>
                                        <Copy size={12} aria-hidden="true" />
                                        复制代码
                                      </>
                                    )}
                                  </button>
                                </div>
                              </details>
                            )}
                            <div className="processing-item-actions">
                              {isCompactArchived && (
                                <>
                                  <ArchivedPracticeButton
                                    accountId={
                                      principal.kind === "account"
                                        ? principal.accountId
                                        : ""
                                    }
                                    csrfToken={csrfToken}
                                    materialId={item.materialVersionId}
                                    inspect={
                                      item.intakeId === currentIntakeId ||
                                      item.materialVersionId === archivedVersion
                                    }
                                    revision={item.updatedAt}
                                    onPractice={onPractice}
                                  />
                                </>
                              )}
                              {item.materialVersionId &&
                                ["archived", "deleted"].includes(
                                  item.state,
                                ) && (
                                  <Button
                                    variant="ghost"
                                    aria-expanded={
                                      managed?.intakeId === item.intakeId
                                    }
                                    onClick={() => {
                                      if (
                                        !lifecycleIds.current.size ||
                                        managed?.intakeId === item.intakeId ||
                                        window.confirm(
                                          "资料操作尚未核对。切换会离开本次操作，是否继续？",
                                        )
                                      )
                                        setManaged((current) =>
                                          current?.intakeId === item.intakeId
                                            ? null
                                            : item,
                                        );
                                    }}
                                  >
                                    <ControlIcon
                                      icon={
                                        item.state === "deleted"
                                          ? RotateCcw
                                          : Settings2
                                      }
                                    />
                                    {item.state === "deleted"
                                      ? "查看恢复选项"
                                      : "管理与删除资料"}
                                  </Button>
                                )}
                            </div>
                            {managed?.intakeId === item.intakeId &&
                              managed.materialVersionId && (
                                <section
                                  className="processing-review"
                                  aria-label="课程资料管理"
                                >
                                  <div className="processing-review-heading">
                                    <h2>{managed.filename}</h2>
                                    <Button
                                      variant="ghost"
                                      onClick={() => {
                                        if (
                                          !lifecycleIds.current.size ||
                                          window.confirm(
                                            "资料操作尚未核对，确认关闭管理？",
                                          )
                                        )
                                          setManaged(null);
                                      }}
                                    >
                                      <ControlIcon icon={X} />
                                      关闭管理
                                    </Button>
                                  </div>
                                  <MaterialLifecyclePanel
                                    compact
                                    principal={principal}
                                    csrfToken={csrfToken}
                                    materialVersionId={
                                      managed.materialVersionId
                                    }
                                    onProtectionChange={protectLifecycle}
                                    materialName={managed.filename}
                                    getWithdrawWarning={getWithdrawWarning}
                                    onBeforeWithdraw={onBeforeWithdraw}
                                    onReconciled={() => void refresh()}
                                    onChange={(change) => {
                                      invalidateReads();
                                      // Only project a confirmed receipt, never a request.
                                      setPage((current) =>
                                        current
                                          ? {
                                              ...current,
                                              items: current.items.map(
                                                (entry) =>
                                                  entry.materialVersionId ===
                                                  change.materialVersionId
                                                    ? {
                                                        ...entry,
                                                        state:
                                                          change.action ===
                                                          "withdraw"
                                                            ? ("deleted" as const)
                                                            : ("archived" as const),
                                                      }
                                                    : entry,
                                              ),
                                            }
                                          : current,
                                      );
                                      setManaged(null);
                                      onMaterialChange(change);
                                      onArchived();
                                      setNotice(
                                        change.action === "withdraw"
                                          ? "资料已移入回收站。"
                                          : "资料已恢复。",
                                      );
                                      void refresh();
                                    }}
                                  />
                                </section>
                              )}
                          </QueueItemDetails>
                        </div>
                      </QueueCardShell>
                    );
                  })}
                </StudioLedger>
                {group.items.length > queuePageSize && (
                  <ListPagination
                    label={group.title + "翻页"}
                    total={group.items.length}
                    pageSize={queuePageSize}
                    page={group.page}
                    onPage={(page) => {
                      setGroupPages((current) => ({
                        scope: pageScope,
                        pages: {
                          ...(current.scope === pageScope ? current.pages : {}),
                          [group.id]: page,
                        },
                      }));
                      requestAnimationFrame(() => {
                        const heading =
                          queueRoot.current?.querySelector<HTMLElement>(
                            `[data-group="${group.id}"] summary`,
                          );
                        heading?.focus({ preventScroll: true });
                        heading?.scrollIntoView({ block: "start" });
                      });
                    }}
                  />
                )}
              </details>
            ))}
          </div>
        )}
        {page?.nextCursor && (
          <div className="processing-more">
            {normalizedSearch.length > 0 && visible.length > 0 && (
              <p>目前仅搜索了已读取的 {items.length} 份资料。</p>
            )}
            {moreState === "error" && (
              <p role="alert" className="processing-error">
                较早的资料读取失败，已读取的资料和筛选条件仍保留。
              </p>
            )}
            <Button
              variant="outline"
              disabled={busy}
              {...actionPendingProps(moreState === "loading", {
                spinner: "icon",
              })}
              onClick={() => void refresh(page.nextCursor!)}
            >
              <RefreshCw
                size={15}
                aria-hidden="true"
                className={moreState === "loading" ? "spin" : ""}
              />
              <ActionPendingLabel
                pending={moreState === "loading"}
                pendingLabel="正在读取更多资料…"
              >
                {moreState === "error" ? "重试读取更多资料" : "读取更多资料"}
              </ActionPendingLabel>
            </Button>
          </div>
        )}
      </>
      {review && (
        <dialog
          id={reviewRegionId}
          ref={reviewDialog}
          className="practice-upload-card processing-review-dialog"
          data-guide-review-intake={review}
          aria-labelledby={reviewTitleId}
          aria-describedby={reviewDescriptionId}
          onCancel={(event) => {
            event.preventDefault();
            closeReview();
          }}
          onClose={() => {
            // A previous native close event can arrive after reopening.
            if (!reviewDialog.current?.open) setReviewOpen(false);
          }}
        >
          <header className="practice-upload-card-heading processing-review-dialog-heading">
            <div>
              <h2 id={reviewTitleId} ref={reviewHeading} tabIndex={-1}>
                {background.getConfirmation(review)?.phase === "unknown"
                  ? "保存结果待确认"
                  : reviewState === "committed"
                    ? "已保存的资料"
                    : ["staged", "validating", "parsing"].includes(
                          reviewState ?? "",
                        ) ||
                        (reviewRecovery.only &&
                          reviewState !== "awaiting_confirmation")
                      ? "处理进度"
                      : "核对资料"}
              </h2>
              <p id={reviewDescriptionId}>
                {items.find((item) => item.intakeId === review)?.filename ??
                  background.getConfirmation(review)?.filename ??
                  background.entries.find((entry) => entry.intakeId === review)
                    ?.filename ??
                  "已上传资料"}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              aria-label="关闭核对"
              onClick={closeReview}
            >
              <X size={20} aria-hidden="true" />
            </Button>
          </header>
          <div className="processing-review-body">
            <IntakePanel
              key={review}
              compactReview
              onRecordState={setReviewState}
              actionsContainer={reviewActions}
              principal={principal}
              csrfToken={csrfToken}
              exactCourses={courses}
              intakeId={review}
              storedSummary={
                items.find((item) => item.intakeId === review)
                  ? {
                      accountId:
                        principal.kind === "account" ? principal.accountId : "",
                      ...items.find((item) => item.intakeId === review)!,
                    }
                  : undefined
              }
              readStoredStatus={() => {
                const cached = reviewSnapshots.current;
                const value =
                  cached.scope === reviewCacheScope
                    ? cached.values.get(review)
                    : undefined;
                return value
                  ? {
                      accountId:
                        principal.kind === "account" ? principal.accountId : "",
                      value,
                    }
                  : undefined;
              }}
              retainedSession={
                background.getConfirmation(review)?.session
                  ? {
                      accountId:
                        principal.kind === "account" ? principal.accountId : "",
                      value: background.getConfirmation(review)!.session!,
                    }
                  : undefined
              }
              onStoredStatus={(value) => {
                if (value.intakeId !== review) return;
                background.acknowledge([value.intakeId]);
                if (reviewSnapshots.current.scope !== reviewCacheScope)
                  reviewSnapshots.current = {
                    scope: reviewCacheScope,
                    values: new Map(),
                  };
                const values = reviewSnapshots.current.values;
                values.set(review, value);
                if (values.size > 20)
                  values.delete(values.keys().next().value!);
              }}
              onRemove={
                canCancel &&
                items.some(
                  (item) =>
                    item.intakeId === review &&
                    !item.materialVersionId &&
                    ["failed", "unknown", "paused"].includes(item.state),
                )
                  ? () => void cancel(review, true)
                  : undefined
              }
              client={client}
              recoveryOnly={reviewRecovery.only}
              preserveExistingDraft={reviewRecovery.preserveDraft}
              reviewCourseId={
                items.find((item) => item.intakeId === review)?.courseId
              }
              onDismiss={closeReview}
              onPractice={(id) => {
                closeReview();
                onPractice(id);
              }}
              onMaterial={(id, courseId) => {
                closeReview();
                onCourses(
                  courseId ??
                    items.find((item) => item.intakeId === review)?.courseId,
                  id,
                );
              }}
              onStatusChanged={() => {
                void refresh();
              }}
              onProtectionChange={protectReview}
              onCommitted={(receipt) => {
                setArchivedVersion(receipt.materialVersionId);
                setArchivedCourseId(
                  items.find((item) => item.intakeId === review)?.courseId,
                );
                protectReview(false);
                setReviewOpen(false);
                setReview(null);
                applyArchive(review, receipt.materialVersionId);
                setNotice("已保存到课程，可打开课程资料继续学习。");
              }}
            />
          </div>
          <footer className="processing-review-footer">
            <div ref={setReviewActions} />
          </footer>
        </dialog>
      )}
    </section>
  );
}

// Read only the current result's actual questions. Upload intent alone is not
// proof that a question set exists; this navigation never generates or opens a session.
