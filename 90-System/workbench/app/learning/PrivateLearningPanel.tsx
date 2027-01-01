"use client";
import { AnswerContext } from "./AnswerContext";
import {
  StudioLedger,
  StatusPill,
  StudioFilterBar,
} from "@/components/ui/studio";
import { ChoiceBar } from "../../components/studio/workspace";
import { matchesWords, searchWords } from "../../lib/catalog-search";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { ModelProviderName } from "../../components/model-provider-name";
import { useFirstPracticeEvidence } from "../account/first-practice-state";
import { reconcileRead } from "../../lib/read-reconciliation";
import { deviceReadEpoch } from "../../lib/device-result-cache";
import { PracticeAnswerHistory } from "./PracticeAnswerHistory";
import { StudyText } from "../../components/StudyText";
import { ContentLoading } from "../../components/content-loading";
import { Button } from "../../components/ui/button";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { ActionPendingLabel } from "../../components/action-control";
import { ControlIcon } from "../../components/control-icon";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ClipboardCheck,
  Eye,
  FileText,
  FolderSearch,
  History,
  Layers,
  ListChecks,
  ListOrdered,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ScanSearch,
  Send,
  Sparkles,
  SquareStop,
  Undo2,
  Wallet,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { actionPendingProps } from "../../lib/action-feedback";
