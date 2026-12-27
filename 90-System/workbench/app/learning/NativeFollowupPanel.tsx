"use client";
import { RuledTextarea, StudioActionBar } from "@/components/ui/studio";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { ModelProviderName } from "../../components/model-provider-name";
import {
  ArrowLeft,
  BookOpen,
  CircleHelp,
  Cloud,
  Eye,
  Flag,
  FolderOpen,
  History,
  Lock,
  MessageCircleQuestion,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ScanSearch,
  Send,
  Undo2,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { reconcileRead } from "../../lib/read-reconciliation";
import { StudyText } from "../../components/StudyText";
import { ActionPendingLabel } from "../../components/action-control";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import { createPortal } from "react-dom";
import {
  CONTRACT_VERSION,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  readDeviceResult,
  writeDeviceResult,
  removeDeviceResult,
  registerResultQuery,
  refreshResultQuery,
} from "../../lib/device-result-cache";
import {
  guidedSubmissionSchema,
  type GuidedSubmission,
  isGuidedUnknownAnswer,
  learningArchiveBlockedMessage,
  type FollowupCheck,
  type Answer,
} from "../../lib/learning/domain";
import type {
  FollowupCandidate,
  LearningSession,
} from "../../lib/learning/domain";
import {
  defaultGuidedTarget,
  sameGuidedTarget,
} from "../../lib/learning/guided-answers";
import {
  FollowupCompletion,
  FollowupHint,
  FollowupRevision,
} from "./FollowupRevision";
import { followupStateLabel } from "../../lib/learning/history-status";
import { LeavePromptCoordinator } from "../../lib/leave-prompt.mjs";
import { useTemporaryLearningQuota } from "../../hooks/use-temporary-learning-quota";
import {
  canUsePrivateLearning,
  createLearningClient,
  LearningClientError,
  ConfirmedUnsentGrade,
  RejectedUnsentGrade,
  LearningMutationQueue,
  validatedLearningSession,
  type LearningHistory,
  type LearningMutationInput,
  type LearningRoute,
  type PracticeRemaining,
} from "../../lib/learning/client";
import {
  sameFollowupBasis,
  type FollowupBasis,
  type FollowupContext,
} from "../../lib/learning/followup-context";
import { useRetainedState } from "../../hooks/use-retained-state";
import "./native-followup.css";
import { learningProgress } from "../../lib/learning/progress";
import { subscribeForegroundResume } from "../../lib/foreground-resume";

type Props = {
  principal: TrustedPrincipal;
  csrfToken: string;
  mode: "disabled" | "synthetic" | "approved_live";
  practiceSessionId?: string;
  materialVersionId?: string;
  practiceRequestId?: number;
  followupBasis?: FollowupBasis;
  startFromReport?: boolean;
  invalidFollowupTarget?: boolean;
  onSessionOpen?: (sessionId: string, advance?: boolean) => void;
  onOriginal?: (basis: FollowupBasis) => void;
  materialName?: (id: string) => string | undefined;
  onSessionClose?: () => void;
  onBack?: () => void;
  backLabel?: string;
  active?: boolean;
  onProtectionChange?: (value: boolean, content?: string) => void;
};
type Scope = {
  controller: AbortController;
  client: ReturnType<typeof createLearningClient>;
  queue: LearningMutationQueue;
  read: number;
  mode: Props["mode"];
};
const FOLLOWUP_CONTEXT_TIMEOUT_MS = 8000;
const inProgressChoiceReason = "当前追问进行中，选择稍后继续或结束后可换题";
const contextReadAborted = (failure: unknown) =>
  (failure instanceof LearningClientError && failure.code === "ABORTED") ||
  (failure instanceof DOMException &&
    (failure.name === "AbortError" || failure.name === "TimeoutError"));
const uncertain = (value: LearningSession) =>
  value.job?.state === "unknown" ||
  value.job?.delivery === "possibly_sent" ||
  value.job?.failureCode === "GRADE_UNCERTAIN";
const grading = (value: LearningSession) =>
  !!value.job && ["queued", "running", "validated"].includes(value.job.state);
const stamp = (value: string) =>
  new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });

export function NativeFollowupPanel(props: Props) {
  // The entry stays visible when it cannot be used, the same lock pattern
  // as the understanding entry on the material card: a disabled control
  // with a Lock icon and the reason, instead of disappearing silently.
  const accountId =
    props.principal.kind === "account" ? props.principal.accountId : null;
  const lockReason =
    !accountId || !props.csrfToken
      ? "请登录后再使用"
      : !canUsePrivateLearning(props.principal)
        ? "当前账号未开放精细追问"
        : "";
  if (lockReason || !accountId)
    return (
      <section
        className="native-followup"
        aria-label="精细追问"
        hidden={props.active === false}
      >
        <header className="followup-header">
          <h3>一次弄懂一个小问题</h3>
        </header>
        <div className="followup-actions">
          <button type="button" disabled title={lockReason}>
            <ControlIcon icon={Lock} />
            精细追问
          </button>
        </div>
        <p className="followup-caption">{lockReason}</p>
      </section>
    );
  return (
    <BoundFollowupPanel
      key={JSON.stringify([
        props.principal,
        props.csrfToken,
        props.materialVersionId,
      ])}
      {...props}
      accountId={accountId}
    />
  );
}
function BoundFollowupPanel({
  accountId,
  principal,
  csrfToken,
  mode,
  practiceSessionId,
  materialVersionId,
  practiceRequestId = 0,
  followupBasis,
  startFromReport = false,
  invalidFollowupTarget = false,
  onSessionOpen,
  onOriginal,
  materialName,
  onSessionClose,
  onBack,
  backLabel = "返回回忆练习",
  active = true,
  onProtectionChange,
}: Props & { accountId: string }) {
  const navigation = useRef({ active, practiceRequestId, onSessionOpen });
  useLayoutEffect(() => {
    navigation.current = { active, practiceRequestId, onSessionOpen };
  }, [active, practiceRequestId, onSessionOpen]);
  const scopeRef = useRef<Scope | null>(null),
    working = useRef(false);
  const pendingRoute = useRef<LearningRoute | null>(null);
  const [operationRoute, setOperationRoute] = useState<LearningRoute | null>(
    null,
  );
  const gradeUncertain = useRef(false);
  const retainedGrade = useRef<{
    sessionId: string;
    questionId: string;
    answerId?: string;
    answerIndex?: number;
    operationId: string;
    expectedRevision: string;
    confirmedBaseAnswerId?: string;
  } | null>(null);
  const unreadableGradeMarker = useRef<string | null>(null);
  const [gradeMarkerUnreadable, setGradeMarkerUnreadable] = useState(false);
  const requested = useRef("");
  const openedFromReport = useRef("");
  const [reportSession, setReportSession] = useState("");
  const [checks, setChecks] = useState<Record<string, FollowupCheck>>({});
  const [checkingAnswer, setCheckingAnswer] = useState<string | null>(null);
  const previouslyActive = useRef(active);
  const leave = useRef(new LeavePromptCoordinator());
  const [candidates, setCandidates] = useState<FollowupCandidate[]>([]);
  const [followupCursor, setFollowupCursor] = useState<
    import("../../lib/learning/domain").FollowupCursor | null
  >(null);
  const [moreFollowupsLoading, setMoreFollowupsLoading] = useState(false);
  const [historyCursor, setHistoryCursor] = useState<
    import("../../lib/learning/domain").FollowupHistoryCursor | null
  >(null);
  const [moreHistoryLoading, setMoreHistoryLoading] = useState(false);
  const [history, , beginHistoryRead] = useRetainedState<LearningHistory>(
    "learning:followup-history",
    [],
  );
  const [session, setSession] = useState<LearningSession | null>(null);
  const [focusPaused, setFocusPaused] = useState(false);
  const [contextRetry, setContextRetry] = useState(0);
  const [selectedHistoryBasis, setSelectedHistoryBasis] =
    useState<FollowupBasis | null>(null);
  const pendingOpenSession = useRef<string | null>(null);
  const [parentContext, setParentContext] = useState<{
    key: string;
    state: "loading" | "ready" | "unavailable" | "failed";
    timedOut?: boolean;
    value?: FollowupContext;
  } | null>(null);
  const [gradeOperationId, setGradeOperationId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [targetOverride, setTargetOverride] = useState<GuidedSubmission>();
  const [confirmed, setConfirmed] = useState(false);
  const defaultTarget = defaultGuidedTarget(session?.answers ?? []);
  const staleTarget =
    targetOverride?.mode === "supplement" &&
    !sameGuidedTarget(targetOverride, defaultTarget);
  // A previous partial grade must not relabel a queued full rewrite as a
  // supplement while that new version is still waiting for feedback.
  const submittedVersion = session?.answers.at(-1);
  const target = staleTarget
    ? { mode: "full" as const }
    : (targetOverride ??
      (submittedVersion && !submittedVersion.grade
        ? submittedVersion.guidedSubmission
        : undefined) ??
      defaultTarget);
  const draftSynced =
    !!session?.guidedDraft &&
    !session.guidedDraft.paused &&
    draft === session.guidedDraft.text &&
    sameGuidedTarget(target, session.guidedDraft.target);
  const draftProtected = !!draft && !draftSynced;
  const [localDraftSaved, setLocalDraftSaved] = useState(false);
  const [cachedRead, setCachedRead] = useState(false);
  const cachedReadRef = useRef(false);
  const mutationVersion = useRef(0);
  const foregroundRead = useRef<string | null>(null);
  const sessionRef = useRef<LearningSession | null>(null);
  const restorePosition = useRef<number | null>(null);
  const interactedSinceSessionRead = useRef(false);
  useLayoutEffect(() => {
    if (!active) return;
    const markInteraction = () => {
      interactedSinceSessionRead.current = true;
      restorePosition.current = null;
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
  }, [active]);
  const draftKey = useCallback(
    (id: string) => `learning:followup-draft:${accountId}:${id}`,
    [accountId],
  );
  const gradeKey = (id: string) => `learning:followup-grade:${accountId}:${id}`;
  const clearRetainedGrade = (id: string) => {
    try {
      sessionStorage.removeItem(gradeKey(id));
    } catch {
      /* keep the confirmed server state */
    }
    if (retainedGrade.current?.sessionId === id) retainedGrade.current = null;
  };
  const retainDraft = useCallback(
    (value: LearningSession, text: string, choice?: GuidedSubmission) => {
      try {
        const key = draftKey(value.sessionId);
        if (text) {
          const allKeys = Object.keys(sessionStorage).filter((entry) =>
            entry.startsWith(`learning:followup-draft:${accountId}:`),
          );
          if (
            allKeys.length >= 20 ||
            allKeys.some((k) => k.endsWith(":expired"))
          ) {
            const entries = allKeys
              .map((entry) => {
                try {
                  return {
                    key: entry,
                    updatedAt:
                      JSON.parse(sessionStorage.getItem(entry) || "null")
                        ?.updatedAt || 0,
                  };
                } catch {
                  return { key: entry, updatedAt: 0 };
                }
              })
              .sort((a, b) => a.updatedAt - b.updatedAt);
            for (const entry of entries) {
              if (Date.now() - entry.updatedAt >= 86400000)
                sessionStorage.removeItem(entry.key);
            }
            const retained = entries.filter(
              (entry) =>
                sessionStorage.getItem(entry.key) !== null && entry.key !== key,
            );
            while (retained.length >= 20)
              sessionStorage.removeItem(retained.shift()!.key);
          }
          sessionStorage.setItem(
            key,
            JSON.stringify({
              text,
              materialVersionId: value.source.selection.materialVersionId,
              questionId: value.guided?.questionId,
              target: choice,
              scroll: window.scrollY,
              updatedAt: Date.now(),
            }),
          );
        } else sessionStorage.removeItem(key);
        setLocalDraftSaved(Boolean(text));
      } catch {
        setLocalDraftSaved(false);
      }
    },
    [accountId, draftKey],
  );

  useEffect(() => {
    if (!active || !session?.sessionId) return;
    const key = `learning:followup-draft:${accountId}:${session.sessionId}`;
    const positionKey = `learning:followup-position:${accountId}:${session.sessionId}`;
    let scrollTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingScroll = 0;
    const savePosition = () => {
      scrollTimer = null;
      try {
        const raw = sessionStorage.getItem(key);
        if (raw)
          sessionStorage.setItem(
            key,
            JSON.stringify({ ...JSON.parse(raw), scroll: pendingScroll }),
          );
        if (sessionRef.current?.sessionId === session.sessionId)
          sessionStorage.setItem(
            positionKey,
            JSON.stringify({
              scroll: pendingScroll,
              revision: sessionRef.current.revision,
            }),
          );
      } catch {
        /* Storage may be unavailable; the in-memory draft remains. */
      }
    };
    const retainPosition = () => {
      pendingScroll = window.scrollY;
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(savePosition, 150);
    };
    const beforeLeaving = () => {
      if (scrollTimer) clearTimeout(scrollTimer);
      pendingScroll = window.scrollY;
      savePosition();
    };
    window.addEventListener("scroll", retainPosition, { passive: true });
    window.addEventListener("pagehide", beforeLeaving);
    return () => {
      window.removeEventListener("pagehide", beforeLeaving);
      if (scrollTimer) {
        clearTimeout(scrollTimer);
        savePosition();
      }
      window.removeEventListener("scroll", retainPosition);
    };
  }, [active, accountId, session?.sessionId]);
  useEffect(() => {
    const clear = () => {
      try {
        for (const key of Object.keys(sessionStorage))
          if (
            key.startsWith("learning:followup-draft:") ||
            key.startsWith("learning:followup-position:")
          )
            sessionStorage.removeItem(key);
      } catch {
        /* Cache clearing never blocks sign-out. */
      }
      setDraft("");
      setTargetOverride(undefined);
      setConfirmed(false);
      setLocalDraftSaved(false);
      if (cachedReadRef.current) {
        setSession(null);
        sessionRef.current = null;
      }
      cachedReadRef.current = false;
      setCachedRead(false);
    };
    window.addEventListener("workbench-device-cache-cleared", clear);
    return () =>
      window.removeEventListener("workbench-device-cache-cleared", clear);
  }, []);
  const [remaining, setRemaining] = useState<PracticeRemaining | null>(null);
  const temporaryQuota = useTemporaryLearningQuota(
    remaining?.temporaryUnlimitedUntil,
  );
  const [busy, setBusy] = useState(false),
    [pendingControl, setPendingControl] = useState<string | null>(null),
    [pending, setPending] = useState(false),
    [conflict, setConflict] = useState(false);
  const [refreshLoading, setRefreshLoading] = useState(false);
  const refreshRequest = useRef<{
    scope: Scope;
    read: number;
    promise: Promise<void>;
  } | null>(null);
  const [loaded, setLoaded] = useState(false),
    [error, setError] = useState(""),
    [conflictSessionId, setConflictSessionId] = useState<string | null>(null),
    [refreshError, setRefreshError] = useState(""),
    [notice, setNotice] = useState("");
  const [statusReadError, setStatusReadError] = useState("");
  const [statusReadRetry, setStatusReadRetry] = useState(0);
  const live = useCallback(
    (scope: Scope) =>
      !scope.controller.signal.aborted && scopeRef.current === scope,
    [],
  );
  const readSession = useCallback(
    (scope: Scope, id: string) => {
      // Bound only GETs. A slow read must release navigation without aborting
      // or changing the delivery semantics of a queued save/check operation.
      const version = mutationVersion.current;
      return createLearningClient({
        accountId,
        csrfToken,
        signal: AbortSignal.any([
          scope.controller.signal,
          AbortSignal.timeout(15000),
        ]),
        onRemaining: (value) => {
          if (live(scope) && version === mutationVersion.current)
            setRemaining(value);
        },
      }).session(id);
    },
    [accountId, csrfToken, live],
  );
  const readFollowupContext = useCallback(
    (scope: Scope, sessionId: string, answerId: string, signal: AbortSignal) =>
      createLearningClient({
        accountId,
        csrfToken,
        signal: AbortSignal.any([
          scope.controller.signal,
          signal,
          AbortSignal.timeout(FOLLOWUP_CONTEXT_TIMEOUT_MS),
        ]),
      }).readFollowupContext(sessionId, answerId),
    [accountId, csrfToken],
  );
  useEffect(() => {
    onProtectionChange?.(
      draftProtected || busy || pending,
      JSON.stringify({ sessionId: session?.sessionId, draft, pending, busy }),
    );
  }, [
    draft,
    draftProtected,
    busy,
    pending,
    session?.sessionId,
    onProtectionChange,
  ]);
  useEffect(() => () => onProtectionChange?.(false), [onProtectionChange]);
  const refresh = useCallback(
    async (scope: Scope) => {
      const existing = refreshRequest.current;
      if (existing?.scope === scope && existing.read === scope.read)
        return existing.promise;
      const read = ++scope.read;
      const current = () => live(scope) && read === scope.read;
      if (!current()) return;
      setRefreshError("");
      setRefreshLoading(true);
      // Only these reads are bounded; save/check operations keep their own queue.
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 15000);
      const reader = createLearningClient({
        accountId,
        csrfToken,
        signal: AbortSignal.any([scope.controller.signal, controller.signal]),
        onRemaining: (value) => {
          if (current()) setRemaining(value);
        },
      });
      const failed = () => {
        if (current())
          setRefreshError(
            "追问或最近记录尚未读取完整。已有内容保留，可重试读取。",
          );
      };
      let historyPageCursor:
        import("../../lib/learning/domain").FollowupHistoryCursor | null = null;
      const promise = Promise.all([
        reader.followupsPage(materialVersionId).then((value) => {
          if (!current()) return;
          setCandidates(value.candidates);
          setFollowupCursor(value.nextCursor);
          setLoaded(true);
        }, failed),
        reconcileRead(
          beginHistoryRead,
          async () => {
            const page = await reader.followupHistoryPage(materialVersionId);
            historyPageCursor = page.nextCursor;
            return page.history;
          },
          current,
        )
          .then(() => {
            if (current()) setHistoryCursor(historyPageCursor);
          })
          .catch(failed),
      ])
        .then(() => {})
        .finally(() => {
          window.clearTimeout(timeout);
          if (current()) setRefreshLoading(false);
          if (
            refreshRequest.current?.read === read &&
            refreshRequest.current.scope === scope
          )
            refreshRequest.current = null;
        });
      refreshRequest.current = { scope, read, promise };
      return promise;
    },
    [live, beginHistoryRead, accountId, csrfToken, materialVersionId],
  );
  useEffect(() => {
    const controller = new AbortController();
    const client = createLearningClient({
      accountId,
      csrfToken,
      signal: controller.signal,
      onRemaining: setRemaining,
    });
    const scope: Scope = {
      controller,
      client,
      queue: new LearningMutationQueue(client),
      read: 0,
      mode: "disabled",
    };
    scopeRef.current = scope;
    return () => {
      controller.abort();
      if (scopeRef.current === scope) scopeRef.current = null;
    };
    // History refresh must not recreate this scope. Doing so aborts an in-flight
    // grade when the page hides or the history loader identity changes.
  }, [accountId, csrfToken]);
  const currentInProgress = Boolean(
    session?.state === "active" &&
    !session.followupState &&
    session.guided?.state !== "passed",
  );
  const targetDiffers = Boolean(
    followupBasis &&
    session?.guided &&
    !sameFollowupBasis(followupBasis, session.guided.basis),
  );
  const leaveSession = useCallback(() => {
    sessionRef.current = null;
    requested.current = "";
    pendingOpenSession.current = null;
    setSelectedHistoryBasis(null);
    setSession(null);
    setDraft("");
    setTargetOverride(undefined);
    setConfirmed(false);
    setNotice("");
    setStatusReadError("");
    setError("");
    setConflictSessionId(null);
  }, []);
  // Release a finished/paused editor before reading another report question.
  // Never display that question's context alongside the previous answer.
  const changingQuestion =
    active &&
    targetDiffers &&
    !practiceSessionId &&
    !invalidFollowupTarget &&
    !currentInProgress &&
    !busy &&
    !pending &&
    !cachedRead &&
    !draftProtected;
  useEffect(() => {
    if (!changingQuestion) return;
    let current = true;
    void Promise.resolve().then(() => {
      if (current && !working.current) leaveSession();
    });
    return () => {
      current = false;
    };
  }, [changingQuestion, leaveSession]);
  // An active answer keeps its own context when a different feedback is selected.
  // The requested basis remains pending until the user finishes that answer.
  const contextBasis =
    session?.guided?.basis ?? followupBasis ?? selectedHistoryBasis;
  const contextSessionId = contextBasis?.sessionId;
  const contextAnswerId = contextBasis?.answerId;
  const contextKey =
    contextSessionId && contextAnswerId
      ? `${contextSessionId}:${contextAnswerId}`
      : "";
  const context = parentContext?.key === contextKey ? parentContext : null;
  // The candidate and history reads do not depend on the original-question
  // context, so they run as soon as the panel is active instead of waiting
  // for the context read (which can take up to 8 seconds to time out).
  useEffect(() => {
    const scope = scopeRef.current;
    if (!active || !scope) return;
    let visible = true;
    void Promise.resolve().then(() => {
      if (visible && live(scope)) return refresh(scope);
    });
    return () => {
      visible = false;
    };
  }, [active, live, refresh]);
  useEffect(() => {
    if (scopeRef.current) scopeRef.current.mode = mode;
  }, [mode]);
  useEffect(() => {
    const scope = scopeRef.current;
    if (
      !active ||
      !scope ||
      changingQuestion ||
      !contextSessionId ||
      !contextAnswerId
    )
      return;
    let visible = true;
    const controller = new AbortController();
    const key = `${contextSessionId}:${contextAnswerId}`;
    void Promise.resolve().then(async () => {
      if (!visible || !live(scope)) return;
      setParentContext({ key, state: "loading" });
      try {
        const value = await readFollowupContext(
          scope,
          contextSessionId,
          contextAnswerId,
          controller.signal,
        );
        if (!visible || !live(scope)) return;
        setParentContext(
          value
            ? { key, state: "ready", value }
            : { key, state: "unavailable" },
        );
      } catch (failure) {
        if (visible && live(scope))
          setParentContext({
            key,
            state: "failed",
            timedOut: contextReadAborted(failure),
          });
      }
    });
    return () => {
      visible = false;
      controller.abort();
    };
  }, [
    active,
    changingQuestion,
    contextSessionId,
    contextAnswerId,
    contextRetry,
    live,
    readFollowupContext,
  ]);
  useEffect(() => {
    if (
      !active ||
      !session ||
      context?.state === "loading" ||
      (contextKey && !context) ||
      restorePosition.current === null
    )
      return;
    const position = restorePosition.current;
    const frame = requestAnimationFrame(() => {
      if (
        !interactedSinceSessionRead.current &&
        restorePosition.current === position
      )
        window.scrollTo(0, position);
      restorePosition.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [active, session, context, contextKey]);
  const rememberSession = (value: LearningSession, advance = false) => {
    requested.current = `${navigation.current.practiceRequestId}:${value.sessionId}`;
    // A completed background read/open may update retained memory, but must not
    // navigate back after the user has hidden this panel or changed modes.
    if (navigation.current.active)
      navigation.current.onSessionOpen?.(value.sessionId, advance);
  };
  const accept = (
    value: LearningSession,
    scope: Scope,
    clearDraft = false,
    confirmed = true,
  ) => {
    if (value.mode !== "drill" || !value.guided)
      throw new LearningClientError("INVALID_RESPONSE");
    if (!live(scope)) return;
    cachedReadRef.current = !confirmed;
    setCachedRead(!confirmed);
    if (confirmed)
      writeDeviceResult(accountId, `followup:${value.sessionId}`, value);
    const previous = sessionRef.current;
    const changed = previous?.sessionId !== value.sessionId;
    if (changed) {
      setChecks({});
      setFocusPaused(false);
      unreadableGradeMarker.current = null;
      setGradeMarkerUnreadable(false);
    }
    sessionRef.current = value;
    setSession(value);
    if (confirmed && (changed || !retainedGrade.current)) {
      try {
        const rawMarker = sessionStorage.getItem(gradeKey(value.sessionId));
        const stored = rawMarker === null ? null : JSON.parse(rawMarker);
        if (
          stored &&
          stored.sessionId === value.sessionId &&
          stored.questionId === value.guided.questionId &&
          typeof stored.operationId === "string" &&
          /^[0-9a-f-]{36}$/i.test(stored.operationId) &&
          typeof stored.expectedRevision === "string" &&
          /^[0-9a-f-]{36}$/i.test(stored.expectedRevision)
        ) {
          if (
            value.job &&
            value.job.operationId === stored.operationId &&
            (!stored.answerId ||
              value.job?.answerIds.includes(stored.answerId)) &&
            (stored.answerIndex === undefined ||
              value.job.answerIds.includes(
                value.answers[stored.answerIndex]?.answerId,
              ))
          )
            clearRetainedGrade(value.sessionId);
          else {
            retainedGrade.current = stored;
            pendingRoute.current = "grade";
            setOperationRoute("grade");
            setGradeOperationId(stored.operationId);
            setPending(true);
          }
        } else if (rawMarker !== null) {
          unreadableGradeMarker.current = value.sessionId;
          setGradeMarkerUnreadable(true);
        }
      } catch {
        unreadableGradeMarker.current = value.sessionId;
        setGradeMarkerUnreadable(true);
      }
    }
    if (!grading(value)) setStatusReadError("");
    if (previous?.revision !== value.revision) setConfirmed(false);
    const promoted = value.answers.at(-1);
    const submitted =
      !changed &&
      previous?.guidedDraft &&
      !value.guidedDraft &&
      value.job &&
      value.job.operationId !== previous.job?.operationId &&
      value.job.answerIds.length === 1 &&
      promoted?.answerId === value.job.answerIds[0] &&
      promoted.text === previous.guidedDraft.text &&
      promoted.guidedSubmission &&
      sameGuidedTarget(
        promoted.guidedSubmission,
        previous.guidedDraft.target,
      ) &&
      (!draftProtected || draft === promoted.text);
    if (clearDraft || submitted) {
      setTargetOverride(undefined);
      setDraft("");
      retainDraft(value, "");
      restorePosition.current = null;
    } else if (
      changed ||
      (confirmed && !draftProtected && previous?.revision !== value.revision)
    ) {
      const saved = value.guidedDraft?.paused ? undefined : value.guidedDraft;
      setDraft(saved?.text ?? "");
      setTargetOverride(saved?.target);
      setLocalDraftSaved(false);
      try {
        const position = JSON.parse(
          sessionStorage.getItem(
            `learning:followup-position:${accountId}:${value.sessionId}`,
          ) || "null",
        );
        if (
          changed &&
          position?.revision === value.revision &&
          Number.isFinite(position.scroll) &&
          !interactedSinceSessionRead.current
        )
          restorePosition.current = Math.max(0, position.scroll);
        const cached = JSON.parse(
          sessionStorage.getItem(draftKey(value.sessionId)) || "null",
        );
        if (
          cached &&
          typeof cached.text === "string" &&
          cached.text.length <= 8000 &&
          (!cached.materialVersionId ||
            cached.materialVersionId ===
              value.source.selection.materialVersionId) &&
          (!cached.questionId ||
            cached.questionId === value.guided.questionId) &&
          Number.isFinite(cached.updatedAt) &&
          Date.now() - cached.updatedAt < 86400000 &&
          value.state === "active" &&
          value.guided?.state !== "passed"
        ) {
          // Matching text alone does not prove this local edit was saved.
          const stored = guidedSubmissionSchema.safeParse(cached.target);
          const stale =
            stored.success &&
            stored.data.mode === "supplement" &&
            !sameGuidedTarget(stored.data, defaultGuidedTarget(value.answers));
          setTargetOverride(stored.success ? stored.data : { mode: "full" });
          setDraft(cached.text);
          setLocalDraftSaved(true);
          setNotice(
            stale
              ? "原答已有更新，旧草稿已保留。请核对后选择补充或完整重答。"
              : "已恢复本标签页草稿，请核对后保存到云端。",
          );
          if (
            Number.isFinite(cached.scroll) &&
            !interactedSinceSessionRead.current
          )
            restorePosition.current = Math.max(0, cached.scroll);
        }
      } catch {
        /* A corrupt/unavailable local cache never blocks cloud reads. */
      }
    }
  };
  const acceptLatest = useRef(accept);
  useLayoutEffect(() => {
    acceptLatest.current = accept;
  });
  const sessionId = session?.sessionId;
  useEffect(() => {
    const scope = scopeRef.current;
    if (!scope || !sessionId) return;
    return registerResultQuery(
      accountId,
      `followup:${sessionId}`,
      async () => {
        const version = mutationVersion.current;
        if (working.current && foregroundRead.current !== sessionId)
          throw new LearningClientError("UNAVAILABLE");
        const value = await readSession(scope, sessionId);
        if (!live(scope) || version !== mutationVersion.current)
          throw new LearningClientError("UNAVAILABLE");
        return value;
      },
      (value) => {
        if (
          live(scope) &&
          sessionRef.current?.sessionId === sessionId &&
          !working.current
        )
          acceptLatest.current(value, scope);
      },
    );
  }, [accountId, sessionId, live, readSession]);
  const jobState = session?.job?.state;
  const jobOperationId = session?.job?.operationId;
  useEffect(() => {
    const scope = scopeRef.current;
    if (
      !active ||
      !scope ||
      !sessionId ||
      !jobState ||
      !["queued", "running", "validated"].includes(jobState) ||
      cachedRead
    )
      return;
    let watching = true;
    let failures = 0;
    let stopped = false;
    let pollCount = 0;
    let timer: ReturnType<typeof setTimeout>;
    let deadline = Date.now() + 180000;
    const current = () => watching && live(scope);
    const schedule = () => {
      if (!current()) return;
      const delay = pollCount === 0 ? 800 : pollCount === 1 ? 1500 : 3000;
      pollCount++;
      timer = setTimeout(read, delay);
    };
    const read = async () => {
      if (!current()) return;
      if (Date.now() >= deadline) {
        stopped = true;
        setStatusReadError(
          "批改仍未确认完成，请点击“读取已有批改结果”继续核对。",
        );
        return;
      }
      if (
        document.visibilityState !== "visible" ||
        working.current ||
        scope.queue.hasPending
      ) {
        schedule();
        return;
      }
      try {
        // The existing query shares one GET and rejects replies from before a
        // mutation. Its listener retains local input while accepting feedback.
        const version = mutationVersion.current;
        const value = await refreshResultQuery<LearningSession>(
          accountId,
          `followup:${sessionId}`,
        );
        if (!current()) return;
        if (!value) throw new LearningClientError("UNAVAILABLE");
        if (
          !working.current &&
          version === mutationVersion.current &&
          sessionRef.current?.sessionId === sessionId &&
          sessionRef.current !== value
        )
          // Clearing queries also removes their listeners. A manual recovery
          // can register a fresh loader for this same session, so accept its
          // subsequent confirmed GETs even without the original listener.
          acceptLatest.current(value, scope);
        setStatusReadError("");
        failures = 0;
        schedule();
      } catch {
        if (!current()) return;
        if (++failures < 3) schedule();
        else {
          stopped = true;
          setStatusReadError(
            "批改状态读取中断，作答仍保留。请点击“读取已有批改结果”重试。",
          );
        }
      }
    };
    const resumeRead = () => {
      if (!current() || !stopped || document.visibilityState !== "visible")
        return;
      stopped = false;
      failures = 0;
      deadline = Date.now() + 180000;
      setStatusReadError("");
      schedule();
    };
    const stopResume = subscribeForegroundResume((event) => {
      if (event.reason === "focus") return;
      if (event.reason === "online" || event.visible) resumeRead();
    });
    timer = setTimeout(read, 1500);
    return () => {
      watching = false;
      clearTimeout(timer);
      stopResume();
    };
  }, [
    active,
    accountId,
    sessionId,
    jobOperationId,
    jobState,
    cachedRead,
    statusReadRetry,
    live,
  ]);
  const run = async (
    action: (scope: Scope) => Promise<void>,
    control = "action",
  ) => {
    const scope = scopeRef.current;
    if (!scope || working.current) return;
    working.current = true;
    scope.read++;
    beginPending(() => {
      setRefreshLoading(false);
      setBusy(true);
      setPendingControl(control);
      setError("");
      setConflictSessionId(null);
      setStatusReadError("");
      setRefreshError("");
      setNotice("");
    });
    let resumeConflictId: string | null = null;
    try {
      await action(scope);
    } catch (failure) {
      if (failure instanceof ConfirmedUnsentGrade && live(scope)) {
        accept(failure.session, scope);
        clearRetainedGrade(failure.session.sessionId);
        gradeUncertain.current = false;
      }
      if (failure instanceof RejectedUnsentGrade && sessionRef.current) {
        clearRetainedGrade(sessionRef.current.sessionId);
        gradeUncertain.current = false;
      }
      if (
        pendingRoute.current === "grade" &&
        failure instanceof LearningClientError &&
        failure.code === "GRADE_UNCERTAIN"
      )
        gradeUncertain.current = true;
      if (
        failure instanceof LearningClientError &&
        failure.code === "REVISION_CONFLICT" &&
        pendingRoute.current === "open"
      )
        resumeConflictId = failure.conflictSessionId ?? null;
      if (live(scope))
        setError(
          failure instanceof RejectedUnsentGrade
            ? failure.code === "MODEL_DISABLED"
              ? "批改当前不可用，作答已保存；本次检查未发送。"
              : "当前作答不能提交检查，已保存的内容仍保留；本次检查未发送。"
            : failure instanceof Error &&
                (failure.message === "FOLLOWUP_STORAGE_UNAVAILABLE" ||
                  failure.message === "FOLLOWUP_OPERATION_UNREADABLE")
              ? failure.message === "FOLLOWUP_STORAGE_UNAVAILABLE"
                ? "无法保留检查状态，请启用浏览器存储后重试；本次检查尚未发送。"
                : "这次检查的本地标记无法读取，作答已保留，可以重试。"
              : failure instanceof LearningClientError &&
                  failure.code === "ARCHIVE_BLOCKED"
                ? learningArchiveBlockedMessage
                : failure instanceof ConfirmedUnsentGrade
                  ? "作答已保留，请查询本次结果，核对发送状态和额度。"
                  : gradeUncertain.current
                    ? "检查发送状态尚不确定，作答与原操作已保留。核对操作将只读取已有结果，不会重发检查。"
                    : failure instanceof LearningClientError &&
                        failure.code === "SOURCE_UNAVAILABLE" &&
                        pendingRoute.current === "open"
                      ? "这道题的追问当前不可用，可能已有更新反馈、已完成追问或来源已变化。原反馈与原操作仍保留，未改开其他题。"
                      : failure instanceof LearningClientError &&
                          failure.code === "REVISION_CONFLICT" &&
                          pendingRoute.current === "open"
                        ? resumeConflictId
                          ? "这道题已有未完成的追问。正在打开待确认记录核对状态，不会重新发送检查。"
                          : "这道题可能已有未完成的追问，或反馈刚刚发生变化。请从最近追问记录继续。"
                        : scope.queue.hasConflict
                          ? "练习状态已变化，草稿已保留。请只读刷新当前练习，核对后再保存。"
                          : scope.queue.hasPending || retainedGrade.current
                            ? "批改请求尚未确认。请重试核对，不会重复扣额度。"
                            : failure instanceof LearningClientError &&
                                failure.code === "INVALID_INPUT" &&
                                pendingRoute.current === "grade"
                              ? "已保留作答，请核对这次检查的状态。"
                              : failure instanceof LearningClientError &&
                                  failure.code === "USAGE_LIMIT"
                                ? "批改额度不足，已保存的作答仍会保留，请稍后再检查。"
                                : "此次读取或操作未完成，当前作答已保留，请重试。",
        );
    } finally {
      working.current = false;
      if (live(scope)) {
        const stillPending = scope.queue.hasPending || !!retainedGrade.current;
        setBusy(false);
        setPendingControl(null);
        setPending(stillPending);
        setConflict(scope.queue.hasConflict);
        if (resumeConflictId) setConflictSessionId(resumeConflictId);
        if (!stillPending) {
          pendingRoute.current = null;
          setOperationRoute(null);
        }
      }
    }
  };
  const commit = async (
    scope: Scope,
    route: LearningRoute,
    input: LearningMutationInput,
  ) => {
    mutationVersion.current++;
    if ("sessionId" in input)
      removeDeviceResult(accountId, `followup:${input.sessionId}`);
    pendingRoute.current = route;
    setOperationRoute(route);
    if (route === "grade") gradeUncertain.current = false;
    let operationId: string | undefined;
    if (route === "grade" && "sessionId" in input) {
      if (unreadableGradeMarker.current === input.sessionId)
        throw new Error("FOLLOWUP_OPERATION_UNREADABLE");
      const current = sessionRef.current;
      if (!current?.guided || current.sessionId !== input.sessionId)
        throw new LearningClientError("INVALID_INPUT");
      operationId = crypto.randomUUID();
      const record = {
        sessionId: input.sessionId,
        questionId: current.guided.questionId,
        // Draft promotion allocates its answer id on the server. The
        // previous answer is the basis, never the submitted supplement.
        ...(current.guidedDraft
          ? { answerIndex: current.answers.length }
          : { answerId: current.answers.at(-1)?.answerId }),
        operationId,
        expectedRevision: input.expectedRevision,
        ...("confirmedBaseAnswerId" in input && input.confirmedBaseAnswerId
          ? { confirmedBaseAnswerId: input.confirmedBaseAnswerId }
          : {}),
      };
      try {
        sessionStorage.setItem(
          gradeKey(input.sessionId),
          JSON.stringify(record),
        );
      } catch {
        throw new Error("FOLLOWUP_STORAGE_UNAVAILABLE");
      }
      retainedGrade.current = record;
    }
    const work = scope.queue.perform(
      route,
      input,
      route === "grade" ? { operationId, backgroundGrade: true } : undefined,
    );
    setGradeOperationId(
      route === "grade" ? scope.queue.pendingOperationId : null,
    );
    const result = await work;
    if (route === "grade") clearRetainedGrade(result.session.sessionId);
    if (live(scope)) setGradeOperationId(null);
    if (
      route === "open" &&
      "basis" in input &&
      input.basis &&
      !sameFollowupBasis(result.session.guided?.basis, input.basis)
    )
      throw new LearningClientError("INVALID_RESPONSE");
    accept(result.session, scope, route === "grade");
    return result.session;
  };
  const allowReplacement = () => {
    if (!draftProtected) return true;
    leave.current.set("followup", true, [
      { id: session?.sessionId || "draft", content: draft },
    ]);
    const allowed = leave.current.request({
      sources: ["followup"],
      destructive: true,
      message: "当前补答尚未保存，切换会丢弃这份输入。是否继续？",
      confirm: (message: string) => window.confirm(message),
    });
    if (!allowed) setNotice("已保留当前补答，请先保存再切换。");
    return allowed;
  };
  const loadSession = async (id: string) => {
    if (
      id !== session?.sessionId &&
      session?.state === "active" &&
      !session.followupState &&
      session.guided?.state !== "passed"
    ) {
      setNotice("请先选择稍后继续或结束，再切换其他追问。");
      return;
    }
    if (
      working.current ||
      pending ||
      (id !== session?.sessionId && !allowReplacement())
    )
      return;
    interactedSinceSessionRead.current = false;
    restorePosition.current = null;
    await run(async (scope) => {
      try {
        if (!session) {
          const cached = readDeviceResult<unknown>(accountId, `followup:${id}`);
          if (cached) {
            try {
              const value = validatedLearningSession(
                { contractVersion: CONTRACT_VERSION, session: cached },
                accountId,
                id,
              );
              accept(value, scope, false, false);
            } catch {
              removeDeviceResult(accountId, `followup:${id}`);
            }
          }
        }
        foregroundRead.current = id;
        const unregister = registerResultQuery(
          accountId,
          `followup:${id}`,
          async () => {
            const version = mutationVersion.current;
            if (working.current && foregroundRead.current !== id)
              throw new LearningClientError("UNAVAILABLE");
            const value = await readSession(scope, id);
            if (!live(scope) || version !== mutationVersion.current)
              throw new LearningClientError("UNAVAILABLE");
            return value;
          },
        );
        const value = await refreshResultQuery<LearningSession>(
          accountId,
          `followup:${id}`,
        ).finally(() => {
          unregister();
          foregroundRead.current = null;
        });
        if (value) {
          accept(value, scope);
          // Explicit recovery may confirm the same queued/running revision.
          // Resume bounded watching even when the persisted phase is unchanged.
          if (live(scope) && grading(value))
            setStatusReadRetry((previous) => previous + 1);
          if (live(scope) && id !== practiceSessionId) rememberSession(value);
        }
      } catch (failure) {
        leave.current.shown.clear();
        throw failure;
      }
    });
  };
  useEffect(() => {
    // Prop selection is consumed once; hiding or mode changes preserve the queue.
    const request = `${practiceRequestId}:${practiceSessionId}`;
    if (
      !active ||
      !practiceSessionId ||
      requested.current === request ||
      busy ||
      pending
    )
      return;
    if (followupBasis && (!context || context.state === "loading")) return;
    requested.current = request;
    void Promise.resolve().then(() => loadSession(practiceSessionId));
  });
  useEffect(() => {
    const id = pendingOpenSession.current;
    if (!id) return;
    if (contextKey && (!context || context.state === "loading")) return;
    pendingOpenSession.current = null;
    void loadSession(id);
  }, [context, contextKey]);
  useEffect(() => {
    if (
      !active ||
      !conflictSessionId ||
      session?.sessionId === conflictSessionId ||
      working.current ||
      pending
    )
      return;
    void loadSession(conflictSessionId);
  }, [active, conflictSessionId, session?.sessionId, pending]);
  useEffect(() => {
    const resumed = active && !previouslyActive.current;
    previouslyActive.current = active;
    if (resumed)
      void Promise.resolve().then(() => {
        if (navigation.current.active) setFocusPaused(false);
      });
    if (
      resumed &&
      session &&
      !targetDiffers &&
      (!practiceSessionId || practiceSessionId === session.sessionId) &&
      !working.current &&
      !pending
    )
      void loadSession(session.sessionId);
  });
  const writable =
    !!session &&
    session.state === "active" &&
    !session.readOnly &&
    !session.followupState &&
    session.guided?.state !== "passed";
  const submittedAnswer = (value: LearningSession) =>
    value.answers.find((a) => value.job?.answerIds.includes(a.answerId));
  const matchesFailedVersion = (value: LearningSession, text: string) => {
    const original = submittedAnswer(value);
    return (
      !!original && !original.grade && original.text.trim() === text.trim()
    );
  };
  const retryVerified = (value: LearningSession) => {
    const original = submittedAnswer(value);
    const check = original && checks[original.answerId];
    return (
      !!check &&
      check.operationId === value.job?.operationId &&
      check.sessionId === value.sessionId &&
      check.usage.delivery === "not_sent" &&
      check.usage.accounting === "none" &&
      check.usage.questions === 0
    );
  };
  const canGrade = (value: LearningSession, text = "") =>
    mode !== "disabled" &&
    principal.kind === "account" &&
    principal.capabilities.includes("own:learning:grade") &&
    !gradeMarkerUnreadable &&
    value.state === "active" &&
    !value.readOnly &&
    !value.followupState &&
    (!matchesFailedVersion(
      value,
      text.trim() || value.answers.at(-1)?.text || "",
    ) ||
      retryVerified(value)) &&
    !grading(value) &&
    value.guided?.state !== "passed";
  const saveDraft = async (
    scope: Scope,
    value: LearningSession,
    text: string,
    markUnknown = false,
  ) => {
    if (
      markUnknown &&
      isGuidedUnknownAnswer(value.answers.at(-1)) &&
      (!value.guidedDraft || value.guidedDraft.paused)
    )
      return value;
    if (
      !markUnknown &&
      value.guidedDraft &&
      !value.guidedDraft.paused &&
      value.guidedDraft.text === text &&
      sameGuidedTarget(target, value.guidedDraft.target)
    )
      return value;
    const saved = await commit(scope, "answer", {
      sessionId: value.sessionId,
      expectedRevision: value.revision,
      questionId: value.guided!.questionId,
      answer: markUnknown ? "" : text,
      ...(markUnknown
        ? { answerKind: "dont_know" as const }
        : { draft: true, guidedSubmission: target }),
    });
    if (live(scope)) {
      if (
        !markUnknown &&
        (saved.guidedDraft?.text !== text ||
          !sameGuidedTarget(saved.guidedDraft.target, target))
      )
        throw new LearningClientError("INVALID_RESPONSE");
      retainDraft(saved, "");
      try {
        sessionStorage.setItem(
          `learning:followup-position:${accountId}:${saved.sessionId}`,
          JSON.stringify({ scroll: window.scrollY, revision: saved.revision }),
        );
      } catch {
        /* Saving a draft does not depend on scroll storage. */
      }
      if (markUnknown) {
        setDraft("");
        setTargetOverride(undefined);
        setConfirmed(false);
      }
    }
    return saved;
  };
  const submit = (check: boolean, text = draft, markUnknown = false) => {
    if (check && session && !text.trim() && retry)
      text = submittedAnswer(session)?.text ?? "";
    if (
      !session ||
      !writable ||
      pending ||
      (check &&
        (!canGrade(session, text) ||
          !text.trim() ||
          staleTarget ||
          (target.mode === "supplement" && !confirmed)))
    )
      return;
    void run(
      async (scope) => {
        let saved = session;
        if (check) {
          // A later round may have replaced session.job. Check any earlier
          // ungraded copy before saving or submitting the same words again.
          const current = session.answers.at(-1);
          const words = (text || current?.text || "").trim();
          for (const prior of session.answers) {
            if (
              prior.grade ||
              !prior.text.trim() ||
              prior.text.trim() !== words ||
              session.job?.answerIds.includes(prior.answerId) ||
              current === prior
            )
              continue;
            const proof = await scope.client.followupCheck(
              session.sessionId,
              prior,
            );
            if (!live(scope)) return;
            if (
              proof &&
              (proof.usage.delivery !== "not_sent" ||
                proof.usage.accounting !== "none" ||
                proof.usage.questions !== 0)
            ) {
              setChecks((prev) => ({ ...prev, [prior.answerId]: proof }));
              setNotice(
                "相同原答已有检查记录。请展开该版核对结果和用量，或改写后另交一版。",
              );
              return;
            }
          }
        }
        if (text.trim()) saved = await saveDraft(scope, session, text);
        if (!live(scope)) return;
        if (markUnknown) {
          await saveDraft(scope, saved, "", true);
          if (live(scope) && text.trim())
            setNotice("草稿已保留，已记录暂时不会。可恢复草稿继续作答。");
        } else if (
          check &&
          scope.mode !== "disabled" &&
          canGrade(saved, text) &&
          saved.guidedDraft &&
          !saved.guidedDraft.paused &&
          saved.guidedDraft.text === text &&
          sameGuidedTarget(saved.guidedDraft.target, target)
        ) {
          await commit(scope, "grade", {
            sessionId: saved.sessionId,
            expectedRevision: saved.revision,
            ...(target.mode === "supplement"
              ? { confirmedBaseAnswerId: target.baseAnswerId }
              : {}),
          });
        } else if (!check) {
          setNotice("草稿已同步到云端，可继续编辑。未提交检查，不计作答轮次。");
        }
        if (live(scope)) void refresh(scope);
      },
      check ? "grade" : markUnknown ? "skip" : "draft",
    );
  };
  const confirmOriginalGrade = async (scope: Scope) => {
    const record = retainedGrade.current;
    if (!record) return null;
    const current = await readSession(scope, record.sessionId);
    if (
      current.guided?.questionId !== record.questionId ||
      retainedGrade.current !== record
    )
      return null;
    // An index can only locate a candidate for an append-only submission.
    // The matching job or the original operation snapshot must prove it.
    // A legacy marker without either field may precede draft promotion.
    const original = record.answerId
      ? current.answers.find((a) => a.answerId === record.answerId)
      : record.answerIndex !== undefined
        ? current.answers[record.answerIndex]
        : current.revision === record.expectedRevision && !current.guidedDraft
          ? current.answers.at(-1)
          : undefined;
    if (current.job?.operationId !== record.operationId) {
      // A later round may already be visible. It cannot settle the earlier POST.
      if (!original || !original.text.trim()) return null;
      const proof = await scope.client.followupCheck(
        record.sessionId,
        original,
        record.operationId,
      );
      if (
        !proof ||
        !live(scope) ||
        retainedGrade.current !== record ||
        current.revision === record.expectedRevision
      )
        return null;
      setChecks((prev) => ({ ...prev, [original.answerId]: proof }));
    } else if (
      (record.answerId || record.answerIndex !== undefined) &&
      (!original || !current.job.answerIds.includes(original.answerId))
    )
      return null;
    if (
      scope.queue.hasPending &&
      (scope.queue.pendingOperationId !== record.operationId ||
        !scope.queue.releasePending())
    )
      return null;
    return current;
  };
  const checkResult = (value: LearningSession, answer: Answer) => {
    const operationId = value.job?.answerIds.includes(answer.answerId)
      ? value.job.operationId
      : undefined;
    void run(async (scope) => {
      setCheckingAnswer(answer.answerId);
      try {
        const proof = await scope.client.followupCheck(
          value.sessionId,
          answer,
          operationId,
        );
        const current = await readSession(scope, value.sessionId);
        if (!live(scope) || sessionRef.current?.sessionId !== value.sessionId)
          return;
        accept(current, scope);
        if (
          !proof ||
          !current.answers.some(
            (a) => a.answerId === proof.answerId && a.text === proof.text,
          )
        ) {
          setNotice("未查到匹配本版的记录。原答已保留，发送和额度仍待核对。");
          return;
        }
        setChecks((prev) => ({ ...prev, [answer.answerId]: proof }));
        setNotice("已按本版原请求查询，没有重新发送。");
      } catch {
        if (live(scope))
          setNotice("查询中断。原答已保留，结果和额度仍待核对，可以稍后再查。");
      } finally {
        if (live(scope)) setCheckingAnswer(null);
      }
    }, "check");
  };
  const reconcile = () =>
    void run(async (scope) => {
      if (scope.queue.hasConflict) {
        accept(await scope.queue.recoverConflict(), scope);
        if (session) clearRetainedGrade(session.sessionId);
        if (live(scope))
          setNotice("已读取最新记录，草稿仍保留，请核对后再决定是否保存。");
        return;
      }
      if (pendingRoute.current === "grade" && session) {
        const confirmed = await confirmOriginalGrade(scope);
        if (confirmed) {
          clearRetainedGrade(confirmed.sessionId);
          accept(confirmed, scope);
          gradeUncertain.current = uncertain(confirmed);
          if (live(scope)) setNotice("已找到本次检查，正在显示最新状态。");
          return;
        }
        const current = await readSession(scope, session.sessionId);
        accept(current, scope);
        if (!live(scope)) return;
        gradeUncertain.current = uncertain(current);
        if (live(scope))
          setNotice(
            current.job
              ? "已读取当前批改状态，没有重新发送检查。"
              : "尚未读到这次检查的结果，请稍后再次核对。没有重新发送检查。",
          );
        return;
      }
      const result = await scope.queue.retry();
      accept(result.session, scope, pendingRoute.current === "open");
      if (live(scope) && pendingRoute.current === "open")
        rememberSession(result.session);
      if (live(scope))
        setNotice("原操作已保存并核对；如需检查作答，请明确点击提交并检查。");
      void refresh(scope);
    });
  useEffect(() => {
    const scope = scopeRef.current;
    if (!active || !scope || !pending || conflict || operationRoute !== "grade")
      return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    const check = async () => {
      if (cancelled || !live(scope)) return;
      if (document.visibilityState !== "visible" || working.current) {
        timer = setTimeout(check, 3000);
        return;
      }
      try {
        const confirmed = await confirmOriginalGrade(scope);
        if (!live(scope)) return;
        if (confirmed) {
          clearRetainedGrade(confirmed.sessionId);
          acceptLatest.current(confirmed, scope);
          gradeUncertain.current = uncertain(confirmed);
          setPending(false);
          setError("");
          setNotice("已找到本次检查，正在显示最新状态。");
          return;
        }
      } catch {
        // The outcome remains unknown; never send another grade request.
      }
      if (!cancelled && ++attempts < 3) timer = setTimeout(check, 3000);
    };
    timer = setTimeout(check, 1000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, pending, conflict, operationRoute, live]);
  const materialCandidates = materialVersionId
    ? candidates.filter(
        (candidate) => candidate.source.materialVersionId === materialVersionId,
      )
    : candidates;
  const next = materialCandidates.find(
    (candidate) =>
      !session?.guided ||
      candidate.basis.sessionId !== session.guided.basis.sessionId ||
      candidate.basis.answerId !== session.guided.basis.answerId,
  );
  const openCandidate = (
    candidate: FollowupCandidate | undefined | null,
    control = "open",
  ) => {
    if (
      !candidate ||
      invalidFollowupTarget ||
      pending ||
      working.current ||
      (session &&
        session.state !== "archived" &&
        !session.followupState &&
        session.guided?.state !== "passed") ||
      !allowReplacement()
    )
      return;
    interactedSinceSessionRead.current = false;
    void run(async (scope) => {
      const opened = await commit(scope, "open", {
        source: candidate.source,
        mode: "drill",
        basis: candidate.basis,
      });
      if (live(scope) && startFromReport) setReportSession(opened.sessionId);
      accept(opened, scope, true);
      if (live(scope))
        rememberSession(opened, session?.guided?.state === "passed");
      void refresh(scope);
    }, control);
  };
  // Only an explicit report action carries this intent; copied URLs do not.
  useEffect(() => {
    if (
      !active ||
      !startFromReport ||
      !followupBasis ||
      invalidFollowupTarget ||
      practiceSessionId ||
      pending ||
      busy ||
      session ||
      !context?.value?.candidate ||
      !sameFollowupBasis(followupBasis, context.value.candidate.basis)
    )
      return;
    const intent = [practiceRequestId, contextKey].join(":");
    if (openedFromReport.current === intent) return;
    openedFromReport.current = intent;
    openCandidate(context.value.candidate, "open-context");
  });
  const openNext = () => {
    if (!session && !followupBasis && !invalidFollowupTarget)
      openCandidate(next, "open-next");
  };
  const loadMoreFollowups = async () => {
    const scope = scopeRef.current;
    if (!scope || !followupCursor || moreFollowupsLoading) return;
    const read = scope.read;
    setMoreFollowupsLoading(true);
    try {
      const reader = createLearningClient({
        accountId,
        csrfToken,
        signal: AbortSignal.any([
          scope.controller.signal,
          AbortSignal.timeout(15000),
        ]),
      });
      const page = await reader.followupsPage(
        materialVersionId,
        followupCursor,
      );
      if (!live(scope) || scope.read !== read) return;
      setCandidates((previous) => {
        const seen = new Set(
          previous.map(
            (item) => `${item.basis.sessionId}:${item.basis.answerId}`,
          ),
        );
        return [
          ...previous,
          ...page.candidates.filter(
            (item) =>
              !seen.has(`${item.basis.sessionId}:${item.basis.answerId}`),
          ),
        ];
      });
      setFollowupCursor(page.nextCursor);
      setRefreshError("");
    } catch {
      if (live(scope) && scope.read === read)
        setRefreshError("更多追问尚未读取，请重试。");
    } finally {
      if (live(scope)) setMoreFollowupsLoading(false);
    }
  };
  const loadMoreHistory = async () => {
    const scope = scopeRef.current;
    if (!scope || !historyCursor || moreHistoryLoading) return;
    const read = scope.read;
    const accept = beginHistoryRead();
    setMoreHistoryLoading(true);
    try {
      const reader = createLearningClient({
        accountId,
        csrfToken,
        signal: AbortSignal.any([
          scope.controller.signal,
          AbortSignal.timeout(15000),
        ]),
      });
      const page = await reader.followupHistoryPage(
        materialVersionId,
        historyCursor,
      );
      if (!live(scope) || scope.read !== read) return;
      if (
        accept((previous) => {
          const seen = new Set(previous.map((entry) => entry.sessionId));
          return [
            ...previous,
            ...page.history.filter((entry) => !seen.has(entry.sessionId)),
          ];
        })
      )
        setHistoryCursor(page.nextCursor);
      setRefreshError("");
    } catch {
      if (live(scope) && scope.read === read)
        setRefreshError("更多追问记录尚未读取，请重试。");
    } finally {
      if (live(scope)) setMoreHistoryLoading(false);
    }
  };
  const changeState = (route: "pause" | "end" | "resume") => {
    if (
      !session ||
      session.readOnly ||
      session.state !== "active" ||
      pending ||
      grading(session)
    )
      return;
    void run(async (scope) => {
      const saved =
        route !== "resume" && draft.trim()
          ? await saveDraft(scope, session, draft)
          : session;
      if (!live(scope)) return;
      const updated = await commit(scope, route, {
        sessionId: saved.sessionId,
        expectedRevision: saved.revision,
      });
      if (!live(scope)) return;
      if (route === "resume") {
        setNotice("已恢复原题与作答，没有新增作答或提交检查。");
        requestAnimationFrame(() => answerInput.current?.focus());
      } else {
        setDraft("");
        retainDraft(updated, "");
        setNotice(
          route === "pause"
            ? "已保存到云端，可从练习记录的「待继续」回来。"
            : "已结束，仍在练习记录中，可以重新打开。",
        );
      }
      void refresh(scope);
    }, route);
  };
  const latest = session?.answers.at(-1),
    locked = busy || pending || cachedRead;
  const immersive = active && Boolean(session?.guided) && !focusPaused;
  const answerInput = useRef<HTMLTextAreaElement>(null);
  const questionHeading = useRef<HTMLHeadingElement>(null);
  const preparationHeading = useRef<HTMLHeadingElement>(null);
  const completeAction = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (immersive && !interactedSinceSessionRead.current) {
      const target =
        session?.sessionId === reportSession && answerInput.current
          ? answerInput.current
          : questionHeading.current;
      target?.focus({ preventScroll: true });
      if (session?.sessionId === reportSession)
        target?.scrollIntoView({ block: "nearest" });
    }
  }, [immersive, session?.sessionId, reportSession]);
  useLayoutEffect(() => {
    if (session?.guided?.state === "passed" && restorePosition.current === null)
      completeAction.current?.scrollIntoView({ block: "nearest" });
  }, [session?.guided?.state, session?.sessionId]);
  const exitPractice = () => {
    if (!session || busy || (draftProtected && !localDraftSaved)) return;
    if (pending) {
      // Leave the focus surface without discarding an unconfirmed operation.
      // The same session, draft and queue remain available for read recovery.
      setFocusPaused(true);
      return;
    }
    if (draftProtected) retainDraft(session, draft, target);
    leaveSession();
    onProtectionChange?.(false);
    onSessionClose?.();
    if (scopeRef.current) void refresh(scopeRef.current);
    requestAnimationFrame(() => {
      preparationHeading.current?.focus({ preventScroll: true });
    });
  };
  const canChoose =
    !session ||
    session.state === "archived" ||
    !!session.followupState ||
    session.guided?.state === "passed";
  // openCandidate still refuses a switch while a round is open. On the
  // preparation surface those choice buttons stay mounted, disabled, and
  // name the reason. The focus page does not mount the lists.
  const sessionInProgress =
    !!session &&
    session.state !== "archived" &&
    !session.followupState &&
    session.guided?.state !== "passed";
  const saved = history.filter(
    (entry) =>
      entry.mode === "drill" &&
      entry.state === "active" &&
      (!materialVersionId ||
        entry.summary?.materialVersionId === materialVersionId),
  );
  const activeCheck = session && submittedAnswer(session);
  const unresolved =
    !!session && !!activeCheck && !activeCheck.grade && !grading(session);
  const sameVersion =
    !!session &&
    matchesFailedVersion(session, draft.trim() || latest?.text || "");
  // An unsent supplement must never be silently retried as a full rewrite.
  // The proof covers the saved answer, including its original base answer.
  const retry =
    !!session &&
    !!activeCheck &&
    activeCheck === latest &&
    sameVersion &&
    sameGuidedTarget(
      target,
      activeCheck.guidedSubmission ?? { mode: "full" },
    ) &&
    retryVerified(session);
  const title =
    session &&
    (materialName?.(session.source.selection.materialVersionId) ||
      history.find((entry) => entry.sessionId === session.sessionId)?.summary
        ?.materialTitle);
  const related =
    session?.guided?.state === "passed" && materialName
      ? candidates.find(
          (candidate) =>
            candidate.source.materialVersionId !==
              session.source.selection.materialVersionId &&
            !!materialName(candidate.source.materialVersionId),
        )
      : undefined;
  const inputLabel =
    target.mode === "supplement"
      ? "我的补充"
      : session?.answers.some((a) => a.grade)
        ? "我的完整重答"
        : "我的作答";
  const gradeReady =
    !!session &&
    !staleTarget &&
    canGrade(session, draft) &&
    (!!draft.trim() || retry) &&
    (target.mode !== "supplement" || confirmed);
  const submittedIds =
    session?.answers
      .filter(
        (answer) =>
          !isGuidedUnknownAnswer(answer) &&
          (answer.guidedSubmission ||
            answer.grade ||
            session.job?.answerIds.includes(answer.answerId)),
      )
      .map((answer) => answer.answerId) ?? [];
  const previousDraft = isGuidedUnknownAnswer(latest)
    ? session?.guidedDraft?.paused
      ? session.guidedDraft
      : session?.answers.findLast(
          (answer) =>
            !isGuidedUnknownAnswer(answer) &&
            !answer.grade &&
            answer.text.trim(),
        )
    : undefined;
  const editDraft = (text: string, choice = target) => {
    if (!session) return;
    setNotice("");
    setConfirmed(false);
    setTargetOverride(choice);
    setDraft(text);
    retainDraft(session, text, choice);
  };
  const step = !session
    ? 1
    : session.guided?.state === "passed"
      ? 4
      : latest?.grade && !draft
        ? 3
        : 2;
  const progress =
    session?.followupState ||
    session?.state === "archived" ||
    (isGuidedUnknownAnswer(latest) && !pending) ||
    (unresolved && !pending && operationRoute !== "grade")
      ? null
      : learningProgress(session, {
          requestPending: busy && operationRoute === "grade",
          operationId: gradeOperationId,
        });
  const evidence = (answer: Answer) => {
    const check = checks[answer.answerId];
    if (
      !check ||
      check.sessionId !== session?.sessionId ||
      (session.job?.answerIds.includes(answer.answerId) &&
        check.operationId !== session.job.operationId)
    )
      return null;
    const { usage } = check;
    return (
      <div className="followup-evidence" role="status">
        <p>
          {stamp(check.submittedAt)} ·{" "}
          {usage.delivery === "not_sent"
            ? "已核实未送达，未占用练习额度。"
            : usage.delivery === "answered"
              ? "模型已返回。"
              : "发送结果仍待确认。"}
          {usage.delivery !== "not_sent" &&
            (usage.delivery === "answered" &&
            usage.questions === 1 &&
            (usage.accounting === "historical" ||
              usage.accounting === "external")
              ? "本次账本记录占用 1 题。"
              : "是否占用额度待核对。")}
        </p>
        <details>
          <summary>原请求与作答</summary>
          <code>{check.operationId}</code>
          <p>
            <StudyText>{check.text}</StudyText>
          </p>
        </details>
      </div>
    );
  };
  const inputStatus =
    (busy || pending) && operationRoute === "grade"
      ? ""
      : draftSynced
        ? "草稿已同步到云端，可继续编辑。未提交检查，不计作答轮次。"
        : draft.trim()
          ? pending && operationRoute === "answer"
            ? "保存结果待确认，请确认上次保存结果。"
            : busy && operationRoute === "answer"
              ? "正在保存并确认作答…"
              : error
                ? "作答尚未确认保存，当前输入已保留。"
                : localDraftSaved
                  ? "草稿仅保留在本标签页，最长 24 小时，可能因数量或存储限制提前清除；尚未保存到云端。"
                  : "当前输入待保存；请保存到云端后再关闭页面。"
          : !progress && latest && !session?.followupState && !unresolved
            ? latest.grade
              ? "作答与反馈已保存，可从练习记录回看。"
              : isGuidedUnknownAnswer(latest)
                ? "已记录暂时不会，可以继续作答。"
                : "作答已保存并核对，可以稍后继续检查。"
            : "";
  const metadata = (
    <div className="followup-meta">
      <details className="followup-help">
        <DisclosureSummary>检查方式与隐私说明</DisclosureSummary>
        <p>
          追问保留原答与补答。点击检查会将已保存的作答交给
          <ModelProviderName /> 检查。内容仅本人可见，管理员查看会留记录。
        </p>
        <p>
          {principal.kind !== "account" ||
          !principal.capabilities.includes("own:learning:grade")
            ? "当前账号尚未开放 AI 检查权限；可以保存草稿。"
            : mode === "synthetic"
              ? "当前为模拟检查，不调用真实 AI。"
              : mode === "disabled"
                ? "AI 检查尚未启用；可以保存草稿，启用后继续。"
                : "AI 检查已启用，仅在你点击检查后发送。"}
        </p>
      </details>
    </div>
  );
  const showBasisInline = !!(
    immersive &&
    session?.sessionId === reportSession &&
    context?.value &&
    session?.guided &&
    sameFollowupBasis(context.value.basis, session.guided.basis) &&
    !session.answers.length
  );
  const source = contextKey && !invalidFollowupTarget && (
    <section
      aria-label="追问来源与原反馈"
      className={`followup-context${session ? " followup-context-compact" : ""}${showBasisInline ? " followup-basis" : ""}`}
    >
      {!session && (
        <h4>
          {followupBasis && !currentInProgress
            ? "指定错题的上下文"
            : "这次追问来自哪道题"}
        </h4>
      )}
      {(!context || context.state === "loading") && (
        <p role="status">
          <span className="followup-waiting" aria-hidden="true" />
          正在读取原题…
        </p>
      )}
      {context?.state === "failed" && (
        <p role="alert">
          {context.timedOut
            ? session
              ? "原作答读取超时，当前追问仍保留。这次只读没有调用检查模型，可重试。"
              : "原作答读取超时，尚不能确认这道题的追问。这次只读没有调用检查模型，未创建或改开其他题。"
            : session
              ? "原作答读取失败，当前追问仍保留；请重新读取。这次只读没有调用检查模型。"
              : "原作答读取失败，尚不能确认这道题的追问。这次只读没有调用检查模型，未创建或改开其他题。"}
        </p>
      )}
      {context?.state === "unavailable" && (
        <p role="status">
          {session
            ? "原作答或反馈当前不可用，当前追问仍保留。"
            : "指定原作答或反馈当前不可用，未创建或改开其他题。"}
        </p>
      )}
      {context?.value && (
        <>
          {!session && (
            <p className="followup-prompt">
              <StudyText>{context.value.prompt}</StudyText>
            </p>
          )}
          {showBasisInline && (
            <>
              <p>
                <strong>原题　</strong>
                <StudyText>{context.value.question}</StudyText>
              </p>
              <p>
                <strong>上次反馈　</strong>
                <StudyText>{context.value.feedback}</StudyText>
              </p>
            </>
          )}
          <details>
            <DisclosureSummary>
              {showBasisInline
                ? "展开原答与批改依据"
                : "回看原题、我的原答与反馈"}
            </DisclosureSummary>
            {!showBasisInline && (
              <>
                <h5>回忆练习原题</h5>
                <p>
                  <StudyText>{context.value.question}</StudyText>
                </p>
              </>
            )}
            <h5>回忆练习原答</h5>
            <p style={{ whiteSpace: "pre-wrap" }}>
              <StudyText>{context.value.answer}</StudyText>
            </p>
            {!showBasisInline && (
              <>
                <h5>原批改反馈</h5>
                <p>
                  <StudyText>{context.value.feedback}</StudyText>
                </p>
              </>
            )}
            {showBasisInline && (
              <p>
                {session?.source.questions[0]?.sources
                  .map((s) => "第 " + s.page + " 页")
                  .join("、")}
              </p>
            )}
            <h5>
              {context.value.candidate
                ? "对应小问题"
                : "原反馈中的追问（仅供回看）"}
            </h5>
            <p>
              <StudyText>{context.value.prompt}</StudyText>
            </p>
          </details>
          {!context.value.candidate && (
            <p>这条反馈当前没有可用的可靠小问题。原题、原答和反馈仍可查看。</p>
          )}
        </>
      )}
      {followupBasis && targetDiffers && currentInProgress && (
        <p role="status">
          当前还有另一道追问，请先选择稍后继续或结束，再练指定错题。
        </p>
      )}
      {followupBasis &&
        sameFollowupBasis(context?.value?.basis, followupBasis) &&
        context?.value?.candidate &&
        canChoose && (
          <button
            type="button"
            className="followup-primary"
            disabled={
              locked ||
              Boolean(session && (grading(session) || uncertain(session)))
            }
            {...actionPendingProps(pendingControl === "open-context")}
            onClick={() =>
              openCandidate(context.value?.candidate, "open-context")
            }
          >
            <ControlIcon icon={Play} />
            开始这题追问
          </button>
        )}
      {(context?.state === "failed" || context?.state === "unavailable") && (
        <button
          type="button"
          disabled={locked}
          onClick={() => setContextRetry((value) => value + 1)}
        >
          <ControlIcon icon={RefreshCw} />
          重新读取原题与反馈
        </button>
      )}
    </section>
  );
  const surface = (
    <section
      className={`native-followup${immersive ? " followup-focus-page" : ""}`}
      aria-label="精细追问"
      hidden={!active}
      data-followup-focus={immersive || undefined}
    >
      {immersive ? (
        <header className="followup-focus-header">
          <button
            type="button"
            className="followup-auxiliary-action"
            onClick={exitPractice}
            disabled={busy || Boolean(draftProtected && !localDraftSaved)}
          >
            <ControlIcon icon={ArrowLeft} />
            返回追问准备
          </button>
          {session?.guided?.state !== "passed" &&
            contextSessionId &&
            contextAnswerId &&
            onBack && (
              <button
                type="button"
                onClick={onBack}
                disabled={
                  busy || pending || Boolean(draftProtected && !localDraftSaved)
                }
              >
                <ControlIcon icon={ArrowLeft} />
                {backLabel}
              </button>
            )}
          <span data-followup-step={step}>
            精细追问 ·{" "}
            {session?.state === "archived"
              ? "已删除"
              : followupStateLabel(session?.followupState) ||
                (step === 4
                  ? "已完成"
                  : grading(session!)
                    ? "检查中"
                    : unresolved
                      ? "检查结果待核对"
                      : step === 3
                        ? "看反馈"
                        : "自己作答")}
          </span>
        </header>
      ) : (
        <>
          <header className="followup-header">
            {onBack && (
              <button type="button" onClick={onBack}>
                <ControlIcon icon={ArrowLeft} />
                {backLabel}
              </button>
            )}

            <h3 ref={preparationHeading} tabIndex={-1}>
              一次弄懂一个小问题
            </h3>
            <p>先自己解释，再看反馈、补答。每次只专注当前一问。</p>
            <p className="followup-progress-meta">
              {session
                ? `当前进度：第 ${step} / 4 步`
                : loaded
                  ? materialVersionId
                    ? `已选课件 · ${materialCandidates.length}${followupCursor ? "+" : ""} 个可追问`
                    : "选好课程后，只列出有题的课件，不会自动勾选"
                  : "先选课程，再选有题的课件"}
            </p>
          </header>
          <ol className="followup-steps" aria-label="追问流程">
            {["看问题", "自己作答", "看反馈", "完成"].map((label, index) => (
              <li
                key={label}
                aria-current={step === index + 1 ? "step" : undefined}
              >
                <span>{index + 1}</span>
                {label}
              </li>
            ))}
          </ol>
        </>
      )}
      {!immersive && session?.guided && (
        <div>
          {pending && (
            <p role="status">
              这轮追问及待确认操作仍保留，可以先查看其他学习任务，稍后回来核对。
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              interactedSinceSessionRead.current = false;
              setFocusPaused(false);
            }}
          >
            <ControlIcon icon={Eye} />
            继续查看本轮追问
          </button>
        </div>
      )}
      {!immersive && metadata}
      <div className="followup-status-area" aria-busy={busy}>
        {cachedRead && (
          <div role="status" className="followup-cached">
            <p>正在显示设备缓存；云端状态尚未核对，暂不能提交或修改。</p>
            {!busy && session && (
              <button
                type="button"
                onClick={() => void loadSession(session.sessionId)}
              >
                <ControlIcon icon={Cloud} />
                重新核对云端状态
              </button>
            )}
          </div>
        )}
        {busy && !(session?.guided && operationRoute === "grade") && (
          <p role="status">
            <span className="followup-waiting" aria-hidden="true" />
            {operationRoute === "grade"
              ? "正在检查作答，请稍候…"
              : pendingControl === "check"
                ? "正在核对原请求与用量…"
                : operationRoute === "answer"
                  ? "正在保存并核对作答…"
                  : "正在核对操作结果…"}
          </p>
        )}
        {error && (
          <p role="alert">
            {error}
            {conflictSessionId && (
              <>
                {" "}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void loadSession(conflictSessionId)}
                >
                  <ControlIcon icon={FolderOpen} />
                  打开待确认的追问记录
                </button>
              </>
            )}
          </p>
        )}
        {gradeMarkerUnreadable && (
          <p role="alert">
            本轮检查状态记录无法读取，作答仍保留。请先核对原操作，暂勿重新提交检查。
          </p>
        )}
        {statusReadError && <p role="alert">{statusReadError}</p>}
        {session?.job &&
          ((statusReadError && session.job.state === "running") ||
            (session.job.state === "failed" &&
              session.job.delivery === "returned")) &&
          principal.kind === "account" &&
          principal.capabilities.includes("own:learning:grade") && (
            <button
              type="button"
              disabled={busy || pending}
              onClick={() => {
                const id = session.sessionId,
                  operationId = session.job!.operationId;
                void run(async (scope) => {
                  let recovered;
                  try {
                    recovered = await scope.client.recoverGrade(
                      id,
                      operationId,
                    );
                  } catch (failure) {
                    if (live(scope))
                      setStatusReadError(
                        "暂时无法恢复已有返回，原检查仍保留；可以稍后再试。",
                      );
                    throw failure;
                  }
                  accept(recovered, scope);
                  if (live(scope))
                    setNotice("已核对本次检查的已有返回，没有重新发送。");
                });
              }}
            >
              <ControlIcon icon={Undo2} />
              恢复已返回结果
            </button>
          )}
        {refreshError && (session || followupBasis) && (
          <p role="alert">{refreshError}</p>
        )}
        {notice && !session?.guided && <p role="status">{notice}</p>}
        {pending && (
          <button type="button" disabled={busy} onClick={reconcile}>
            {conflict ? (
              <>
                <ControlIcon icon={RefreshCw} />
                刷新当前练习并保留草稿
              </>
            ) : (
              <>
                <ControlIcon icon={ScanSearch} />
                {operationRoute === "grade"
                  ? "查看上次批改状态"
                  : operationRoute === "answer"
                    ? "确认上次保存结果"
                    : "确认上次操作结果"}
              </>
            )}
          </button>
        )}
      </div>
      {invalidFollowupTarget && (
        <p role="alert">
          追问链接无效，请从具体反馈重新进入。未创建或改开其他题。
        </p>
      )}
      {!immersive && source}
      {!immersive &&
        !followupBasis &&
        !invalidFollowupTarget &&
        (!session || sessionInProgress) && (
          <section className="followup-preparation" aria-label="追问准备">
            <h4>
              {sessionInProgress || !loaded
                ? "可继续的追问"
                : next
                  ? "开始下一问"
                  : "本次未找到可用追问"}
            </h4>
            {!loaded ? (
              <p
                role={refreshError ? "alert" : "status"}
                className="followup-caption"
              >
                {!refreshError && (
                  <span className="followup-waiting" aria-hidden="true" />
                )}
                {refreshError
                  ? "追问尚未读取完整，请重试。"
                  : "正在读取可用追问…"}
              </p>
            ) : next || (sessionInProgress && materialCandidates.length > 0) ? (
              <>
                <p className="followup-caption">
                  本次读取到 {materialCandidates.length} 个可练习的小问题。
                </p>
                {sessionInProgress && (
                  <p className="followup-caption" role="status">
                    {inProgressChoiceReason}
                  </p>
                )}
                {next && (
                  <button
                    type="button"
                    className="followup-primary"
                    disabled={locked || sessionInProgress}
                    title={
                      sessionInProgress ? inProgressChoiceReason : undefined
                    }
                    {...actionPendingProps(pendingControl === "open-next")}
                    onClick={openNext}
                  >
                    <ControlIcon icon={Play} />
                    开始一个小问题
                  </button>
                )}
                {next && next.prompt.trim() ? (
                  <p className="followup-caption">
                    下一问：
                    <StudyText>
                      {next.prompt.length > 20
                        ? `${next.prompt.slice(0, 20)}…`
                        : next.prompt}
                    </StudyText>
                  </p>
                ) : null}
                <details className="followup-secondary" open>
                  <DisclosureSummary>选择已读取的小问题</DisclosureSummary>
                  <ul>
                    {materialCandidates.map((candidate) => (
                      <li
                        key={`${candidate.basis.sessionId}:${candidate.basis.answerId}`}
                      >
                        <button
                          type="button"
                          disabled={locked || sessionInProgress}
                          title={
                            sessionInProgress
                              ? inProgressChoiceReason
                              : undefined
                          }
                          onClick={() => openCandidate(candidate)}
                        >
                          <ControlIcon icon={MessageCircleQuestion} />
                          <StudyText>{candidate.prompt}</StudyText>
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              </>
            ) : (
              <>
                <p className="followup-caption">
                  {followupCursor
                    ? "还有未读取的问题，请继续读取。"
                    : "暂无可补练的错题。可以先练一道回忆题，或回看已完成的练习。"}
                </p>
                {!practiceSessionId && (
                  <a
                    className="followup-primary followup-next-link"
                    href={
                      "/practice/recall" +
                      (materialVersionId
                        ? "?mid=" + encodeURIComponent(materialVersionId)
                        : "")
                    }
                  >
                    <ControlIcon icon={BookOpen} />
                    先练一道题
                  </a>
                )}
              </>
            )}
            {loaded && followupCursor && (
              <button
                type="button"
                disabled={locked || moreFollowupsLoading}
                onClick={() => void loadMoreFollowups()}
              >
                <ControlIcon icon={History} />
                {moreFollowupsLoading ? "正在读取更多追问…" : "读取更多追问"}
              </button>
            )}
            {loaded && refreshError && (
              <p role="alert" className="followup-caption">
                {refreshError}
              </p>
            )}
            {practiceSessionId && (
              <button
                type="button"
                disabled={locked || sessionInProgress}
                title={sessionInProgress ? inProgressChoiceReason : undefined}
                onClick={() => void loadSession(practiceSessionId)}
              >
                <ControlIcon icon={Play} />
                继续选中的追问
              </button>
            )}
          </section>
        )}
      {!immersive && saved.length > 0 && (canChoose || sessionInProgress) && (
        <details
          aria-label="最近保存的追问"
          className="followup-secondary"
          open
        >
          <DisclosureSummary>最近保存的追问</DisclosureSummary>
          {sessionInProgress && (
            <p className="followup-caption" role="status">
              {inProgressChoiceReason}
            </p>
          )}
          <p className="followup-caption">
            按最近保存排序；其他设备有更新时可刷新列表。
          </p>
          <ul>
            {saved.map((entry, index) => (
              <li key={entry.sessionId}>
                <button
                  type="button"
                  disabled={locked || sessionInProgress}
                  title={sessionInProgress ? inProgressChoiceReason : undefined}
                  onClick={() => {
                    const basis = entry.summary?.basis;
                    if (
                      basis &&
                      !followupBasis &&
                      !session &&
                      !sameFollowupBasis(
                        basis,
                        selectedHistoryBasis ?? undefined,
                      )
                    ) {
                      pendingOpenSession.current = entry.sessionId;
                      setSelectedHistoryBasis(basis);
                      return;
                    }
                    pendingOpenSession.current = null;
                    void loadSession(entry.sessionId);
                  }}
                >
                  <ControlIcon icon={MessageCircleQuestion} />
                  追问 {index + 1} ·{" "}
                  {followupStateLabel(entry.summary?.followupState) ||
                    (entry.summary?.status === "unknown"
                      ? "结果待确认"
                      : entry.summary?.status === "graded"
                        ? "已完成"
                        : "练错题")}{" "}
                  · {entry.summary?.materialTitle ?? "资料名称暂不可用"} ·{" "}
                  {entry.summary?.followupPrompt ?? "小问题内容暂不可用"} ·{" "}
                  {stamp(entry.updatedAt)}
                </button>
              </li>
            ))}
          </ul>
          {historyCursor && (
            <button
              type="button"
              disabled={locked || moreHistoryLoading}
              onClick={() => void loadMoreHistory()}
            >
              <ControlIcon icon={History} />
              {moreHistoryLoading ? "正在读取更多记录…" : "读取更多追问记录"}
            </button>
          )}
          <p>
            <a href="/history?hmode=drill">全部追问记录</a>
          </p>
        </details>
      )}
      {!immersive && canChoose && saved.length === 0 && (
        <p className="followup-caption">
          <a href="/history?hmode=drill">查看全部追问记录</a>
        </p>
      )}
      {(!session || refreshError) && (loaded || refreshError) && (
        <div className="followup-refresh-row">
          <button
            type="button"
            className="followup-refresh"
            disabled={locked || refreshLoading}
            {...actionPendingProps(refreshLoading)}
            onClick={() => {
              const scope = scopeRef.current;
              if (scope) void refresh(scope);
            }}
          >
            <ControlIcon icon={RefreshCw} />
            <ActionPendingLabel
              pending={refreshLoading}
              pendingLabel={loaded ? "正在更新…" : "正在读取…"}
            >
              {refreshError ? "重试读取" : "刷新追问与最近记录"}
            </ActionPendingLabel>
          </button>
        </div>
      )}
      {session?.guided && (
        <div aria-label="当前追问" className="followup-current">
          {title && (
            <p className="followup-progress-meta">本轮课件 · {title}</p>
          )}
          <h2 ref={questionHeading} tabIndex={-1}>
            当前小问题
          </h2>
          <p className="followup-prompt">
            <StudyText>{session.guided.prompt}</StudyText>
          </p>
          {showBasisInline && source}
          {session.readOnly && (
            <p role="status">
              材料资格暂不可确认或已更新，此份追问只读，现有作答仍保留。
            </p>
          )}
          {session.state === "archived" && (
            <p role="status">
              已删除。
              {session.retentionUntil
                ? "可在 " + stamp(session.retentionUntil) + " 前恢复。"
                : "请在练习记录查看恢复期限。"}
            </p>
          )}
          {session.state === "active" && session.followupState && (
            <div className="followup-save-status">
              <strong>
                {followupStateLabel(session.followupState)} ·
                原题与已保存的作答保留在练习记录中
              </strong>
              {!session.readOnly && (
                <button
                  type="button"
                  className="followup-primary"
                  disabled={locked}
                  onClick={() => changeState("resume")}
                >
                  {session.followupState === "paused"
                    ? "继续作答"
                    : "重新打开练习"}
                </button>
              )}
            </div>
          )}
          {unresolved && activeCheck && !pending && !cachedRead && (
            <section aria-label="原请求核对" className="followup-save-status">
              <strong>
                第 {session.answers.indexOf(activeCheck) + 1} 版 ·{" "}
                <span>
                  {retryVerified(session) ? "确认未送达" : "批改结果待确认"}
                </span>
              </strong>
              <p>
                原答已保存。可关闭页面，稍后从练习记录回来。查询不重发，也不占新额度。
              </p>
              {evidence(activeCheck) ?? <p>发送结果与额度待核对。</p>}
              <button
                type="button"
                disabled={locked}
                onClick={() => checkResult(session, activeCheck)}
              >
                <ControlIcon icon={ScanSearch} />
                {checkingAnswer === activeCheck.answerId
                  ? "正在核对…"
                  : "查询本次结果"}
              </button>
              {writable && !retryVerified(session) && (
                <p>
                  可直接在下方改写。另交一版将自动保存，并使用 1 次检查额度。
                </p>
              )}
            </section>
          )}
          {progress && (progress.phase !== "complete" || !draft.trim()) && (
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              aria-label="本轮批改进度"
              data-learning-phase={progress.phase}
              className="followup-save-status"
            >
              {progress.phase === "complete" ? (
                <p>{notice || "作答与反馈已保存，可从练习记录回看。"}</p>
              ) : (
                <>
                  <strong>
                    {!error &&
                      !statusReadError &&
                      ["submitting", "queued", "running", "saving"].includes(
                        progress.phase,
                      ) && (
                        <span className="followup-waiting" aria-hidden="true" />
                      )}
                    {progress.title}
                  </strong>
                  <p>
                    {progress.phase === "running"
                      ? "正在检查已保存的作答，请稍候。"
                      : progress.phase === "submitting"
                        ? "正在确认这次检查请求，请保留本页，稍候核对。"
                        : progress.detail}
                  </p>
                </>
              )}
            </div>
          )}
          {progress?.phase === "uncertain" && (
            <p className="followup-caption">
              练习编号：<code>{session.sessionId}</code>。核对时请提供此编号。
            </p>
          )}
          {((!progress && (notice || inputStatus)) ||
            (progress && progress.phase !== "complete" && notice) ||
            (progress?.phase === "complete" &&
              draft.trim() &&
              (notice || inputStatus))) && (
            <p role="status" className="followup-save-status">
              {notice || inputStatus}
            </p>
          )}
          {progress && progress.phase !== "complete" && inputStatus && (
            <p role="status" className="followup-save-status">
              {inputStatus}
            </p>
          )}
          {latest?.grade && draft && !latest.grade.guidedPoints && (
            <a
              className="followup-feedback-link"
              href={`#followup-feedback-${session.sessionId}-${latest.answerId}`}
            >
              查看本轮反馈
            </a>
          )}
          {session.answers.map((answer, index) => {
            const unknown = isGuidedUnknownAnswer(answer);
            const number = submittedIds.indexOf(answer.answerId) + 1;
            const version =
              answer.guidedSubmission?.mode === "supplement"
                ? "补充原答"
                : number === 1
                  ? "追问作答"
                  : answer.guidedSubmission
                    ? "完整重答"
                    : "历史作答";
            return (
              <details
                className="followup-round"
                open={
                  index === session.answers.length - 1 &&
                  !(
                    answer.grade?.verdict === "partial" &&
                    answer.grade.guidedPoints &&
                    target.mode === "supplement" &&
                    writable
                  )
                }
                key={answer.answerId}
              >
                <DisclosureSummary>
                  {unknown
                    ? "作答标记"
                    : !number
                      ? "旧版文本 · 未找到提交记录"
                      : `第 ${number} 轮 · ${version}与反馈`}
                  {answer.grade?.verdict === "partial" &&
                    answer.grade.guidedPoints &&
                    "（部分正确）"}
                </DisclosureSummary>
                <article
                  className="followup-answer"
                  key={answer.answerId}
                  id={`followup-feedback-${session.sessionId}-${answer.answerId}`}
                >
                  <h4>
                    {unknown ? "暂时不会" : "有提示的练习"} ·{" "}
                    {stamp(answer.savedAt)}
                  </h4>
                  <p>
                    {isGuidedUnknownAnswer(answer) ? (
                      "暂时不会"
                    ) : (
                      <StudyText>{answer.text}</StudyText>
                    )}
                  </p>
                  {!unknown &&
                    session.guided?.state !== "passed" &&
                    writable && (
                      <button
                        type="button"
                        disabled={locked || grading(session)}
                        onClick={() => {
                          if (
                            draft.trim() &&
                            !window.confirm(
                              "将此版原文复制到输入框并切换到完整重答，替换当前草稿？",
                            )
                          )
                            return;
                          editDraft(answer.text, { mode: "full" });
                          answerInput.current?.focus();
                        }}
                      >
                        复制此版到完整重答
                      </button>
                    )}
                  {answer.grade?.formatIssues?.length ? (
                    <p>反馈格式异常，成绩待核对。原答已保留。</p>
                  ) : answer.grade ? (
                    <div>
                      <strong
                        className={`followup-verdict followup-verdict-${answer.grade.verdict}`}
                      >
                        {
                          {
                            correct: "正确",
                            partial: "部分正确",
                            incorrect: "需要修正",
                          }[answer.grade.verdict]
                        }
                      </strong>
                      {(answer !== latest ||
                        session.guided?.state !== "passed" ||
                        answer.grade.verdict !== "correct") && (
                        <p>
                          <StudyText>{answer.grade.feedback}</StudyText>
                        </p>
                      )}
                      {answer.grade.keyPoints?.length ? (
                        <>
                          <h5>理解要点</h5>
                          <ul>
                            {answer.grade.keyPoints
                              .slice(0, 3)
                              .map((point, pointIndex) => (
                                <li key={pointIndex}>
                                  <StudyText>{point}</StudyText>
                                </li>
                              ))}
                          </ul>
                          {answer.grade.keyPoints.length > 3 && (
                            <details>
                              <summary>
                                其他模型原文（超出要点数量，供核对）
                              </summary>
                              {answer.grade.keyPoints
                                .slice(3)
                                .map((text, i) => (
                                  <p key={i}>{text}</p>
                                ))}
                            </details>
                          )}
                        </>
                      ) : null}
                    </div>
                  ) : (
                    <p className="followup-caption">
                      {isGuidedUnknownAnswer(answer)
                        ? "已记录暂时不会。"
                        : "尚无已核对的检查结果。"}
                    </p>
                  )}
                  {answer.text.trim() &&
                    (!unresolved ||
                      answer.answerId !== activeCheck?.answerId) &&
                    !grading(session) && (
                      <>
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => checkResult(session, answer)}
                        >
                          {checkingAnswer === answer.answerId
                            ? "正在核对…"
                            : "查询本版结果与用量"}
                        </button>
                        {evidence(answer)}
                      </>
                    )}
                </article>
              </details>
            );
          })}
          {active &&
            writable &&
            isGuidedUnknownAnswer(latest) &&
            !draft.trim() && (
              <FollowupHint
                key={session.sessionId}
                session={session}
                disabled={locked}
                onLater={exitPractice}
                hint={
                  session.answers.findLast((a) => a.grade)?.grade?.feedback ??
                  context?.value?.feedback
                }
              />
            )}
          {staleTarget && writable && (
            <div role="alert">
              <p>原答版本已变更。请核对草稿并选择检查范围。</p>
              <button
                type="button"
                disabled={locked}
                onClick={() => editDraft(draft, { mode: "full" })}
              >
                保留草稿，完整重答
              </button>
              {defaultTarget.mode === "supplement" && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => editDraft(draft, defaultTarget)}
                >
                  补充最新原答
                </button>
              )}
            </div>
          )}
          {!staleTarget &&
            session.guided.state !== "passed" &&
            session.answers.some((a) => a.grade) &&
            !grading(session) &&
            writable && (
              <FollowupRevision
                session={session}
                target={target}
                base={defaultTarget}
                draft={draft}
                disabled={locked}
                onEdit={(text, choice) => {
                  editDraft(text, choice);
                  answerInput.current?.focus();
                }}
              />
            )}
          {(writable || (session.readOnly && !!draft)) && (
            <label className="followup-input-label">
              {inputLabel}
              <RuledTextarea
                aria-label={inputLabel}
                ref={answerInput}
                value={draft}
                maxLength={8000}
                rows={6}
                readOnly={
                  locked || staleTarget || !writable || grading(session)
                }
                onChange={(event) => editDraft(event.target.value)}
              />
              <span className="followup-caption followup-char-count">
                {draft.length} / 8000
              </span>
              {draft.length >= 8000 && (
                <span role="status">已达到输入上限，更多文字不会写入。</span>
              )}
            </label>
          )}
          {retry && !draft.trim() && writable && (
            <div className="followup-save-status">
              <strong>
                将重新提交已保存的
                {target.mode === "supplement" ? "补充" : "作答"}
              </strong>
              <p style={{ whiteSpace: "pre-wrap" }}>{activeCheck.text}</p>
            </div>
          )}
          {session.guided.state !== "passed" &&
            target.mode === "supplement" &&
            (draft.trim() || retry) &&
            writable &&
            !grading(session) && (
              <>
                <label className="followup-confirm">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={locked}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  两部分没有矛盾，可以一起检查
                </label>
                <details className="followup-conflict">
                  <DisclosureSummary>
                    前后矛盾，选择以哪一版为准
                  </DisclosureSummary>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      setConfirmed(false);
                      answerInput.current?.focus();
                    }}
                  >
                    以原答为准，修改补充
                  </button>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      editDraft(draft, { mode: "full" });
                      answerInput.current?.focus();
                    }}
                  >
                    以新答为准，完整重答
                  </button>
                </details>
              </>
            )}
          {writable && previousDraft && !draft.trim() && (
            <button
              type="button"
              disabled={locked || !writable}
              onClick={() => {
                editDraft(
                  previousDraft.text,
                  "target" in previousDraft
                    ? previousDraft.target
                    : defaultTarget,
                );
                answerInput.current?.focus();
              }}
            >
              <ControlIcon icon={RotateCcw} />
              恢复之前的草稿
            </button>
          )}
          {writable && (
            <p className="learning-quota" role="status">
              {remaining
                ? temporaryQuota ||
                  `本次检查占 1 次练习额度；${remaining.day}（北京时间）上次读取剩余 ${remaining.questions}/100 题，提交时以系统实时核对为准。`
                : "本次检查占 1 次练习额度；作答可先保存，检查时会实时核对当天剩余额度。"}
            </p>
          )}
          {writable &&
            (mode === "disabled" ||
              principal.kind !== "account" ||
              !principal.capabilities.includes("own:learning:grade")) && (
              <p role="status">
                {mode === "disabled"
                  ? "AI 检查尚未启用，可以先保存草稿。"
                  : "当前账号尚未开放 AI 检查权限，可以先保存草稿。"}
              </p>
            )}
          <StudioActionBar
            align="start"
            className="followup-actions"
            aria-label="本轮主要操作"
          >
            {writable && (
              <>
                <button
                  type="button"
                  className="followup-primary"
                  disabled={locked || !gradeReady || busy}
                  {...actionPendingProps(pendingControl === "grade")}
                  onClick={() => submit(true)}
                >
                  <ControlIcon icon={Send} />
                  {retry
                    ? "重新提交本版 · 1 次"
                    : unresolved
                      ? "另交一版 · 1 次"
                      : target.mode === "supplement"
                        ? "检查补充 · 1 次"
                        : session.answers.some((a) => a.grade)
                          ? "检查完整重答 · 1 次"
                          : "提交并检查"}
                </button>
                <button
                  type="button"
                  className="followup-auxiliary-action"
                  disabled={
                    locked ||
                    !writable ||
                    !draft.trim() ||
                    draftSynced ||
                    staleTarget ||
                    grading(session) ||
                    (unresolved && sameVersion) ||
                    busy
                  }
                  {...actionPendingProps(pendingControl === "draft")}
                  onClick={() => submit(false)}
                >
                  <ControlIcon icon={Save} />
                  保存草稿
                </button>
              </>
            )}
          </StudioActionBar>
          {grading(session) && !pending && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void loadSession(session.sessionId)}
            >
              <ControlIcon icon={ScanSearch} />
              读取已有批改结果
            </button>
          )}
          {writable && (
            <div className="followup-actions" aria-label="暂时不会或结束追问">
              <button
                type="button"
                disabled={
                  locked ||
                  staleTarget ||
                  grading(session) ||
                  uncertain(session) ||
                  (isGuidedUnknownAnswer(latest) && !draft.trim())
                }
                {...actionPendingProps(pendingControl === "skip")}
                onClick={() => submit(false, draft, true)}
              >
                <ControlIcon icon={CircleHelp} />
                暂时不会
              </button>
              <button
                type="button"
                className="followup-auxiliary-action"
                disabled={
                  locked ||
                  grading(session) ||
                  (unresolved &&
                    sameVersion &&
                    !!draft.trim() &&
                    !draftSynced) ||
                  staleTarget
                }
                {...actionPendingProps(pendingControl === "pause")}
                onClick={() => changeState("pause")}
              >
                <ControlIcon icon={Save} />
                保存，稍后继续
              </button>
              <button
                type="button"
                className="followup-auxiliary-action"
                disabled={
                  locked ||
                  grading(session) ||
                  (unresolved &&
                    sameVersion &&
                    !!draft.trim() &&
                    !draftSynced) ||
                  staleTarget
                }
                {...actionPendingProps(pendingControl === "end")}
                onClick={() => changeState("end")}
              >
                <ControlIcon icon={Flag} />
                保存并提前结束
              </button>
            </div>
          )}
          {writable && (
            <p className="followup-caption">
              稍后继续和结束都会保留记录。只有在练习记录中确认删除，才会移入回收站。
            </p>
          )}
          {(session.state === "archived" ||
            (!unresolved && !grading(session))) && (
            <details
              className="followup-secondary"
              open={session.state === "archived"}
            >
              <DisclosureSummary>其他操作</DisclosureSummary>
              <div className="followup-actions">
                {!(grading(session) || uncertain(session)) && (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => void loadSession(session.sessionId)}
                  >
                    <ControlIcon icon={ScanSearch} />
                    读取已有批改结果
                  </button>
                )}
                {session.state === "archived" ? (
                  <button
                    type="button"
                    disabled={locked || session.readOnly}
                    onClick={() =>
                      void run(async (scope) => {
                        await commit(scope, "restore", {
                          sessionId: session.sessionId,
                          expectedRevision: session.revision,
                        });
                        void refresh(scope);
                      })
                    }
                  >
                    <ControlIcon icon={Undo2} />
                    恢复此追问
                  </button>
                ) : null}
              </div>
            </details>
          )}
          {session.state === "active" && session.guided.state === "passed" && (
            <div className="followup-complete" ref={completeAction}>
              {latest?.grade?.verdict !== "correct" ||
              latest.grade.formatIssues?.length ? (
                <p>反馈格式异常，成绩待核对。</p>
              ) : (
                <FollowupCompletion
                  key={session.sessionId}
                  session={session}
                  accountId={accountId}
                  csrfToken={csrfToken}
                  disabled={locked}
                  onOriginal={
                    onOriginal
                      ? () => onOriginal(session.guided!.basis)
                      : onBack
                  }
                  onNext={(candidate) => openCandidate(candidate, "open-next")}
                  recommendation={
                    related
                      ? {
                          candidate: related,
                          name: materialName!(
                            related.source.materialVersionId,
                          )!,
                        }
                      : undefined
                  }
                />
              )}
            </div>
          )}
        </div>
      )}
      {immersive && !showBasisInline && source}
      {immersive && metadata}
    </section>
  );
  return immersive && typeof document !== "undefined"
    ? createPortal(surface, document.body)
    : surface;
}