import { useStartReview } from "./useStartReview";
import {
  uuid,
  type InitialQuestionSet,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  archiveBlockedByGrade,
  learningArchiveBlockedMessage,
  sameAnswersAsUncertainJob,
  type LearningSession,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import { gradableAnswers } from "../../lib/learning/completion";
import { SavedChoiceNext } from "./ReviewSchedule";
import { RecallAnswerPage } from "./RecallAnswerPage";
import "./practice-picker.css";
import { resolvePracticeTheme } from "../../lib/learning/practice-theme";
import { LearningProgressStatus } from "./LearningProgressStatus";
import type { RecallMode, Task } from "../../lib/workbench-types";
import { LeavePromptCoordinator } from "../../lib/leave-prompt.mjs";
import type { InitialQuestionReader } from "../../lib/materials/initial-question-read";
import { useTemporaryLearningQuota } from "../../hooks/use-temporary-learning-quota";
import {
  canUsePrivateLearning,
  LearningClientError,
  LearningIdentityMismatchError,
  ConfirmedUnsentGrade,
  createLearningClient,
  LearningMutationQueue,
  type LearningHistory,
  type LearningMutationInput,
  type LearningRoute,
  type PracticeRemaining,
} from "../../lib/learning/client";
import { useRetainedState } from "../../hooks/use-retained-state";
import {
  SavedPracticeDialog,
  privatePracticeBlocked,
} from "./SavedPracticeDialog";
import {
  GRADING_REPORT_CACHE_KEY,
  gradingReport,
  rememberGradingReport,
  type GradingReportCache,
} from "../../lib/learning/report";
import "./learning-records.css";
import { learningContinuation } from "../../lib/learning/continuation";
import {
  learningAnswerCounts,
  followupStateLabel,
  learningHistoryStatus,
  learningHistoryStatusLabels,
  pendingGradeLabel,
} from "../../lib/learning/history-status";
import { PracticeArchiveAction } from "./PracticeArchiveAction";
import { usePracticeArchive } from "./practice-archive";
import { invalidatePrivateReads } from "../../lib/device-result-cache";
import { privateWriteCoordinator } from "../../lib/private-write-coordinator";
import {
  diagnosticQuestions,
  quickQuestionSelection,
} from "../../lib/learning/quick-question-selection";

type Props = {
  principal: TrustedPrincipal;
  csrfToken: string;
  materialVersionId?: string;
  ownerIdentity?: string;
  historyMaterialVersionId?: string;
  drillHistory?: boolean;
  initialRevision?: number;
  initialQuestionReader?: InitialQuestionReader;
  preparationManaged?: boolean;
  withdrawnMaterialVersionId?: string;
  mode: "disabled" | "synthetic" | "approved_live";
  presentation?: "inline" | "practice" | "history";
  pentry?: string;
  practiceSessionId?: string;
  practiceRequestId?: number;
  reviewStartBasis?: FollowupBasis;
  onNextReview?: (basis: FollowupBasis) => void;
  suspended?: boolean;
  atRecallRoot?: boolean;
  onStartPractice?: () => void;
  onPrepareReview?: () => boolean;
  onContinue?: (sessionId: string, mode?: RecallMode) => void;
  onViewReport?: (sessionId: string, operationId?: string) => void;
  onFollowup?: (basis: FollowupBasis) => void;
  onSessionOpen?: (sessionId: string) => void;
  onSessionReady?: (sessionId: string, materialVersionId: string) => void;
  onSessionClose?: () => boolean | void;
  tasks?: Task[];
  onReviewTaskChanged?: () => void;
  onProtectionChange?: (value: boolean, content?: string) => void;
  onPrepareQuestions?: () => void;
  onMaterial?: (materialVersionId: string) => void;
  onUnderstandingRecord?: (sessionId: string) => void;
};
type LearningScope = {
  controller: AbortController;
  client: ReturnType<typeof createLearningClient>;
  queue: LearningMutationQueue;
  historyRead: number;
};
type OlderRecords = {
  anchor: string;
  rows: LearningHistory;
  cursor: { updatedAt: string; sessionId: string };
  exhausted: boolean;
  pages: number;
};
// Only a small page count may survive a full reload. The rows and cursors
// stay in the verified document's memory, never in device preferences.
const maxRestoredPages = 5;
export function PrivateLearningPanel(props: Props) {
  if (
    !canUsePrivateLearning(props.principal) ||
    props.principal.kind !== "account" ||
    !props.csrfToken
  )
    return null;
  return (
    <BoundPrivateLearningPanel
      key={JSON.stringify([
        props.principal,
        props.csrfToken,
        props.ownerIdentity ?? props.materialVersionId,
      ])}
      {...props}
      accountId={props.principal.accountId}
    />
  );
}
function BoundPrivateLearningPanel({
  accountId,
  principal,
  csrfToken,
  materialVersionId,
  ownerIdentity,
  historyMaterialVersionId,
  initialRevision = 0,
  initialQuestionReader,
  preparationManaged = false,
  withdrawnMaterialVersionId,
  mode,
  presentation = "inline",
  drillHistory = false,
  pentry,
  practiceSessionId,
  practiceRequestId = 0,
  reviewStartBasis,
  onNextReview,
  suspended = false,
  atRecallRoot = false,
  onStartPractice,
  onPrepareReview,
  onContinue,
  onViewReport,
  onFollowup,
  onSessionOpen,
  onSessionReady,
  onSessionClose,
  tasks,
  onReviewTaskChanged,
  onProtectionChange,
  onPrepareQuestions,
  onMaterial,
  onUnderstandingRecord,
}: Props & { accountId: string }) {
  const archives = usePracticeArchive(accountId, csrfToken);
  const operationIdentity = ownerIdentity ?? materialVersionId;
  const [, setReportCache] = useRetainedState<GradingReportCache>(
    GRADING_REPORT_CACHE_KEY,
    {},
  );
  const viewReport = (
    sessionId: string,
    value?: LearningSession,
    operationId?: string,
  ) => {
    if (
      value?.sessionId === sessionId &&
      (operationId || value.answers.some((answer) => answer.grade))
    )
      setReportCache((cache) =>
        rememberGradingReport(cache, gradingReport(value)),
      );
    onViewReport?.(sessionId, operationId);
  };
  const pendingSessionNavigation = useRef<{
    sessionId: string;
    requestId: number;
    materialVersionId?: string;
  } | null>(null);
  // A read may finish after the learner has moved elsewhere. The click that
  // starts a read is intentional; only later interactions cancel its focus.
  const interactedSincePracticeRequest = useRef(false);
  useLayoutEffect(() => {
    const markInteraction = () => {
      interactedSincePracticeRequest.current = true;
    };
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
      window.addEventListener(event, markInteraction, {
        capture: true,
        passive: true,
      });
    return () => {
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
        window.removeEventListener(event, markInteraction, true);
    };
  }, []);
  const visiblePractice = useRef(presentation !== "history" && !suspended);
  useEffect(() => {
    visiblePractice.current = presentation !== "history" && !suspended;
  }, [presentation, suspended]);
  const scopeRef = useRef<LearningScope | null>(null);
  const inProgress = useRef(false);
  const reviewTaskPending = useRef(false);
  const statusRead = useRef<string | null>(null);
  const [operationRoute, setOperationRoute] = useState<LearningRoute | null>(
    null,
  );
  const preserveOperationDraft = useRef(false);
  const requestedSession = useRef<string | null>(null);
  const previousSessionTarget = useRef(practiceSessionId);
  const leavePrompts = useRef(new LeavePromptCoordinator());
  const [historyCard, setHistoryCard] = useState<
    LearningHistory[number] | null
  >(null);
  const cardEntry = useRef<HTMLButtonElement | null>(null);
  const [showDeleted, setShowDeleted] = useRetainedState(
    "ui:learning:deleted",
    false,
  );
  useEffect(() => {
    const conceal = () => {
      if (privatePracticeBlocked()) setHistoryCard(null);
    };
    const observer = new MutationObserver(conceal);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        "data-workbench-revalidating",
        "data-workbench-session-hidden",
        "data-workbench-maintenance",
      ],
    });
    return () => {
      observer.disconnect();
    };
  }, []);
  // A confirmed empty array is a valid cached result, distinct from no read.
  const [unread] = useState<LearningHistory>(() => []);
  const [history, setHistory, beginHistoryRead] =
    useRetainedState<LearningHistory>("learning:history", unread);
  const historyOnly = presentation === "history";
  const tail = history.at(-1);
  // An unchanged first-page cursor can be revalidated without dropping the
  // reader's earlier pages. Writes or a shifted boundary need new reads.
  const anchor = JSON.stringify([
    accountId,
    deviceReadEpoch(accountId),
    tail?.updatedAt,
    tail?.sessionId,
  ]);
  const [retainedOlder, setRetainedOlder, beginOlderRead] =
    useRetainedState<OlderRecords | null>(
      historyOnly ? "learning:history:older" : "learning:history:inline-older",
      null,
    );
  const [savedDepth, setSavedDepth] = useRetainedState("ui:records:depth", 0);
  const depth =
    historyOnly && Number.isSafeInteger(savedDepth) && savedDepth > 0
      ? Math.min(savedDepth, maxRestoredPages)
      : 0;
  const older =
    history.length === 50 && retainedOlder?.anchor === anchor
      ? retainedOlder
      : null;
  const olderExhausted = !!older?.exhausted;
  const pages = older?.pages ?? 0;
  const restoring = history.length === 50 && !olderExhausted && pages < depth;
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState("");
  const olderRequest = useRef<AbortController | null>(null);
  const historyBaseRef = useRef(anchor);
  useLayoutEffect(() => {
    historyBaseRef.current = anchor;
    return () => {
      olderRequest.current?.abort();
      olderRequest.current = null;
    };
  }, [anchor]);
  const [historyIdentity, setHistoryIdentity] = useState({
    anchor,
    history,
  });
  const [checkedFollowups, setCheckedFollowups] = useState(
    () => new Map<LearningHistory[number], number>(),
  );
  if (
    historyIdentity.anchor !== anchor ||
    historyIdentity.history !== history
  ) {
    setHistoryIdentity({ anchor, history });
    setCheckedFollowups(new Map());
    if (historyIdentity.anchor !== anchor) {
      setOlderLoading(false);
      setOlderError("");
    }
  }
  const loadOlderHistory = async () => {
    const scope = scopeRef.current;
    if (!scope || olderRequest.current || olderLoading || olderExhausted)
      return;
    const last = older?.cursor ?? tail;
    if (!last) return;
    const commit = beginOlderRead();
    const controller = new AbortController();
    olderRequest.current = controller;
    setOlderLoading(true);
    setOlderError("");
    try {
      const rows = await scope.client.history(
        false,
        {
          updatedAt: last.updatedAt,
          sessionId: last.sessionId,
        },
        controller.signal,
        presentation === "history",
      );
      if (
        controller.signal.aborted ||
        scope.controller.signal.aborted ||
        historyBaseRef.current !== anchor
      )
        return;
      const previous = older?.rows ?? [];
      const known = new Set(
        [...history, ...previous].map((entry) => entry.sessionId),
      );
      const end = rows.at(-1) ?? last;
      const exhausted = rows.length < 50;
      const count = pages + (rows.length ? 1 : 0);
      if (
        commit({
          anchor,
          rows: [
            ...previous,
            ...rows.filter((entry) => !known.has(entry.sessionId)),
          ],
          cursor: { updatedAt: end.updatedAt, sessionId: end.sessionId },
          exhausted,
          pages: count,
        }) &&
        historyOnly
      )
        setSavedDepth(
          Math.min(
            maxRestoredPages,
            exhausted ? count : Math.max(depth, count),
          ),
        );
    } catch {
      if (
        !controller.signal.aborted &&
        !scope.controller.signal.aborted &&
        historyBaseRef.current === anchor
      )
        setOlderError("较早记录读取失败，请重试。已显示的记录仍保留。");
    } finally {
      if (olderRequest.current === controller) {
        olderRequest.current = null;
        if (!scope.controller.signal.aborted) setOlderLoading(false);
      }
    }
  };
  const [historyState, setHistoryState] = useState<
    "loading" | "ready" | "failed" | "idle"
  >("loading");
  const restorePage = useEffectEvent(loadOlderHistory);
  useEffect(() => {
    if (
      !restoring ||
      historyState !== "ready" ||
      suspended ||
      olderError ||
      olderLoading
    )
      return;
    // Paint each confirmed page and let navigation cancel the next read.
    const frame = requestAnimationFrame(() => void restorePage());
    return () => cancelAnimationFrame(frame);
  }, [
    restoring,
    historyState,
    suspended,
    olderError,
    olderLoading,
    pages,
    anchor,
  ]);
  const [initialState, setInitialState] = useState<
    "loading" | "ready" | "failed"
  >("loading");
  const [initialRetry, setInitialRetry] = useState(0);
  const [initial, setInitial] = useState<InitialQuestionSet | null>(null);
  const checkRequest =
    pentry === "initial" &&
    presentation === "practice" &&
    !suspended &&
    !practiceSessionId &&
    !reviewStartBasis
      ? practiceRequestId
      : null;
  const [covered, setCovered] = useState<ReadonlySet<string> | null>(null);
  const [readingCoverage, setReadingCoverage] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const selectionSource = useRef("");
  const quickRound = useRef(0);
  const customQuestions = useRef<HTMLDivElement>(null);
  const questionList = useRef<HTMLDetailsElement>(null);
  const startControl = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (
      !initial?.setId ||
      suspended ||
      presentation !== "practice" ||
      practiceSessionId
    )
      return;
    const frame = requestAnimationFrame(() => {
      if (
        interactedSincePracticeRequest.current ||
        !window.matchMedia("(max-width: 768px)").matches
      )
        return;
      startControl.current?.scrollIntoView({
        block: "nearest",
        behavior: "instant",
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [initial?.setId, suspended, presentation, practiceSessionId]);
  const [session, setSession] = useState<LearningSession | null>(null);
  const theme = resolvePracticeTheme({
    pentry,
    reviewStartBasis,
    session,
  });
  const [sessionRead, setSessionRead] = useState<{
    sessionId: string;
    state: "loading" | "ready" | "failed" | "unavailable";
  } | null>(null);
  useFirstPracticeEvidence(
    presentation === "practice" ? accountId : "",
    "practiceRead",
    {
      sessionId: practiceSessionId ?? "",
      ...(session && session.sessionId === practiceSessionId
        ? { revision: session.revision }
        : {}),
      state:
        sessionRead && sessionRead.sessionId === practiceSessionId
          ? sessionRead.state
          : session && session.sessionId === practiceSessionId
            ? "ready"
            : "loading",
    },
  );
  const [focused, setFocused] = useState(false);
  const [historyFeedbackSessionId, setHistoryFeedbackSessionId] = useState<
    string | null
  >(null);
  const [focusDraft, setFocusDraft] = useState("");
  const onFocusDraftChange = useCallback(
    (content: string) => setFocusDraft(content),
    [],
  );
  const [questionId, setQuestionId] = useState("");
  const [answer, setAnswer] = useState("");
  const startedReview = useRef("");
  const {
    startReview,
    busy: reviewOpening,
    error: startReviewError,
  } = useStartReview({
    accountId,
    csrfToken,
    onOpen: (sessionId) => onSessionOpen?.(sessionId),
  });
  useEffect(() => {
    if (
      !reviewStartBasis ||
      practiceSessionId ||
      suspended ||
      presentation !== "practice"
    )
      return;
    const key = `${practiceRequestId}:${reviewStartBasis.sessionId}:${reviewStartBasis.answerId}`;
    if (startedReview.current === key) return;
    startedReview.current = key;
    void startReview(reviewStartBasis.sessionId, reviewStartBasis.answerId);
  }, [
    practiceRequestId,
    practiceSessionId,
    presentation,
    reviewStartBasis,
    suspended,
  ]);
  const openingReview =
    Boolean(reviewStartBasis) &&
    presentation === "practice" &&
    !practiceSessionId;
  const savedRound = presentation === "practice" && Boolean(practiceSessionId);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const [pending, setPending] = useState(false);
  const [gradeOperationId, setGradeOperationId] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [followupRead, setFollowupRead] = useState<{
    id: string;
    message?: string;
  }>();
  const [historyError, setHistoryError] = useState("");
  const [notice, setNotice] = useState("");
  const resumeReadNeeded = useRef(false);
  const resumeInFlight = useRef(false);
  const [blockedGrade, setBlockedGrade] = useState("");
  const denied = (failure: unknown) =>
    failure instanceof LearningIdentityMismatchError ||
    (failure instanceof LearningClientError &&
      [
        "AUTH_REQUIRED",
        "FORBIDDEN",
        "NOT_FOUND",
        "SOURCE_UNAVAILABLE",
      ].includes(failure.code)) ||
    (failure instanceof Error && failure.name === "PrivateReadScopeError");
  const [resumeReading, setResumeReading] = useState(false);
  const [resumeReadFailed, setResumeReadFailed] = useState("");
  const [resumeRetry, setResumeRetry] = useState(0);
  const [remaining, setRemaining] = useState<PracticeRemaining | null>(null);
  const [remainingReadAt, setRemainingReadAt] = useState<string | null>(null);
  const recordRemaining = (value: PracticeRemaining | null) => {
    setRemaining(value);
    setRemainingReadAt(value ? new Date().toISOString() : null);
  };
  const temporaryQuota = useTemporaryLearningQuota(
    remaining?.temporaryUnlimitedUntil,
  );
  useEffect(() => {
    onProtectionChange?.(
      Boolean(answer || focusDraft || writing || pending),
      focusDraft || answer || (pending ? "pending" : writing ? "writing" : ""),
    );
  }, [answer, focusDraft, writing, pending, onProtectionChange]);
  useEffect(() => () => onProtectionChange?.(false), [onProtectionChange]);
  const allowReplacement = () => {
    if (!answer) return true;
    leavePrompts.current.set("answer", true, [
      { id: `${session?.sessionId}:${questionId}`, content: answer },
    ]);
    const allowed = leavePrompts.current.request({
      sources: ["answer"],
      destructive: true,
      message: "当前作答尚未保存，继续会丢弃这份输入。是否继续？",
      confirm: (message: string) => window.confirm(message),
    });
    if (!allowed)
      setNotice("已保留当前作答。请先保存，或修改内容后再决定是否切换。");
    return allowed;
  };
  useEffect(() => {
    // A fresh scope for each effect setup also supports React StrictMode's
    // setup/cleanup/setup cycle; every old callback retains its aborted signal.
    const controller = new AbortController();
    const signal = controller.signal;
    const client = createLearningClient({
      accountId,
      csrfToken,
      signal,
      onRemaining: (value) => {
        if (!signal.aborted) recordRemaining(value);
      },
    });
    const scope = {
      controller,
      client,
      queue: new LearningMutationQueue(client),
      historyRead: 0,
    };
    scopeRef.current = scope;
    return () => {
      controller.abort();
      if (scopeRef.current === scope) scopeRef.current = null;
    };
  }, [accountId, csrfToken, operationIdentity]);
  useEffect(() => {
    const scope = scopeRef.current;
    // Opening an existing round reads its own session and immediately
    // invalidates list reads. Wait until the learner needs the picker again.
    if (!scope || suspended || savedRound) return;
    const { signal } = scope.controller;
    const historyRead = ++scope.historyRead;
    const completed = archives.completed();
    void reconcileRead(
      beginHistoryRead,
      () =>
        scope.client.history(
          false,
          undefined,
          undefined,
          presentation === "history",
        ),
      () => !signal.aborted && historyRead === scope.historyRead,
    )
      .then((rows) => {
        if (!signal.aborted && historyRead === scope.historyRead) {
          archives.acceptHistory(rows, completed);
          setHistoryState("ready");
        }
      })
      .catch(() => {
        if (!signal.aborted && historyRead === scope.historyRead) {
          setHistoryError(
            "练习记录读取失败，已保存的练习仍会保留。请重试读取。",
          );
          setHistoryState("failed");
        }
      });
  }, [
    accountId,
    csrfToken,
    materialVersionId,
    beginHistoryRead,
    presentation,
    suspended,
    savedRound,
    archives,
  ]);
  useEffect(() => {
    const scope = scopeRef.current;
    if (
      !scope ||
      presentation === "history" ||
      savedRound ||
      !materialVersionId ||
      !uuid.safeParse(materialVersionId).success
    )
      return;
    const readController = new AbortController();
    const signal = AbortSignal.any([
      scope.controller.signal,
      readController.signal,
    ]);
    let current = true;
    setInitialState("loading");
    setReadingCoverage(false);
    setInitial(null);
    void (
      initialQuestionReader
        ? initialQuestionReader(materialVersionId, signal)
        : scope.client.initial(materialVersionId)
    )
      .then(async (value) => {
        if (!current || signal.aborted) return;
        if (value && checkRequest !== null) setReadingCoverage(true);
        const coverage =
          value && checkRequest !== null
            ? await scope.client
                .coveredQuestions(value, signal)
                .catch((error) => {
                  if (
                    error instanceof LearningClientError &&
                    (error.status === 401 ||
                      error.status === 403 ||
                      [
                        "AUTH_REQUIRED",
                        "FORBIDDEN",
                        "SOURCE_UNAVAILABLE",
                      ].includes(error.code))
                  )
                    throw error;
                  return null;
                })
            : null;
        if (current && !signal.aborted) {
          setReadingCoverage(false);
          setInitial(value);
          setCovered(coverage);
          setInitialState("ready");
          if (value)
            setError((previous) =>
              previous === "当前课件的验证初始题尚不可用。" ? "" : previous,
            );
          const ids = value?.questions.map((q) => q.questionId) ?? [];
          const identity = JSON.stringify([
            value?.materialVersionId,
            value?.setId,
            value?.revision,
            ids,
            checkRequest,
            coverage ? [...coverage] : null,
          ]);
          if (selectionSource.current !== identity) {
            selectionSource.current = identity;
            quickRound.current = 0;
            const pool =
              checkRequest !== null ? diagnosticQuestions(ids, coverage) : ids;
            setSelected(quickQuestionSelection(pool, 3));
          }
        }
      })
      .catch(() => {
        if (current && !signal.aborted) {
          setInitialState("failed");
        }
      });
    return () => {
      current = false;
      readController.abort();
    };
  }, [
    accountId,
    csrfToken,
    materialVersionId,
    initialRevision,
    presentation,
    savedRound,
    initialQuestionReader,
    initialRetry,
    checkRequest,
  ]);
  const refreshHistory = async (
    scope: LearningScope,
    failureMessage = "练习记录读取未完成，请重试。",
  ) => {
    const historyRead = ++scope.historyRead;
    const completed = archives.completed();
    setHistoryState("loading");
    const current = () =>
      !scope.controller.signal.aborted &&
      scopeRef.current === scope &&
      historyRead === scope.historyRead;
    try {
      const rows = await reconcileRead(
        beginHistoryRead,
        () =>
          scope.client.history(
            false,
            undefined,
            undefined,
            presentation === "history",
          ),
        current,
      );
      if (current()) {
        archives.acceptHistory(rows, completed);
        // An explicit refresh also checks pages beyond the first cursor.
        if (historyOnly) {
          setRetainedOlder(null);
          setOlderError("");
        }
        setHistoryState("ready");
        setHistoryError("");
      }
    } catch {
      if (current()) {
        setHistoryState("failed");
        setHistoryError(failureMessage);
      }
    }
  };
  const invalidateReads = (scope: LearningScope) => {
    scope.historyRead++;
    setHistoryState("idle");
    setHistoryError("");
  };
  const showSession = (
    value: LearningSession,
    scope: LearningScope,
    preserveDraft = false,
  ) => {
    if (scope.controller.signal.aborted || scopeRef.current !== scope) return;
    setSession(value);
    onSessionReady?.(value.sessionId, value.source.selection.materialVersionId);
    setSessionRead({ sessionId: value.sessionId, state: "ready" });
    setQuestionId((previous) =>
      value.source.questions.some((q) => q.questionId === previous)
        ? previous
        : (value.source.questions[0]?.questionId ?? ""),
    );
    if (!preserveDraft) setAnswer("");
  };
  // A report can settle an unknown job while this editor is retained offscreen.
  // Re-entering reads the same session once; it never repeats its mutation.
  useEffect(() => {
    if (suspended) {
      resumeReadNeeded.current = true;
      return;
    }
    const scope = scopeRef.current;
    const pendingGrade =
      pending &&
      scope?.queue.pendingRoute === "grade" &&
      !scope.queue.hasConflict &&
      scope.queue.pendingSessionId === session?.sessionId;
    if (
      !resumeReadNeeded.current ||
      !scope ||
      !session ||
      busy ||
      (pending && !pendingGrade) ||
      inProgress.current ||
      (practiceSessionId && practiceSessionId !== session.sessionId)
    )
      return;
    resumeReadNeeded.current = false;
    resumeInFlight.current = true;
    const controller = new AbortController();
    let current = true;
    const timeout = setTimeout(() => {
      if (!current) return;
      controller.abort();
      setResumeReading(false);
      setResumeReadFailed(session.sessionId);
    }, 15000);
    setResumeReading(true);
    setResumeReadFailed("");
    const client = createLearningClient({
      accountId,
      csrfToken,
      signal: AbortSignal.any([controller.signal, scope.controller.signal]),
    });
    void client
      .session(session.sessionId)
      .then((value) => {
        if (!current || controller.signal.aborted || scopeRef.current !== scope)
          return;
        setResumeReading(false);
        if (
          value.source.fingerprint !== session.source.fingerprint ||
          value.answers.length !== session.answers.length ||
          value.answers.some((answer, i) => {
            const previous = session.answers[i];
            return (
              answer.answerId !== previous.answerId ||
              answer.text !== previous.text ||
              answer.questionId !== previous.questionId
            );
          })
        ) {
          if (pendingGrade)
            setBlockedGrade(
              "作答版本或原资料已变化，系统已停止自动续接，当前输入仍保留。",
            );
          setResumeReadFailed(session.sessionId);
          return;
        }
        // A report visit can complete a lost grade request. Only the same
        // operation on this owned, unchanged session may unlock the editor.
        if (pendingGrade) {
          if (
            value.job?.operationId !== scope.queue.pendingOperationId ||
            !scope.queue.releasePending()
          ) {
            setNotice("系统正在查找原批改记录，不会重复提交。");
            return;
          }
          setPending(false);
          setGradeOperationId(null);
          setError("");
          setNotice("已核对本次批改状态，没有重新发送批改。");
          reviewTaskPending.current = false;
        }
        setSessionRead({ sessionId: value.sessionId, state: "ready" });
        if (value.revision !== session.revision) setSession(value);
      })
      .catch((failure) => {
        if (current && !controller.signal.aborted) {
          if (pendingGrade && denied(failure))
            setBlockedGrade("本次练习已无法访问，系统已停止查询。");
          setResumeReading(false);
          setResumeReadFailed(session.sessionId);
        }
      })
      .finally(() => {
        clearTimeout(timeout);
        if (current) resumeInFlight.current = false;
      });
    return () => {
      current = false;
      resumeInFlight.current = false;
      clearTimeout(timeout);
      controller.abort();
      setResumeReading(false);
    };
  }, [
    suspended,
    busy,
    pending,
    session,
    accountId,
    csrfToken,
    practiceSessionId,
    resumeRetry,
  ]);
  useEffect(() => {
    setBlockedGrade("");
  }, [accountId, csrfToken, session?.sessionId, gradeOperationId]);
  // A lost grade response may have committed. Reuse the existing guarded
  // session GET; only a matching operation may release the pending editor.
  useEffect(() => {
    if (
      !pending ||
      operationRoute !== "grade" ||
      blockedGrade ||
      conflict ||
      suspended ||
      !session ||
      busy
    )
      return;
    const scope = scopeRef.current;
    if (!scope || scope.queue.pendingSessionId !== session.sessionId) return;
    const expected = scope.queue.pendingOperationId;
    const until = Date.now() + 180000;
    let delay = 1200;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      if (
        scope.queue.pendingOperationId !== expected ||
        scopeRef.current !== scope ||
        scope.controller.signal.aborted
      )
        return;
      if (Date.now() >= until) {
        setBlockedGrade(
          "系统暂未找到这次提交的记录，已暂停自动查询，未重复提交。",
        );
        return;
      }
      if (
        !resumeInFlight.current &&
        !resumeReadNeeded.current &&
        !privatePracticeBlocked() &&
        !scope.controller.signal.aborted &&
        scopeRef.current === scope &&
        !document.hidden &&
        navigator.onLine &&
        !statusRead.current &&
        !inProgress.current
      ) {
        resumeReadNeeded.current = true;
        setResumeRetry((n) => n + 1);
      }
      delay = Math.min(30000, delay * 2);
      timer = setTimeout(check, delay);
    };
    timer = setTimeout(check, delay);
    window.addEventListener("online", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", check);
    };
  }, [
    pending,
    operationRoute,
    conflict,
    suspended,
    session,
    busy,
    blockedGrade,
    gradeOperationId,
    accountId,
    csrfToken,
  ]);
  // Completion makes the report entry visible without replacing the editor or
  // submitting another grade. Reads are serialized, bounded and paused offscreen.
  useEffect(() => {
    const scope = scopeRef.current;
    if (
      !scope ||
      !session?.job ||
      suspended ||
      resumeReading ||
      busy ||
      pending ||
      !["queued", "running", "validated", "unknown"].includes(session.job.state)
    )
      return;
    let active = true,
      failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 180000;
    let delay = 3000;
    const schedule = () => {
      if (active) timer = setTimeout(read, delay);
      if (session.job?.state === "unknown") delay = Math.min(30000, delay * 2);
    };
    const read = async () => {
      if (!active || scope.controller.signal.aborted) return;
      if (Date.now() >= deadline) {
        setNotice(
          "系统暂时没有查到反馈。答案已保存，稍后进入练习记录时会自动更新。",
        );
        return;
      }
      if (
        document.visibilityState !== "visible" ||
        inProgress.current ||
        statusRead.current
      ) {
        schedule();
        return;
      }
      statusRead.current = session.sessionId;
      try {
        const value = await scope.client.session(session.sessionId);
        if (
          !active ||
          scope.controller.signal.aborted ||
          scopeRef.current !== scope
        )
          return;
        if (
          value.job?.operationId !== session.job?.operationId ||
          value.source.fingerprint !== session.source.fingerprint ||
          value.answers.length !== session.answers.length ||
          value.answers.some((answer, i) => {
            const previous = session.answers[i];
            return (
              answer.answerId !== previous.answerId ||
              answer.text !== previous.text ||
              answer.questionId !== previous.questionId
            );
          })
        ) {
          setNotice("练习记录已变化，请手动刷新核对；当前输入仍保留。");
          return;
        }
        setSessionRead({ sessionId: value.sessionId, state: "ready" });
        if (value.revision !== session.revision) setSession(value);
        failures = 0;
        if (
          !["queued", "running", "validated", "unknown"].includes(
            value.job?.state ?? "",
          )
        ) {
          if (value.job?.state === "complete")
            setNotice("批改已完成，可以查看批改报告。");
          return;
        }
        schedule();
      } catch (failure) {
        if (!active || scope.controller.signal.aborted) return;
        if (denied(failure)) {
          setNotice("当前账号无法访问本次练习，已停止自动更新。");
          return;
        }
        if (++failures < 3) schedule();
        else setNotice("连接中断，暂时无法获取批改进度。");
      } finally {
        statusRead.current = null;
      }
    };
    timer = setTimeout(read, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [session, suspended, resumeReading, busy, pending]);
  const mutate = async (
    route?: LearningRoute,
    input?: LearningMutationInput,
  ) => {
    const scope = scopeRef.current;
    if (!scope || inProgress.current) return;
    if ((route === "open" || route === "archive") && !allowReplacement())
      return;
    if (route)
      reviewTaskPending.current = Boolean(
        session?.reviewBasis &&
        (route === "grade" ||
          (route === "answer" &&
            input &&
            "answerKind" in input &&
            input.answerKind === "dont_know")),
      );
    const mayChangeReviewTask = reviewTaskPending.current;
    const reviewWriteScope = JSON.stringify([accountId, csrfToken]);
    const finishReviewWrite = mayChangeReviewTask
      ? privateWriteCoordinator.begin(reviewWriteScope, ["tasks:"])
      : null;
    if (mayChangeReviewTask) {
      invalidatePrivateReads(accountId, ["tasks:"], { deferRefresh: true });
      onReviewTaskChanged?.();
    }
    if (route) setOperationRoute(route);
    if (route === "open") interactedSincePracticeRequest.current = false;
    if (route)
      preserveOperationDraft.current =
        route === "grade" || route === "cancel" || route === "restore";
    inProgress.current = true;
    invalidateReads(scope);
    beginPending(() => {
      setBusy(true);
      setWriting(true);
      setError("");
      setNotice("");
    });
    try {
      if (!route && operationRoute === "grade" && !scope.queue.hasConflict) {
        const current = scope.queue.hasPending
          ? await scope.queue.confirmPendingGrade()
          : session && (await scope.client.session(session.sessionId));
        if (scope.controller.signal.aborted) return;
        if (!current) {
          // A different job (including an earlier successful one) is not a
          // receipt. Keep the exact request and its uncertain status visible.
          setNotice("系统正在查找原批改记录，不会重复提交。");
          return;
        }
        setPending(scope.queue.hasPending);
        setGradeOperationId(null);
        setConflict(false);
        showSession(current, scope, true);
        setNotice(
          current.job
            ? "已读取当前批改状态，没有重新发送检查。"
            : "尚未读到这次检查的结果，请稍后再次核对。没有重新发送检查。",
        );
        return current;
      }
      const work =
        route && input
          ? scope.queue.perform(
              route,
              input,
              route === "grade" && session?.mode !== "drill"
                ? {
                    backgroundGrade: true,
                    onAccepted: (receipt) => {
                      if (
                        !scope.controller.signal.aborted &&
                        scopeRef.current === scope &&
                        visiblePractice.current
                      )
                        viewReport(
                          receipt.sessionId,
                          session ?? undefined,
                          receipt.operationId,
                        );
                    },
                  }
                : undefined,
            )
          : scope.queue.retry();
      if (route === "grade" || (!route && operationRoute === "grade"))
        setGradeOperationId(scope.queue.pendingOperationId);
      else if (route) setGradeOperationId(null);
      const result = await work;
      if (scope.controller.signal.aborted) return;
      setPending(false);
      setGradeOperationId(null);
      setConflict(false);
      showSession(result.session, scope, preserveOperationDraft.current);
      if (scope.controller.signal.aborted) return;
      setNotice("本人的练习记录已保存并核对。");
      if (route === "open" && presentation === "practice") {
        setFocused(true);
        if (visiblePractice.current) onSessionOpen?.(result.session.sessionId);
        else
          pendingSessionNavigation.current = {
            sessionId: result.session.sessionId,
            requestId: practiceRequestId,
            materialVersionId,
          };
      }
      if (route === "answer" && input && "draft" in input && input.draft) {
        const {
          sessionId,
          revision,
          state,
          createdAt,
          updatedAt,
          mode: savedMode,
        } = result.session;
        setHistory((previous) => {
          const prior = previous.find((entry) => entry.sessionId === sessionId);
          // Keep verified display metadata during autosave; update progress
          // from this confirmed session without another history request.
          const summary =
            prior?.summary?.materialVersionId ===
            result.session.source.selection.materialVersionId
              ? {
                  ...prior.summary,
                  // This revision has not been checked against newer feedback
                  // and passed drills in other rounds.
                  availableFollowups: undefined,
                  ...learningAnswerCounts(result.session),
                  status: learningHistoryStatus(result.session),
                  ...(prior.summary.continuation
                    ? {
                        continuation: learningContinuation(result.session),
                        jobOperationId: result.session.job?.operationId ?? null,
                      }
                    : {}),
                  readOnly: Boolean(result.session.readOnly),
                }
              : undefined;
          return [
            {
              sessionId,
              revision,
              state,
              createdAt,
              updatedAt,
              ...(savedMode ? { mode: savedMode } : {}),
              ...(summary ? { summary } : {}),
            },
            ...previous.filter((entry) => entry.sessionId !== sessionId),
          ].slice(0, 100);
        });
      } else {
        void refreshHistory(
          scope,
          "作答记录已保存并核对，练习列表暂未刷新，请重试刷新列表。",
        );
      }
      return result.session;
    } catch (failure) {
      if (!scope.controller.signal.aborted) {
        if (failure instanceof ConfirmedUnsentGrade) {
          showSession(failure.session, scope, true);
          setGradeOperationId(null);
        }
        setPending(scope.queue.hasPending);
        setConflict(scope.queue.hasConflict);
        setError(
          failure instanceof LearningClientError &&
            failure.code === "ANSWER_LIMIT"
            ? "本次练习已达到作答数量上限。未保存的输入已保留，请刷新核对后开启新的练习。"
            : failure instanceof LearningClientError &&
                failure.code === "ARCHIVE_BLOCKED"
              ? learningArchiveBlockedMessage
              : failure instanceof ConfirmedUnsentGrade
                ? "本轮检查未发送，作答已保留。请调整作答或题数后重试。"
                : failure instanceof LearningClientError &&
                    failure.code === "MODEL_DISABLED"
                  ? "AI 批改暂未启用，回答已保存。请核对上次状态后再试。"
                  : failure instanceof LearningClientError &&
                      failure.code === "USAGE_LIMIT"
                    ? "批改额度不足，此轮未发送。作答已保留，请在额度恢复后继续核对原操作。"
                    : scope.queue.hasConflict
                      ? operationRoute === "archive" || route === "archive"
                        ? "练习状态已变化，删除未执行。请刷新当前练习，核对批改状态后再决定是否删除。"
                        : operationRoute === "cancel" || route === "cancel"
                          ? "批改状态已变化，取消未执行。请刷新当前练习，核对已有结果。"
                          : "本题保存因练习状态变化被拒绝，未保存的作答已保留。请刷新当前练习，核对后再决定是否保存。"
                      : scope.queue.hasPending
                        ? "此次操作结果尚未确认。将按同一操作编号确认上次结果，不会创建新一轮批改；确认前暂不能改写答案。"
                        : "操作未完成，请重试。",
        );
      }
    } finally {
      inProgress.current = false;
      finishReviewWrite?.();
      // Release the coordinator even if the component unmounted. A locally
      // aborted request can still commit remotely, so keep the task view dirty.
      if (mayChangeReviewTask) {
        onReviewTaskChanged?.();
      }
      if (!scope.controller.signal.aborted) {
        if (mayChangeReviewTask) {
          if (!scope.queue.hasPending) reviewTaskPending.current = false;
        }
        setBusy(false);
        setWriting(false);
      }
    }
  };
  const recoverConflict = async () => {
    const scope = scopeRef.current;
    if (!scope || inProgress.current || !scope.queue.hasConflict) return;
    inProgress.current = true;
    invalidateReads(scope);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const current = await scope.queue.recoverConflict();
      if (scope.controller.signal.aborted) return;
      setPending(false);
      setConflict(false);
      showSession(current, scope, true);
      if (scope.controller.signal.aborted) return;
      setNotice(
        current.readOnly
          ? "当前练习已刷新，未保存的作答已保留。材料资格已更新，此练习只读，暂不能保存。"
          : current.state === "archived"
            ? "当前练习已刷新，未保存的作答已保留。此练习已移入回收站，请先核对并恢复练习。"
            : "当前本人练习已刷新，未保存的作答已保留。请核对最新记录，再决定是否保存。",
      );
    } catch {
      if (!scope.controller.signal.aborted) {
        setPending(scope.queue.hasPending);
        setConflict(scope.queue.hasConflict);
        setError(
          "当前练习尚未核对，作答已保留。请重试刷新，核对前暂不能保存。",
        );
      }
    } finally {
      inProgress.current = false;
      if (!scope.controller.signal.aborted) setBusy(false);
    }
  };
  const restoreHistory = async (
    sessionId: string,
    viewFeedback = false,
    fromCard = false,
  ) => {
    if (statusRead.current === sessionId) {
      setNotice("正在读取本轮批改状态，请稍候。");
      return;
    }
    const scope = scopeRef.current;
    if (!scope || inProgress.current || pending || !allowReplacement()) return;
    interactedSincePracticeRequest.current = false;
    inProgress.current = true;
    invalidateReads(scope);
    setBusy(true);
    setError("");
    setNotice("");
    setSessionRead({ sessionId, state: "loading" });
    try {
      const value = await createLearningClient({
        accountId,
        csrfToken,
        signal: AbortSignal.any([
          scope.controller.signal,
          AbortSignal.timeout(15000),
        ]),
        onRemaining: (value) => {
          if (!scope.controller.signal.aborted) recordRemaining(value);
        },
      }).session(sessionId);
      if (scope.controller.signal.aborted) return;
      if (value.mode === "understanding") {
        if (onUnderstandingRecord) onUnderstandingRecord(sessionId);
        else
          window.location.assign(
            "/history?hmode=understanding&hsid=" +
              encodeURIComponent(sessionId),
          );
        return;
      }
      if (!fromCard && presentation !== "history" && value.mode === "drill") {
        setSessionRead({ sessionId, state: "unavailable" });
        setError("这份记录属于错题追问，请从错题追问入口继续。");
        return;
      }
      showSession(value, scope);
      setHistoryFeedbackSessionId(viewFeedback ? value.sessionId : null);
      if (presentation === "practice" && !fromCard) {
        setFocused(true);
        if (visiblePractice.current) onSessionOpen?.(value.sessionId);
        else
          pendingSessionNavigation.current = {
            sessionId: value.sessionId,
            requestId: practiceRequestId,
            materialVersionId,
          };
      }
    } catch (failure) {
      if (!scope.controller.signal.aborted) {
        const unavailable =
          failure instanceof LearningClientError &&
          ["NOT_FOUND", "SOURCE_UNAVAILABLE", "FORBIDDEN"].includes(
            failure.code,
          );
        setSessionRead({
          sessionId,
          state: unavailable ? "unavailable" : "failed",
        });
        // A failed read did not replace the draft. The next retry needs fresh
        // consent rather than remaining blocked by the failed attempt.
        leavePrompts.current.shown.clear();
        setError(
          unavailable
            ? "这轮练习暂不可用，原有记录仍保留。"
            : "本轮练习读取未完成，原有作答仍保留。请重试读取。",
        );
      }
    } finally {
      inProgress.current = false;
      if (!scope.controller.signal.aborted) setBusy(false);
    }
  };
  const previousRecallRoot = useRef(false);
  useEffect(() => {
    const navigation = pendingSessionNavigation.current;
    // Entering the root can finish a single background open. A normal
    // module-root visit must not reopen a previous round or wake its readers.
    const returned = atRecallRoot && !previousRecallRoot.current;
    previousRecallRoot.current = atRecallRoot;
    // Offscreen workspaces may temporarily have no selected material. Check
    // the target only after the user returns, before binding the saved round.
    if (!navigation || (suspended && !returned) || presentation !== "practice")
      return;
    // A later explicit source/round choice wins over an older background open.
    if (
      navigation.requestId !== practiceRequestId ||
      navigation.materialVersionId !== materialVersionId ||
      // onSessionReady also retains a background result in memory. Returning
      // to that same round still needs to bind its ID in the visible URL.
      (practiceSessionId && practiceSessionId !== navigation.sessionId)
    ) {
      pendingSessionNavigation.current = null;
      return;
    }
    if (!focused || !session) return;
    pendingSessionNavigation.current = null;
    if (session.sessionId === navigation.sessionId)
      onSessionOpen?.(navigation.sessionId);
  }, [
    atRecallRoot,
    focused,
    materialVersionId,
    onSessionOpen,
    practiceRequestId,
    practiceSessionId,
    presentation,
    session,
    suspended,
  ]);
  useEffect(() => {
    if (suspended) return;
    const previous = previousSessionTarget.current;
    previousSessionTarget.current = practiceSessionId;
    if (previous && !practiceSessionId)
      void Promise.resolve().then(() => setFocused(false));
    const request = `${practiceRequestId}:${practiceSessionId}`;
    if (
      practiceSessionId &&
      presentation === "practice" &&
      session?.sessionId === practiceSessionId &&
      scopeRef.current &&
      !scopeRef.current.controller.signal.aborted
    ) {
      requestedSession.current = request;
      if (!focused) void Promise.resolve().then(() => setFocused(true));
      return;
    }
    if (
      !practiceSessionId ||
      presentation !== "practice" ||
      inProgress.current ||
      pending ||
      requestedSession.current === request
    )
      return;
    requestedSession.current = request;
    void Promise.resolve().then(() => restoreHistory(practiceSessionId));
  });
  const reloadHistory = async () => {
    const scope = scopeRef.current;
    if (!scope || inProgress.current || pending) return;
    inProgress.current = true;
    beginPending(() => {
      setBusy(true);
      setError("");
    });
    try {
      await refreshHistory(scope);
    } finally {
      inProgress.current = false;
      if (!scope.controller.signal.aborted) setBusy(false);
    }
  };
  const mutationInput = session
    ? { sessionId: session.sessionId, expectedRevision: session.revision }
    : null;
  const question = session?.source.questions.find(
    (q) => q.questionId === questionId,
  );
  const latestAnswer = session?.answers
    .filter((a) => a.questionId === questionId)
    .at(-1);
  const gradeAdvance = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (latestAnswer?.grade)
      gradeAdvance.current?.scrollIntoView({ block: "nearest" });
  }, [latestAnswer?.answerId, latestAnswer?.grade]);
  const grading =
    session?.job &&
    ["queued", "running", "validated"].includes(session.job.state);
  const locked = busy || pending;
  const reconcileLabel =
    operationRoute === "grade"
      ? "查看上次批改状态"
      : operationRoute === "answer"
        ? "确认上次保存结果"
        : "确认上次操作结果";
  const sessionReadRecovery =
    practiceSessionId &&
    sessionRead?.sessionId === practiceSessionId &&
    sessionRead.state === "failed" ? (
      <button
        type="button"
        data-first-practice="session-read-retry"
        disabled={locked}
        onClick={() => void restoreHistory(practiceSessionId)}
      >
        <ControlIcon icon={RefreshCw} />
        重新读取本轮练习
      </button>
    ) : null;
  const gradeable =
    session?.state === "active" &&
    principal.kind === "account" &&
    principal.capabilities.includes("own:learning:grade") &&
    !session.readOnly &&
    gradableAnswers(session).length > 0 &&
    !grading &&
    session.job?.state !== "unknown" &&
    session.job?.delivery !== "possibly_sent" &&
    !sameAnswersAsUncertainJob(
      session.job,
      gradableAnswers(session),
      session.answers,
    );
  useFirstPracticeEvidence(
    principal.kind === "account" ? principal.accountId : "",
    "preparation",
    {
      materialId: materialVersionId ?? null,
      state: initialState,
      ready: Boolean(initial?.questions.length),
    },
  );
  const historyWithPending = [
    ...history,
    ...(older?.rows ?? []).filter(
      (entry) => !history.some((item) => item.sessionId === entry.sessionId),
    ),
  ];
  for (const [id, operation] of archives.items) {
    if (
      (operation.phase === "failed" || operation.phase === "conflict") &&
      operation.entry &&
      !historyWithPending.some((entry) => entry.sessionId === id)
    )
      historyWithPending.splice(
        Math.min(
          operation.position ?? historyWithPending.length,
          historyWithPending.length,
        ),
        0,
        operation.entry,
      );
  }
  const historyWithArchives = historyWithPending
    .filter((entry) => archives.items.get(entry.sessionId)?.phase !== "pending")
    .map((entry) => {
      const operation = archives.items.get(entry.sessionId);
      return operation?.phase === "complete" && operation.session
        ? {
            ...entry,
            state: operation.session.state,
            revision: operation.session.revision,
            updatedAt: operation.session.updatedAt,
          }
        : entry;
    });
  const scopedHistory = historyMaterialVersionId
    ? historyWithArchives.filter(
        (entry) =>
          (entry.summary?.materialVersionId ??
            archives.items.get(entry.sessionId)?.materialVersionId) ===
          historyMaterialVersionId,
      )
    : historyWithArchives;
  const needsArchiveRecovery = (entry: LearningHistory[number]) =>
    ["failed", "conflict"].includes(
      archives.items.get(entry.sessionId)?.phase ?? "",
    );
  const recentPracticeIds = new Set(
    scopedHistory
      .filter(
        (entry) =>
          entry.state === "active" &&
          entry.mode !== "drill" &&
          !needsArchiveRecovery(entry),
      )
      .slice(0, 3)
      .map((entry) => entry.sessionId),
  );
  const [journalSearch, setJournalSearch] = useRetainedState(
    drillHistory ? "ui:records:drill-search" : "ui:records:search",
    "",
  );
  const [recordScope, setRecordScope] = useRetainedState<
    "all" | "unfinished" | "feedback" | "check" | "ended"
  >(drillHistory ? "ui:records:drill-scope" : "ui:records:scope", "all");
  const journalInput = useRef<HTMLInputElement>(null);
  const journalTerms = searchWords(journalSearch);
  const visibleHistory =
    presentation === "practice"
      ? scopedHistory.filter(
          (entry) =>
            needsArchiveRecovery(entry) ||
            recentPracticeIds.has(entry.sessionId),
        )
      : scopedHistory.filter(
          (entry) =>
            needsArchiveRecovery(entry) ||
            ((!drillHistory || entry.mode === "drill") &&
              (showDeleted || entry.state !== "archived")),
        );
  // One read refreshes every unsettled card. Never dispatch a grading
  // mutation from history or steal the foreground reader's pagination.
  const unsettled =
    historyOnly &&
    !suspended &&
    historyState === "ready" &&
    !pending &&
    !busy &&
    history.some(
      (entry) =>
        entry.state === "active" &&
        entry.summary?.sourceAvailable !== false &&
        ["queued", "grading", "unknown"].includes(entry.summary?.status ?? ""),
    );
  const syncRecords = useEffectEvent(async () => {
    const scope = scopeRef.current;
    if (
      !scope ||
      !unsettled ||
      inProgress.current ||
      privatePracticeBlocked() ||
      restoring ||
      olderLoading
    )
      return;
    const version = scope.historyRead;
    const epoch = deviceReadEpoch(accountId);
    const current = () =>
      scopeRef.current === scope &&
      !scope.controller.signal.aborted &&
      version === scope.historyRead &&
      epoch === deviceReadEpoch(accountId);
    try {
      const rows = await scope.client.history(
        false,
        undefined,
        scope.controller.signal,
        true,
      );
      if (!current()) return;
      // Leave cursor/older pages and newer local edits alone. A manual
      // refresh still discovers new records from another device.
      const updates = new Map(rows.map((row) => [row.sessionId, row]));
      setHistory((previous) =>
        previous.map((entry) => {
          const next = updates.get(entry.sessionId);
          return next && next.updatedAt >= entry.updatedAt ? next : entry;
        }),
      );
    } catch (failure) {
      if (current() && denied(failure)) {
        setHistory([]);
        setRetainedOlder(null);
        setHistoryCard(null);
        setHistoryState("failed");
        setHistoryError("当前账号无法读取这些练习，已停止自动更新。");
      }
      /* Keep the last verified list only for transient failures. */
    }
  });
  useEffect(() => {
    if (!unsettled) return;
    let stopped = false,
      reading = false,
      delay = 2500;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      clearTimeout(timer);
      if (stopped || reading || document.hidden || !navigator.onLine) return;
      reading = true;
      await syncRecords();
      reading = false;
      delay = Math.min(60000, delay * 2);
      if (!stopped) timer = setTimeout(check, delay);
    };
    timer = setTimeout(check, delay);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [unsettled, accountId, csrfToken]);
  const followupCount = (entry: LearningHistory[number]) =>
    checkedFollowups.get(entry) ?? entry.summary?.availableFollowups;
  const startHistoryFollowup = async (entry: LearningHistory[number]) => {
    const scope = scopeRef.current;
    if (
      !scope ||
      !onFollowup ||
      locked ||
      privatePracticeBlocked() ||
      !entry.summary
    )
      return;
    const id = entry.sessionId;
    const checkOnly = followupCount(entry) === undefined;
    const current = () =>
      scopeRef.current === scope &&
      !scope.controller.signal.aborted &&
      !privatePracticeBlocked();
    setFollowupRead({ id });
    try {
      const { candidates } = await scope.client.followupRound(
        id,
        entry.summary.materialVersionId,
      );
      if (!current()) return;
      if (checkOnly || !candidates.length)
        setCheckedFollowups((previous) =>
          new Map(previous).set(entry, candidates.length),
        );
      if (!candidates.length) {
        setFollowupRead({
          id,
          message: "本轮没有待追问的错题，可查看批改报告。",
        });
        return;
      }
      setFollowupRead(undefined);
      if (!checkOnly) onFollowup(candidates[0].basis);
    } catch {
      if (current())
        setFollowupRead({ id, message: "错题暂时无法读取，请重试。" });
    }
  };
  const deleteHistoryRecord = (
    entry: LearningHistory[number],
    reviews?: Task[],
  ) => {
    if (session?.sessionId === entry.sessionId) {
      if (answer || focusDraft || writing || pending) {
        setNotice("请先保存当前作答，再删除这条记录。");
        return;
      }
      setSession(null);
      setFocused(false);
    }
    const scope = scopeRef.current;
    if (scope) invalidateReads(scope);
    const position = historyWithPending.findIndex(
      (row) => row.sessionId === entry.sessionId,
    );
    void archives.start(
      entry.sessionId,
      entry.revision,
      entry,
      position < 0 ? undefined : position,
      undefined,
      reviews,
      onReviewTaskChanged,
    );
  };
  // A slow or failed session GET is never an invitation to start another
  // round. Keep the original read-only recovery path and a way back.
  if (savedRound && !session && !pending && !conflict && !writing) {
    const failed =
      sessionRead?.sessionId === practiceSessionId &&
      (sessionRead?.state === "failed" || sessionRead?.state === "unavailable");
    return (
      <section
        id="personal-practice"
        className="private-learning-panel"
        aria-label="恢复本轮练习"
      >
        {failed ? (
          <p role="alert">{error}</p>
        ) : (
          <ContentLoading label="正在读取本轮练习和已保存的作答…" rows={2} />
        )}
        <div className="private-learning-actions">
          {sessionReadRecovery}
          {onSessionClose && (
            <button type="button" onClick={() => onSessionClose()}>
              <ControlIcon icon={ArrowLeft} />
              {theme.backButton}
            </button>
          )}
        </div>
      </section>
    );
  }
  if (
    presentation === "practice" &&
    focused &&
    session &&
    session.mode !== "drill" &&
    !openingReview
  ) {
    return (
      <RecallAnswerPage
        key={session.sessionId}
        session={session}
        theme={theme}
        allowInitialFocus={() => !interactedSincePracticeRequest.current}
        initialShowFeedback={historyFeedbackSessionId === session.sessionId}
        nextReview={
          session.reviewBasis &&
          !session.readOnly &&
          !suspended &&
          onNextReview &&
          session.answers.at(-1)?.kind === "dont_know" ? (
            <SavedChoiceNext
              key={session.revision}
              sessionId={session.sessionId}
              csrfToken={csrfToken}
              onOpen={onNextReview}
            />
          ) : null
        }
        onViewReport={
          onViewReport
            ? () => viewReport(session.sessionId, session)
            : undefined
        }
        locked={locked}
        pending={pending}
        conflict={conflict}
        gradeable={Boolean(gradeable)}
        grading={Boolean(grading)}
        gradeRequestPending={writing && !pending && operationRoute === "grade"}
        gradeOperationId={gradeOperationId}
        recovery={
          pending &&
          !conflict &&
          (operationRoute === "grade" || operationRoute === "answer")
            ? {
                kind: operationRoute,
                blocked: operationRoute === "grade" ? blockedGrade : undefined,
                busy: busy || resumeReading,
                notice,
                confirm: () => void mutate(),
              }
            : undefined
        }
        aiEnabled={
          mode !== "disabled" &&
          principal.kind === "account" &&
          principal.capabilities.includes("own:learning:grade")
        }
        withdrawn={Boolean(
          withdrawnMaterialVersionId &&
          session.source.selection.materialVersionId ===
            withdrawnMaterialVersionId,
        )}
        onDraftChange={onFocusDraftChange}
        suspended={suspended}
        operationAttention={Boolean(
          error ||
          resumeReadFailed === session.sessionId ||
          (sessionRead?.sessionId === session.sessionId &&
            sessionRead.state === "failed"),
        )}
        operationStatus={
          error
            ? "本轮操作尚未确认，打开详情恢复。"
            : resumeReadFailed === session.sessionId
              ? "本轮状态读取未完成，可打开详情重试。"
              : resumeReading
                ? "正在更新本轮状态…"
                : undefined
        }
        onFollowup={onFollowup}
        onSave={(id, text, answerKind = "text", condition = "unknown") =>
          mutate("answer", {
            sessionId: session.sessionId,
            expectedRevision: session.revision,
            questionId: id,
            answer: text,
            answerKind,
            condition,
            draft: true,
          })
        }
        onGrade={() => {
          if (mutationInput) void mutate("grade", mutationInput);
        }}
        onRefresh={() => void restoreHistory(session.sessionId)}
        onEndUncertainGrade={
          mutationInput && session.job?.state === "unknown"
            ? () => void mutate("cancel", mutationInput)
            : undefined
        }
        onBack={() => {
          if (onSessionClose?.() === false) return;
          setFocused(false);
        }}
        messages={
          <>
            {sessionReadRecovery}
            {resumeReadFailed === session.sessionId && (
              <p role="status">
                本轮状态暂未更新，作答仍保留。{" "}
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    setResumeReadFailed("");
                    resumeReadNeeded.current = true;
                    setResumeRetry((value) => value + 1);
                  }}
                >
                  <ControlIcon icon={RotateCcw} />
                  重新读取本轮状态
                </button>
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            {notice && <p role="status">{notice}</p>}
            {session.readOnly && (
              <p role="status">对应资料已更新或暂不可用，这份记录仅供查看。</p>
            )}
            {mode === "disabled" && (
              <p>AI 批改暂未启用，已保存的作答可以稍后继续。</p>
            )}
            {pending && !conflict && (
              <button
                data-first-practice="save-recovery"
                type="button"
                disabled={busy || resumeReading}
                onClick={() => void mutate()}
              >
                <ControlIcon icon={ScanSearch} />
                {reconcileLabel}
              </button>
            )}
            {conflict && (
              <button
                data-first-practice="save-recovery"
                type="button"
                disabled={busy}
                onClick={() => void recoverConflict()}
              >
                <ControlIcon icon={RefreshCw} />
                刷新当前练习并保留作答
              </button>
            )}
            {session.job?.state === "unknown" && (
              <p role="status">
                发送和额度待核对。作答已保留，提交新版本会占用新的批改额度。
              </p>
            )}
            {session.job?.state !== "unknown" &&
              session.job?.delivery === "possibly_sent" && (
                <p role="status">系统还没收到反馈，已暂停重复提交。</p>
              )}
          </>
        }
      />
    );
  }
  const historyModeLabel = (entry: LearningHistory[number]) =>
    entry.mode === "drill"
      ? "错题追问"
      : entry.mode === "understanding"
        ? "帮我理解"
        : "回忆作答";
  const recordGroup = (entry: LearningHistory[number]) => {
    const status = entry.summary?.status;
    if (entry.state === "archived") return "archived";
    if (entry.summary?.followupState === "paused") return "unfinished";
    if (entry.summary?.followupState === "ended") return "ended";
    if (entry.summary && status === "partial") {
      const summary = entry.summary;
      if (summary.continuation?.action === "resume") return "unfinished";
      if (summary.answeredQuestions === summary.gradedQuestions) {
        // Older summaries may still point to a report for blank questions.
        return summary.answeredQuestions + (summary.dontKnowQuestions ?? 0) <
          summary.totalQuestions
          ? "unfinished"
          : "feedback";
      }
      return "check";
    }
    if (status === "failed" || status === "unknown" || status === "cancelled")
      return "check";
    if (status === "graded") return "feedback";
    if (
      status === "awaiting_answers" ||
      status === "awaiting_grade" ||
      status === "needs_correction" ||
      status === "not_known"
    )
      return "unfinished";
    return "other";
  };
  const searchedHistory =
    historyOnly && journalTerms.length
      ? visibleHistory.filter((entry) => {
          if (needsArchiveRecovery(entry)) return true;
          return matchesWords(
            journalTerms,
            entry.summary?.materialTitle ?? "已保存的练习",
            historyModeLabel(entry),
            entry.summary?.followupPrompt ?? "",
            followupStateLabel(entry.summary?.followupState),
            entry.summary?.status
              ? learningHistoryStatusLabels[entry.summary.status]
              : "状态待核对",
            entry.state === "archived" ? "已删除" : "",
          );
        })
      : visibleHistory;
  const foundHistory =
    historyOnly && recordScope !== "all"
      ? searchedHistory.filter(
          (entry) =>
            recordGroup(entry) === recordScope || needsArchiveRecovery(entry),
        )
      : searchedHistory;
  const HistoryContainer = historyOnly ? "section" : "details";
  const available = initial?.questions.length ?? 0;
  const allQuestions = initial?.questions.map((q) => q.questionId) ?? [];
  const quickQuestions =
    checkRequest !== null
      ? diagnosticQuestions(allQuestions, covered)
      : allQuestions;
  const resumePractice =
    presentation === "practice" &&
    !practiceSessionId &&
    theme.key === "recall" &&
    initial &&
    historyState === "ready"
      ? scopedHistory.find(
          (entry) =>
            entry.state === "active" &&
            (entry.mode === "recall" || !entry.mode) &&
            !needsArchiveRecovery(entry) &&
            entry.summary?.materialVersionId === initial.materialVersionId &&
            entry.summary.sourceAvailable &&
            !entry.summary.readOnly &&
            entry.summary.continuation?.action === "resume" &&
            [
              "awaiting_answers",
              "awaiting_grade",
              "partial",
              "not_known",
            ].includes(entry.summary.continuation.status) &&
            entry.summary.answeredQuestions +
              (entry.summary.dontKnowQuestions ?? 0) >
              0,
        )
      : undefined;
  // The parent preparation card owns source loading/empty/failure states.
  // Keep this component mounted so pending work and remembered answers survive.
  if (
    preparationManaged &&
    !historyOnly &&
    !practiceSessionId &&
    !reviewStartBasis &&
    !error &&
    !initial?.questions.length &&
    !session &&
    !pending &&
    !writing
  ) {
    // The preparation card already has the source and cannot display
    // failures that occur while checking this account's covered questions.
    if (!readingCoverage || checkRequest === null) return null;
    return initialState === "failed" ? (
      <div role="alert" className="private-learning-panel">
        <p>暂时无法核对这份资料的访问权限。请重新读取后再开始检测。</p>
        <button type="button" onClick={() => setInitialRetry((n) => n + 1)}>
          <ControlIcon icon={RefreshCw} />
          重试读取检测进度
        </button>
      </div>
    ) : (
      <p role="status" className="learning-picker-status">
        正在核对已检测的题目…
      </p>
    );
  }
  const recordInfo = (
    <details className="learning-secondary-details">
      <DisclosureSummary>
        {historyOnly ? "记录说明" : "保存、批改与额度"}
        {!historyOnly &&
          !temporaryQuota &&
          remaining &&
          ` · 剩余 ${remaining.questions} 题`}
      </DisclosureSummary>
      {!historyOnly && !openingReview && (
        <div className="learning-quota" role="status">
          {temporaryQuota ? (
            <p>{temporaryQuota}</p>
          ) : remaining && remainingReadAt ? (
            <p>
              截至{" "}
              {new Date(remainingReadAt).toLocaleString("zh-CN", {
                timeZone: "Asia/Shanghai",
              })}
              ，{remaining.day}（北京时间）剩余 {remaining.questions} 题。
              {historyState === "failed" ? "最新读取失败，显示上次结果。" : ""}
            </p>
          ) : (
            <p>额度暂未读取，请刷新练习记录后核对。</p>
          )}
          {!temporaryQuota && (
            <p>每日最多批改 100 题，按北京时间重置。额度用尽仍可保存作答。</p>
          )}
          <button
            type="button"
            title={
              historyState === "loading"
                ? "练习记录仍在读取，额度会一并更新"
                : remaining
                  ? undefined
                  : "读取今日批改额度"
            }
            {...actionPendingProps(historyState === "loading")}
            onClick={() => {
              const scope = scopeRef.current;
              if (scope) void refreshHistory(scope);
            }}
          >
            <ControlIcon icon={Wallet} />
            <ActionPendingLabel
              pending={historyState === "loading"}
              pendingLabel="正在读取额度…"
            >
              刷新额度
            </ActionPendingLabel>
          </button>
        </div>
      )}
      {!historyOnly && <p>{theme.description}</p>}
      <p>
        {historyOnly
          ? "回看已保存的原答、补答和反馈；继续作答请前往练习页。"
          : "作答和批改结果保存到本人网站账号。"}
      </p>
      <p>
        上传内容、题目和作答会按操作交给 <ModelProviderName />{" "}
        识别、出题或批改。内容仅本人可见，管理员查看会留记录。
      </p>
      {!historyOnly && (
        <>
          <p>
            开始会建立新练习；原有练习可从记录续答。已保存的文字作答可分批批改，空题和“不会”单独保留。
          </p>
          {mode === "synthetic" ? (
            <p role="note">
              模拟评分预览：结果仅用于开发验证，没有调用真实 AI。
            </p>
          ) : mode === "approved_live" ? (
            <p>AI 批改已启用，点击批改会将已保存的作答发送给模型。</p>
          ) : (
            <p>AI 评分尚未启用，可以保存并恢复本人的作答。</p>
          )}
        </>
      )}
    </details>
  );
  return (
    <section
      id="personal-practice"
      aria-label="我的私人练习"
      className={`private-learning-panel${historyOnly ? " learning-records" : ""}`}
    >
      {historyOnly ? (
        <h3 className={historyMaterialVersionId ? undefined : "sr-only"}>
          {historyMaterialVersionId ? "相关练习记录" : "最近练习记录"}
        </h3>
      ) : !initial && !openingReview ? (
        <h3>{theme.title}</h3>
      ) : null}
      {!historyOnly &&
        !openingReview &&
        initial?.provenance === "private_ocr" && (
          <p>
            题目依据 AI 识别的页面文字生成，识别结果未经人工核实，请对照原件。
          </p>
        )}
      {!historyOnly && recordInfo}
      {openingReview && (
        <ContentLoading
          label={
            reviewOpening ? "正在开启复习，题目仍在后台核对…" : "正在准备复习…"
          }
          rows={3}
          onRetry={
            startReviewError && reviewStartBasis
              ? () =>
                  void startReview(
                    reviewStartBasis.sessionId,
                    reviewStartBasis.answerId,
                  )
              : undefined
          }
        />
      )}
      {(error || startReviewError) && (
        <p role="alert">{startReviewError || error}</p>
      )}
      {startReviewError && reviewStartBasis && (
        <button
          type="button"
          onClick={() =>
            void startReview(
              reviewStartBasis.sessionId,
              reviewStartBasis.answerId,
            )
          }
        >
          <ControlIcon icon={Play} />
          重试开启复习
        </button>
      )}
      {sessionReadRecovery}
      {!historyOnly && historyError && <p role="alert">{historyError}</p>}
      {notice && <p role="status">{notice}</p>}
      {!openingReview && (
        <LearningProgressStatus
          session={session}
          requestPending={writing && operationRoute === "grade"}
          operationId={gradeOperationId}
          unconfirmedInput={Boolean(
            answer || (pending && operationRoute === "answer"),
          )}
        />
      )}
      {!openingReview && busy && (
        <p role="status">
          {writing
            ? "正在保存并核对练习，请稍候，无需重复提交。"
            : "正在读取练习记录，请稍候。"}
        </p>
      )}
      {!openingReview && pending && !conflict && (
        <button
          type="button"
          disabled={busy}
          {...actionPendingProps(busy)}
          onClick={() => void mutate()}
        >
          <ControlIcon icon={ScanSearch} />
          {reconcileLabel}
        </button>
      )}
      {!openingReview && conflict && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void recoverConflict()}
        >
          <ControlIcon icon={RefreshCw} />
          刷新当前练习并保留作答
        </button>
      )}
      {!openingReview &&
        withdrawnMaterialVersionId &&
        withdrawnMaterialVersionId === materialVersionId && (
          <div role="status">
            <p>资料当前不可用，关联题目暂时隐藏。作答草稿仍留在本页。</p>
            {onMaterial && (
              <button
                type="button"
                onClick={() => onMaterial(materialVersionId!)}
              >
                <ControlIcon icon={FolderSearch} />
                核对这份资料状态
              </button>
            )}
          </div>
        )}
      {!historyOnly && !openingReview && initial && (
        <fieldset
          hidden={initial.materialVersionId === withdrawnMaterialVersionId}
          disabled={locked}
          className="learning-question-picker"
        >
          <legend>
            选择本轮题目 · 可用 {available} 题
            {available > 20 ? "（每轮最多 20 题）" : ""}
          </legend>
          {checkRequest !== null && (
            <p role="status" className="learning-picker-status">
              {covered === null ? (
                <>
                  检测进度暂未读到，可自选题目。
                  <button
                    type="button"
                    onClick={() => setInitialRetry((n) => n + 1)}
                  >
                    <ControlIcon icon={RefreshCw} />
                    重试读取检测进度
                  </button>
                </>
              ) : covered.size === available ? (
                "本题集已全部检测，可选择题目重练。"
              ) : (
                `已检测 ${covered.size}/${available} 题 · 剩余 ${available - covered.size} 题。快捷选择只选未检测题，自选可重练。`
              )}
            </p>
          )}
          {resumePractice && (
            <div className="learning-resume-practice">
              <button
                type="button"
                disabled={locked}
                onClick={() => void restoreHistory(resumePractice.sessionId)}
              >
                <ControlIcon icon={Pencil} />
                继续上次作答
              </button>
              <span>{resumePractice.summary?.continuation?.detail}</span>
            </div>
          )}
          <div
            className="learning-round-options"
            role="group"
            aria-label="练习长度"
          >
            {[
              { label: "快速 3 题", count: 3, icon: Zap },
              { label: "标准 5 题", count: 5, icon: ListOrdered },
              { label: "长练习（最多 20 题）", count: 20, icon: Layers },
            ]
              .filter(
                (_, index, rounds) =>
                  quickQuestions.length > (rounds[index - 1]?.count ?? 0),
              )
              .map(({ label, count, icon }) => (
                <button
                  key={count}
                  type="button"
                  onClick={() => {
                    quickRound.current += 1;
                    setSelected(
                      quickQuestionSelection(
                        quickQuestions,
                        count,
                        quickRound.current,
                      ),
                    );
                  }}
                >
                  <ControlIcon icon={icon} />
                  {quickQuestions.length < count
                    ? `全部 ${quickQuestions.length} 题`
                    : label}
                </button>
              ))}
            <button
              type="button"
              onClick={() => {
                setSelected([]);
                if (questionList.current) questionList.current.open = true;
                customQuestions.current?.focus();
              }}
            >
              <ControlIcon icon={ListChecks} />
              自选题目
            </button>
          </div>
          <p role="status" className="learning-picker-status">
            {selected.length === 0 ? "请至少选择 1 题再开始。" : null}
          </p>
          <button
            type="button"
            ref={startControl}
            className="learning-start-practice"
            data-first-practice="start-practice"
            disabled={locked || selected.length === 0}
            {...actionPendingProps(busy && operationRoute === "open")}
            onClick={() =>
              void mutate("open", {
                source: {
                  materialVersionId: initial.materialVersionId,
                  setId: initial.setId,
                  setRevision: initial.revision,
                  questionIds: initial.questions
                    .filter((q) => selected.includes(q.questionId))
                    .map((q) => q.questionId),
                },
              })
            }
          >
            <ControlIcon icon={Play} />
            <ActionPendingLabel
              pending={busy && operationRoute === "open"}
              pendingLabel={
                theme.key === "recall"
                  ? "正在准备作答…"
                  : `正在${theme.startButton}…`
              }
            >
              {theme.key === "recall"
                ? `开始作答 · ${selected.length} 题`
                : theme.startButton}
            </ActionPendingLabel>
          </button>
          <details ref={questionList} className="learning-question-list">
            <DisclosureSummary>
              已选 {selected.length} 题 · 查看题目
            </DisclosureSummary>
            <p>
              {checkRequest === null
                ? "快捷选择均匀覆盖题集；再次点击可选择另一组。也可手动调整。"
                : "可勾选本轮要检测的题目，已检测的题目也可以重练。"}
            </p>
            <p role="status">
              本轮 {selected.length} 题 · 可用 {initial.questions.length} 题
            </p>
            <div ref={customQuestions} tabIndex={-1}>
              {initial.questions.map((q, index) => (
                <label key={q.questionId} style={{ display: "block" }}>
                  <input
                    type="checkbox"
                    checked={selected.includes(q.questionId)}
                    disabled={
                      locked ||
                      (!selected.includes(q.questionId) &&
                        selected.length >= 20)
                    }
                    onChange={(event) =>
                      setSelected((ids) =>
                        event.target.checked
                          ? [...ids, q.questionId]
                          : ids.filter((id) => id !== q.questionId),
                      )
                    }
                  />
                  第 {index + 1} 题：<StudyText>{q.prompt}</StudyText>
                </label>
              ))}
            </div>
          </details>
        </fieldset>
      )}
      {!historyOnly &&
        !openingReview &&
        !preparationManaged &&
        !initial &&
        materialVersionId &&
        materialVersionId !== withdrawnMaterialVersionId &&
        (initialState === "loading" ? (
          <p role="status">正在读取此课件的回忆题…</p>
        ) : initialState === "failed" ? (
          <div role="alert">
            <p>回忆题读取失败，暂时无法判断是否有可用题目。</p>
            <button
              type="button"
              disabled={locked}
              onClick={() => setInitialRetry((value) => value + 1)}
            >
              <ControlIcon icon={RefreshCw} />
              重试读取回忆题
            </button>
          </div>
        ) : (
          <div className="learning-empty-next" role="status">
            <p>这份资料还没有可用的回忆题，无需重新上传。</p>
            {onPrepareQuestions ? (
              <Button type="button" onClick={onPrepareQuestions}>
                <ControlIcon icon={Sparkles} />
                前往准备回忆题
              </Button>
            ) : (
              <>
                <p>题目准备入口暂不可用。</p>
                {onMaterial && (
                  <button
                    type="button"
                    onClick={() => onMaterial(materialVersionId)}
                  >
                    <ControlIcon icon={ArrowLeft} />
                    返回这份资料
                  </button>
                )}
              </>
            )}
          </div>
        ))}
      {scopedHistory.map((entry) => {
        const message = archives.items.get(entry.sessionId)?.reviewNotice;
        if (!message || (drillHistory && entry.mode !== "drill")) return null;
        return (
          <p key={entry.sessionId} role="alert">
            {entry.summary?.materialTitle &&
              `《${entry.summary.materialTitle}》`}
            {message}
          </p>
        );
      })}
      {historyCard && (
        <SavedPracticeDialog
          principal={principal}
          csrfToken={csrfToken}
          tasks={tasks}
          onMaterial={onMaterial}
          onPrepareReview={onPrepareReview}
          key={historyCard.sessionId}
          entry={historyCard}
          entryButton={cardEntry}
          session={
            session?.sessionId === historyCard.sessionId ? session : null
          }
          busy={busy}
          writing={writing}
          pending={pending}
          error={error}
          recovery={
            <>
              {pending && !conflict && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void mutate().then((value) => {
                      if (value?.state === "archived") setHistoryCard(null);
                    })
                  }
                >
                  <ControlIcon icon={ScanSearch} />
                  {reconcileLabel}
                </button>
              )}
              {conflict && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void recoverConflict()}
                >
                  <ControlIcon icon={RefreshCw} />
                  刷新当前练习并保留作答
                </button>
              )}
            </>
          }
          onClose={() => setHistoryCard(null)}
          onViewReport={
            onViewReport
              ? () => {
                  setHistoryCard(null);
                  viewReport(historyCard.sessionId, session ?? undefined);
                }
              : undefined
          }
          onRetry={() => void restoreHistory(historyCard.sessionId, true, true)}
          onFollowup={
            onFollowup
              ? (basis) => {
                  setHistoryCard(null);
                  onFollowup(basis);
                }
              : undefined
          }
          onContinue={() => {
            if (
              !session ||
              session.sessionId !== historyCard.sessionId ||
              session.state !== "active" ||
              session.readOnly
            )
              return;
            setHistoryCard(null);
            if (onContinue)
              onContinue(
                session.sessionId,
                session.mode === "drill" ? "drill" : "recall",
              );
            else {
              interactedSincePracticeRequest.current = false;
              setFocused(true);
              onSessionOpen?.(session.sessionId);
            }
          }}
          onDelete={(reviews) => {
            if (session && !answer && !focusDraft && !writing && !pending) {
              deleteHistoryRecord(
                {
                  ...historyCard,
                  revision: session.revision,
                },
                reviews,
              );
              setHistoryCard(null);
            } else setNotice("请先保存当前作答，再删除这条记录。");
          }}
          onRestore={() => {
            if (mutationInput)
              void mutate("restore", mutationInput).then((value) => {
                if (value?.state === "active") {
                  archives.forget(value.sessionId);
                  setHistoryCard(null);
                }
              });
          }}
        />
      )}
      <HistoryContainer
        aria-label="本人练习历史"
        className="learning-history"
        {...(!historyOnly ? { open: true } : {})}
      >
        {historyOnly && history.length === 50 && !olderExhausted && (
          <p role="status">
            {restoring && !olderError && historyState !== "failed"
              ? "正在恢复之前加载的较早记录…"
              : "每次最多读取 50 条记录。可在列表末尾加载更早记录。"}
          </p>
        )}
        {!historyOnly && <DisclosureSummary>最近保存的作答</DisclosureSummary>}
        {!visibleHistory.length && historyState === "ready" && !restoring && (
          <div className="learning-history-empty">
            <p>{showDeleted ? "暂无练习记录。" : "暂无可见的练习记录。"}</p>
            {onStartPractice && (
              <Button type="button" disabled={locked} onClick={onStartPractice}>
                <ControlIcon icon={Play} />
                开始练习
              </Button>
            )}
          </div>
        )}
        {historyOnly && historyError && <p role="alert">{historyError}</p>}
        <div className="learning-history-toolbar">
          {historyOnly && visibleHistory.length > 0 && (
            <input
              type="search"
              className="folio-search"
              ref={journalInput}
              placeholder="搜索课件或状态"
              aria-label="在已加载的记录中查找课件"
              value={journalSearch}
              onChange={(e) => setJournalSearch(e.target.value)}
            />
          )}
          <div className="record-sort-note">
            {visibleHistory.length > 0 && (
              <p className="learning-history-note" role="status">
                按最近更新排序
                {historyOnly &&
                  (journalTerms.length > 0 || recordScope !== "all") &&
                  ` · 显示 ${foundHistory.length} / ${visibleHistory.length} 条`}
              </p>
            )}
          </div>
          <div className="learning-history-controls">
            {presentation !== "practice" && (
              <label className="record-trash" title="显示回收站记录">
                <input
                  type="checkbox"
                  aria-label="显示回收站记录"
                  checked={showDeleted}
                  onChange={(event) => {
                    setShowDeleted(event.target.checked);
                    if (event.target.checked) {
                      setRecordScope("all");
                      setJournalSearch("");
                    }
                  }}
                />{" "}
                {historyOnly ? (
                  <>
                    <Trash2 size={18} aria-hidden="true" />
                    <span>回收站</span>
                  </>
                ) : (
                  "显示回收站记录"
                )}
              </label>
            )}
            <button
              type="button"
              disabled={locked}
              {...actionPendingProps(historyState === "loading")}
              aria-label={
                historyState === "loading" ? "正在刷新…" : "刷新练习列表"
              }
              onClick={() => void reloadHistory()}
            >
              <ControlIcon icon={RefreshCw} />
              <ActionPendingLabel
                pending={historyState === "loading"}
                pendingLabel="正在刷新…"
              >
                {historyOnly ? "刷新" : "刷新练习列表"}
              </ActionPendingLabel>
            </button>
          </div>
        </div>
        {historyState === "loading" &&
          (visibleHistory.length ||
          (historyOnly && history !== unread && history.length === 0) ? (
            <p role="status">正在更新练习列表…</p>
          ) : (
            <ContentLoading label="正在读取练习列表" layout="records" />
          ))}
        {Array.from(archives.items.values()).some(
          (item) => item.phase === "pending",
        ) && <p role="status">正在将练习移入回收站…</p>}
        {historyState === "idle" && visibleHistory.length === 0 && (
          <p>练习列表尚未读取完整，可刷新查看已保存记录。</p>
        )}
        {historyOnly && visibleHistory.length > 0 && (
          <StudioFilterBar
            collapsibleMobile={false}
            className="studio-flow-record-tools"
            filters={
              <ChoiceBar
                label="按练习进度查看"
                value={recordScope}
                onChange={setRecordScope}
                options={[
                  {
                    value: "all",
                    label: "全部",
                    count: searchedHistory.length,
                  },
                  {
                    value: "unfinished",
                    label: "待继续",
                    count: searchedHistory.filter(
                      (e) => recordGroup(e) === "unfinished",
                    ).length,
                  },
                  {
                    value: "ended",
                    label: "已结束",
                    count: searchedHistory.filter(
                      (e) => recordGroup(e) === "ended",
                    ).length,
                  },
                  {
                    value: "feedback",
                    label: "已批改",
                    count: searchedHistory.filter(
                      (e) => recordGroup(e) === "feedback",
                    ).length,
                  },
                  {
                    value: "check",
                    label: "异常",
                    count: searchedHistory.filter(
                      (e) => recordGroup(e) === "check",
                    ).length,
                  },
                ]}
              />
            }
          />
        )}
        {visibleHistory.length > 0 && !foundHistory.length && !restoring && (
          <div className="learning-history-empty">
            <p role="status">已加载的记录中没有匹配项。</p>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setRecordScope("all");
                setJournalSearch("");
                journalInput.current?.focus();
              }}
            >
              {recordScope === "all" ? "清空搜索" : "清除筛选与搜索"}
            </Button>
          </div>
        )}
        {visibleHistory.length > 0 && (
          <StudioLedger divided={false}>
            {foundHistory.map((entry) => (
              <li
                key={entry.sessionId}
                className="learning-history-card studio-flow-record"
                data-group={recordGroup(entry)}
              >
                <div className="learning-history-card-heading">
                  <h5
                    tabIndex={
                      (entry.summary?.materialTitle?.length ?? 0) > 80
                        ? 0
                        : undefined
                    }
                    title={entry.summary?.materialTitle ?? undefined}
                  >
                    {entry.summary?.materialTitle ?? "已保存的练习"}
                  </h5>
                  <StatusPill
                    tone={
                      recordGroup(entry) === "check"
                        ? "warning"
                        : recordGroup(entry) === "feedback"
                          ? "primary"
                          : "neutral"
                    }
                    className="learning-history-status"
                    data-status={entry.summary?.status}
                  >
                    {entry.summary?.status
                      ? learningHistoryStatusLabels[entry.summary.status]
                      : "状态待核对"}
                  </StatusPill>
                </div>
                <p className="learning-history-meta">
                  <span>{historyModeLabel(entry)}</span>
                  {entry.summary?.followupState && entry.state === "active" && (
                    <strong>
                      {followupStateLabel(entry.summary.followupState)}
                    </strong>
                  )}
                  {entry.summary?.followupPrompt && (
                    <span className="followup-record-prompt">
                      {entry.summary.followupPrompt}
                    </span>
                  )}
                  {Boolean(entry.summary?.incorrectQuestions) && (
                    <span>答错 {entry.summary!.incorrectQuestions} 题</span>
                  )}
                  <span>
                    {entry.summary
                      ? `已答 ${entry.summary.answeredQuestions}/${entry.summary.totalQuestions} 题`
                      : "作答进度暂不可用"}
                  </span>
                  {Boolean(entry.summary?.dontKnowQuestions) && (
                    <span>不会 {entry.summary!.dontKnowQuestions} 题</span>
                  )}
                  {entry.summary?.gradedQuestions !== undefined && (
                    <>
                      <span>已批改 {entry.summary.gradedQuestions} 题</span>
                      {entry.summary.answeredQuestions >
                        entry.summary.gradedQuestions && (
                        <span>
                          {entry.summary.status === "partial" &&
                          entry.summary.continuation?.action === "resume"
                            ? "待批改"
                            : pendingGradeLabel(entry.summary.status)}{" "}
                          {entry.summary.answeredQuestions -
                            entry.summary.gradedQuestions}{" "}
                          题
                        </span>
                      )}
                    </>
                  )}
                  {entry.summary?.dontKnowQuestions !== undefined &&
                    entry.summary.answeredQuestions +
                      entry.summary.dontKnowQuestions <
                      entry.summary.totalQuestions && (
                      <span>
                        未作答{" "}
                        {entry.summary.totalQuestions -
                          entry.summary.answeredQuestions -
                          entry.summary.dontKnowQuestions}{" "}
                        题
                      </span>
                    )}
                  <time dateTime={entry.updatedAt}>
                    更新于{" "}
                    {new Date(entry.updatedAt).toLocaleString("zh-CN", {
                      timeZone: "Asia/Shanghai",
                      hour12: false,
                    })}
                  </time>
                  {entry.state === "archived" && <span>已删除</span>}
                </p>
                {entry.summary && !entry.summary.sourceAvailable && (
                  <p>原资料当前不可用于继续练习，原答与结果仍保留。</p>
                )}
                {entry.summary?.sourceAvailable && entry.summary.readOnly && (
                  <p>对应资料已更新或暂不可用，这份记录仅供查看。</p>
                )}
                {entry.summary?.status === "unknown" &&
                entry.state === "active" ? (
                  <div className="record-response-note">
                    <span>答案已保存。系统自动查询，不重复扣题。</span>
                  </div>
                ) : (
                  entry.summary &&
                  entry.summary.totalQuestions > 0 && (
                    <progress
                      className="studio-flow-progress"
                      aria-label="已作答题数"
                      value={entry.summary.answeredQuestions}
                      max={entry.summary.totalQuestions}
                    />
                  )
                )}
                <div className="history-row-actions">
                  {historyOnly &&
                    onContinue &&
                    (!entry.mode || entry.mode === "recall") &&
                    entry.state === "active" &&
                    entry.summary?.sourceAvailable &&
                    !entry.summary.readOnly &&
                    (entry.summary.status === "partial" ||
                      entry.summary.status === "not_known") &&
                    recordGroup(entry) === "unfinished" &&
                    entry.summary.continuation?.action === "resume" && (
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => {
                          if (!privatePracticeBlocked())
                            onContinue(entry.sessionId, "recall");
                        }}
                      >
                        <ControlIcon icon={Pencil} />
                        {entry.summary.continuation.actionLabel}
                      </button>
                    )}
                  {historyOnly &&
                    onFollowup &&
                    (entry.mode === "recall" || !entry.mode) &&
                    entry.state === "active" &&
                    entry.summary?.sourceAvailable &&
                    !entry.summary.readOnly &&
                    (followupCount(entry) === undefined
                      ? Boolean(
                          entry.summary.gradedQuestions ||
                          entry.summary.hasFeedback ||
                          entry.summary.incorrectQuestions,
                        )
                      : followupCount(entry)! > 0) && (
                      <button
                        type="button"
                        disabled={
                          locked ||
                          Boolean(followupRead && !followupRead.message)
                        }
                        onClick={() => void startHistoryFollowup(entry)}
                      >
                        <ControlIcon icon={Pencil} />
                        {followupRead?.id === entry.sessionId &&
                        !followupRead.message
                          ? "正在核对追问资格…"
                          : followupCount(entry) === undefined
                            ? "核对追问资格"
                            : `继续追问 · ${followupCount(entry)} 题`}
                      </button>
                    )}
                  {followupRead?.id === entry.sessionId &&
                    followupRead.message && (
                      <span role="status">{followupRead.message}</span>
                    )}
                  {entry.mode === "drill" &&
                    entry.state === "active" &&
                    entry.summary &&
                    !entry.summary.readOnly &&
                    entry.summary.status !== "graded" &&
                    onContinue && (
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => {
                          if (!privatePracticeBlocked())
                            onContinue(entry.sessionId, "drill");
                        }}
                      >
                        <ControlIcon icon={Pencil} />
                        {entry.summary.followupState === "ended"
                          ? "查看已结束的练习"
                          : ["unknown", "queued", "grading", "failed"].includes(
                                entry.summary.status ?? "",
                              )
                            ? "查看检查进度"
                            : "继续错题追问"}
                      </button>
                    )}
                  <button
                    className="learning-history-open"
                    type="button"
                    disabled={locked}
                    onClick={(event) => {
                      if (
                        entry.state !== "archived" &&
                        onViewReport &&
                        (entry.summary?.hasFeedback ||
                          [
                            "queued",
                            "grading",
                            "failed",
                            "unknown",
                            "cancelled",
                            "partial",
                            "not_known",
                          ].includes(entry.summary?.status ?? ""))
                      ) {
                        viewReport(entry.sessionId, session ?? undefined);
                        return;
                      }
                      cardEntry.current = event.currentTarget;
                      setHistoryCard(entry);
                      void restoreHistory(entry.sessionId, true, true);
                    }}
                  >
                    {entry.summary?.status === "not_known" &&
                    entry.mode !== "drill" ? (
                      <>
                        <ControlIcon icon={Eye} />
                        回看原题
                      </>
                    ) : ["partial", "not_known"].includes(
                        entry.summary?.status ?? "",
                      ) ? (
                      <>
                        <ControlIcon icon={Eye} />
                        查看本轮结果
                      </>
                    ) : entry.summary?.hasFeedback ? (
                      <>
                        <ControlIcon icon={ClipboardCheck} />
                        查看批改报告
                      </>
                    ) : entry.summary?.status === "awaiting_answers" &&
                      entry.state === "active" &&
                      entry.summary?.sourceAvailable !== false &&
                      !entry.summary?.readOnly &&
                      entry.mode !== "drill" ? (
                      <>
                        <ControlIcon icon={Pencil} />
                        继续作答
                      </>
                    ) : [
                        "queued",
                        "grading",
                        "failed",
                        "unknown",
                        "cancelled",
                      ].includes(entry.summary?.status ?? "") ? (
                      <>
                        <ControlIcon icon={ScanSearch} />
                        查看批改状态
                      </>
                    ) : (
                      <>
                        <ControlIcon icon={FileText} />
                        查看作答记录
                      </>
                    )}
                  </button>
                  {(entry.state === "active" ||
                    ["failed", "conflict"].includes(
                      archives.items.get(entry.sessionId)?.phase ?? "",
                    )) && (
                    <details
                      className="history-more"
                      open={
                        ["failed", "conflict"].includes(
                          archives.items.get(entry.sessionId)?.phase ?? "",
                        ) || undefined
                      }
                    >
                      <DisclosureSummary>更多操作</DisclosureSummary>
                      {archives.items.get(entry.sessionId)?.queue.hasPending ||
                      archives.items.get(entry.sessionId)?.phase ===
                        "conflict" ? (
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => deleteHistoryRecord(entry)}
                        >
                          核对移入结果
                        </button>
                      ) : (
                        <PracticeArchiveAction
                          disabled={locked}
                          principal={principal}
                          readOnly={entry.summary?.readOnly ?? true}
                          sessionId={entry.sessionId}
                          materialVersionId={entry.summary?.materialVersionId}
                          tasks={tasks}
                          onConfirm={(reviews) =>
                            deleteHistoryRecord(entry, reviews)
                          }
                        />
                      )}
                    </details>
                  )}
                </div>
                {archives.items.get(entry.sessionId)?.message && (
                  <p role="alert">
                    {archives.items.get(entry.sessionId)?.message}
                  </p>
                )}
              </li>
            ))}
          </StudioLedger>
        )}
        {presentation !== "practice" &&
          history.length === 50 &&
          !olderExhausted && (
            <button
              type="button"
              disabled={locked || olderLoading}
              onClick={() => void loadOlderHistory()}
            >
              <ControlIcon icon={History} />
              {olderLoading ? "正在读取较早记录…" : "加载更早记录"}
            </button>
          )}
        {olderError && <p role="alert">{olderError}</p>}
      </HistoryContainer>
      {historyOnly && recordInfo}
      {session && !historyCard && presentation === "inline" && (
        <div
          hidden={Boolean(
            withdrawnMaterialVersionId &&
            session.source.selection.materialVersionId ===
              withdrawnMaterialVersionId,
          )}
          aria-label="当前个人练习"
          className="learning-current"
        >
          <p>
            {session.mode === "drill" ? "错题追问 · " : "回忆练习 · "}
            {session.state === "archived"
              ? session.readOnly
                ? "此练习已移入回收站，请先恢复关联资料。"
                : "此练习已移入回收站，可在保留期内恢复。"
              : historyOnly
                ? "已保存的练习与反馈。"
                : "逐题作答并保存。"}
          </p>
          {!historyOnly && (
            <label>
              选择题目{" "}
              <select
                value={questionId}
                disabled={locked}
                onChange={(event) => {
                  if (event.target.value === questionId || !allowReplacement())
                    return;
                  setQuestionId(event.target.value);
                  setAnswer("");
                  setNotice("");
                }}
              >
                {session.source.questions.map((q, index) => (
                  <option key={q.questionId} value={q.questionId}>
                    第 {index + 1} 题
                  </option>
                ))}
              </select>
            </label>
          )}
          {!historyOnly && question && (
            <p className="learning-question">
              <StudyText>{session.guided?.prompt || question.prompt}</StudyText>
            </p>
          )}
          {historyOnly ? (
            <div className="learning-answer-history">
              <PracticeAnswerHistory
                session={session}
                locked={locked}
                onFollowup={onFollowup}
              />
              {onContinue && (
                <button
                  type="button"
                  disabled={locked || session.readOnly}
                  onClick={() =>
                    onContinue(
                      session.sessionId,
                      session.mode === "drill" ? "drill" : "recall",
                    )
                  }
                >
                  <ControlIcon icon={BookOpen} />
                  去练习页继续
                </button>
              )}
            </div>
          ) : (
            latestAnswer && (
              <div className="learning-saved-answer">
                <h4>最近保存的本人作答</h4>
                <p style={{ whiteSpace: "pre-wrap" }}>
                  <StudyText>{latestAnswer.text}</StudyText>
                </p>
                {latestAnswer.grade?.formatIssues?.length ? (
                  <p>反馈格式异常，成绩待核对。原答已保留。</p>
                ) : (
                  latestAnswer.grade && (
                    <div className="learning-grade-advance" ref={gradeAdvance}>
                      <p className="learning-grade">
                        评分：
                        {
                          {
                            correct: "正确",
                            partial: "部分正确",
                            incorrect: "需要修正",
                          }[latestAnswer.grade.verdict]
                        }
                        。<StudyText>{latestAnswer.grade.feedback}</StudyText>
                      </p>
                      {(() => {
                        const index = session.source.questions.findIndex(
                          (item) => item.questionId === questionId,
                        );
                        const following = session.source.questions[index + 1];
                        if (following)
                          return (
                            <button
                              type="button"
                              className="practice-advance"
                              disabled={locked}
                              onClick={() => {
                                if (!allowReplacement()) return;
                                setQuestionId(following.questionId);
                                setAnswer("");
                                setNotice("");
                              }}
                            >
                              <ControlIcon icon={ArrowRight} />
                              下一题
                            </button>
                          );
                        if (onViewReport)
                          return (
                            <button
                              type="button"
                              className="practice-advance"
                              disabled={locked}
                              onClick={() =>
                                viewReport(session.sessionId, session)
                              }
                            >
                              <ControlIcon icon={ClipboardCheck} />
                              查看报告
                            </button>
                          );
                        return (
                          <button
                            type="button"
                            className="practice-advance"
                            disabled={locked}
                            onClick={() => onSessionClose?.()}
                          >
                            <ControlIcon icon={SquareStop} />
                            结束
                          </button>
                        );
                      })()}
                    </div>
                  )
                )}
              </div>
            )
          )}
          {session.readOnly && (
            <p role="status">
              材料资格已更新。这份历史作答只读，请从当前可靠题重新开设练习。
            </p>
          )}
          {session.job?.state === "queued" &&
            session.job.authorizationRevision &&
            principal.grantRevision &&
            session.job.authorizationRevision !== principal.grantRevision && (
              <p role="status">
                账号状态已更新，本次批改可能已中断。请先核对进度，取消排队后再重新提交。
              </p>
            )}
          {!historyOnly && (
            <>
              <label>
                我的新作答{" "}
                <AnswerContext
                  prompt={session.guided?.prompt || question?.prompt || ""}
                >
                  <textarea
                    className="learning-answer"
                    value={answer}
                    maxLength={8000}
                    disabled={
                      locked || session.state !== "active" || session.readOnly
                    }
                    onChange={(event) => setAnswer(event.target.value)}
                  />
                </AnswerContext>
              </label>
              <div className="private-learning-actions">
                <button
                  type="button"
                  disabled={
                    locked ||
                    session.state !== "active" ||
                    session.readOnly ||
                    !question ||
                    !answer.trim()
                  }
                  onClick={() =>
                    mutationInput &&
                    void mutate("answer", {
                      ...mutationInput,
                      questionId,
                      answer,
                    })
                  }
                >
                  <ControlIcon icon={Save} />
                  保存本题作答
                </button>
                <button
                  type="button"
                  disabled={locked || mode === "disabled" || !gradeable}
                  onClick={() =>
                    mutationInput && void mutate("grade", mutationInput)
                  }
                >
                  <ControlIcon icon={Send} />
                  {mode === "synthetic"
                    ? "模拟批改已保存作答"
                    : "AI 批改已保存作答"}
                </button>
                {session.job?.state === "unknown" ? (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() =>
                      mutationInput && void mutate("cancel", mutationInput)
                    }
                  >
                    <ControlIcon icon={SquareStop} />
                    结束等待并保留作答
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={locked || !grading}
                    onClick={() =>
                      mutationInput && void mutate("cancel", mutationInput)
                    }
                  >
                    <ControlIcon icon={X} />
                    取消当前批改
                  </button>
                )}
                {session.state === "archived" ? (
                  <button
                    type="button"
                    disabled={locked || session.readOnly}
                    onClick={() =>
                      mutationInput && void mutate("restore", mutationInput)
                    }
                  >
                    <ControlIcon icon={Undo2} />
                    恢复练习
                  </button>
                ) : (
                  <PracticeArchiveAction
                    disabled={locked || archiveBlockedByGrade(session.job)}
                    readOnly={Boolean(session.readOnly)}
                    principal={principal}
                    sessionId={session.sessionId}
                    materialVersionId={
                      session.source.selection.materialVersionId
                    }
                    tasks={tasks}
                    onConfirm={(reviews) =>
                      deleteHistoryRecord(
                        {
                          sessionId: session.sessionId,
                          revision: session.revision,
                          state: session.state,
                          createdAt: session.createdAt,
                          updatedAt: session.updatedAt,
                        },
                        reviews,
                      )
                    }
                  />
                )}
                {session.state !== "archived" &&
                  archiveBlockedByGrade(session.job) && (
                    <>
                      <p role="status">{learningArchiveBlockedMessage}</p>
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => void restoreHistory(session.sessionId)}
                      >
                        <ControlIcon icon={RefreshCw} />
                        刷新当前练习
                      </button>
                    </>
                  )}
              </div>
              {session.job?.state === "unknown" ? (
                <p role="status" className="learning-job-state">
                  系统暂未查到反馈，答案已保存。结束等待不会重复提交。
                </p>
              ) : session.job?.delivery === "possibly_sent" ? (
                <p role="status" className="learning-job-state">
                  系统还没收到反馈，已暂停重复提交。
                </p>
              ) : session.job?.state === "failed" &&
                session.job.delivery === "not_sent" &&
                sameAnswersAsUncertainJob(
                  session.job,
                  gradableAnswers(session),
                  session.answers,
                ) ? (
                <p role="status" className="learning-job-state">
                  上次检查暂未返回结果，提交新版本会占用新的批改额度。
                </p>
              ) : session.job?.state === "failed" &&
                session.job.delivery === "not_sent" ? (
                <p role="status" className="learning-job-state">
                  本轮批改未发送，已保存和当前作答仍保留。核对剩余额度后可重试。
                </p>
              ) : grading ? (
                <p role="status" className="learning-job-state">
                  批改处理中，可稍后重新打开此练习核对结果。
                </p>
              ) : null}
            </>
          )}
        </div>
      )}
    </section>
  );
}
