"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import { learningArchiveBlockedMessage } from "../../lib/learning/domain";
import type {
  FollowupCandidate,
  LearningSession,
} from "../../lib/learning/domain";
import { LeavePromptCoordinator } from "../../lib/leave-prompt.mjs";
import { useTemporaryLearningQuota } from "../../hooks/use-temporary-learning-quota";
import {
  canUsePrivateLearning,
  createLearningClient,
  LearningClientError,
  ConfirmedUnsentGrade,
  LearningMutationQueue,
  type LearningHistory,
  type LearningMutationInput,
  type LearningRoute,
  type PracticeRemaining,
} from "../../lib/learning/client";
import {
  followupContext,
  sameFollowupBasis,
  type FollowupBasis,
  type FollowupContext,
} from "../../lib/learning/followup-context";
import { useRetainedState } from "../../hooks/use-retained-state";
import "./native-followup.css";
import { LearningProgressStatus } from "./LearningProgressStatus";

type Props = {
  principal: TrustedPrincipal;
  csrfToken: string;
  mode: "disabled" | "synthetic" | "approved_live";
  practiceSessionId?: string;
  materialVersionId?: string;
  practiceRequestId?: number;
  followupBasis?: FollowupBasis;
  invalidFollowupTarget?: boolean;
  onSessionOpen?: (sessionId: string) => void;
  onSessionClose?: () => void;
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
const uncertain = (value: LearningSession) =>
  value.job?.state === "unknown" || value.job?.delivery === "possibly_sent";
const grading = (value: LearningSession) =>
  !!value.job && ["queued", "running", "validated"].includes(value.job.state);
const stamp = (value: string) =>
  new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });

export function NativeFollowupPanel(props: Props) {
  if (
    !canUsePrivateLearning(props.principal) ||
    props.principal.kind !== "account" ||
    !props.csrfToken
  )
    return null;
  return (
    <BoundFollowupPanel
      key={JSON.stringify([
        props.principal,
        props.csrfToken,
        props.materialVersionId,
      ])}
      {...props}
      accountId={props.principal.accountId}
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
  invalidFollowupTarget = false,
  onSessionOpen,
  onSessionClose,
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
  const requested = useRef("");
  const leave = useRef(new LeavePromptCoordinator());
  const [candidates, setCandidates] = useState<FollowupCandidate[]>([]);
  const [history, , beginHistoryRead] = useRetainedState<LearningHistory>(
    "learning:followup-history",
    [],
  );
  const [session, setSession] = useState<LearningSession | null>(null);
  const [contextRetry, setContextRetry] = useState(0);
  const [parentContext, setParentContext] = useState<{
    key: string;
    state: "loading" | "ready" | "unavailable" | "failed";
    value?: FollowupContext;
  } | null>(null);
  const [gradeOperationId, setGradeOperationId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [remaining, setRemaining] = useState<PracticeRemaining | null>(null);
  const temporaryQuota = useTemporaryLearningQuota(
    remaining?.temporaryUnlimitedUntil,
  );
  const [busy, setBusy] = useState(false),
    [pending, setPending] = useState(false),
    [conflict, setConflict] = useState(false);
  const [refreshLoading, setRefreshLoading] = useState(false);
  const [loaded, setLoaded] = useState(false),
    [error, setError] = useState(""),
    [refreshError, setRefreshError] = useState(""),
    [notice, setNotice] = useState("");
  const live = useCallback(
    (scope: Scope) =>
      !scope.controller.signal.aborted && scopeRef.current === scope,
    [],
  );
  useEffect(() => {
    onProtectionChange?.(
      !!draft || busy || pending,
      JSON.stringify({ sessionId: session?.sessionId, draft, pending, busy }),
    );
  }, [draft, busy, pending, session?.sessionId, onProtectionChange]);
  useEffect(() => () => onProtectionChange?.(false), [onProtectionChange]);
  const refresh = useCallback(
    async (scope: Scope) => {
      const confirmHistory = beginHistoryRead();
      const read = ++scope.read;
      const current = () => live(scope) && read === scope.read;
      if (!current()) return;
      setRefreshError("");
      setRefreshLoading(true);
      const failed = () => {
        if (current())
          setRefreshError("追问或最近记录尚未读取完整，请刷新重试。");
      };
      await Promise.all([
        scope.client.followups().then((value) => {
          if (!current()) return;
          setCandidates(value);
          setLoaded(true);
        }, failed),
        scope.client.history().then((value) => {
          if (current()) confirmHistory(value);
        }, failed),
      ]);
      if (current()) setRefreshLoading(false);
    },
    [live, beginHistoryRead],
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
    // A bound component owns one authenticated scope, including StrictMode setups.
  }, [accountId, csrfToken, refresh]);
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
  const currentInProgress = Boolean(
    session?.state === "active" && session.guided?.state !== "passed",
  );
  const targetDiffers = Boolean(
    followupBasis &&
    session?.guided &&
    !sameFollowupBasis(followupBasis, session.guided.basis),
  );
  // An active answer keeps its own context when a different feedback is selected.
  // The requested basis remains pending until the user finishes that answer.
  const contextBasis =
    currentInProgress && session?.guided
      ? session.guided.basis
      : (followupBasis ?? session?.guided?.basis);
  const contextSessionId = contextBasis?.sessionId;
  const contextAnswerId = contextBasis?.answerId;
  const contextKey =
    contextSessionId && contextAnswerId
      ? `${contextSessionId}:${contextAnswerId}`
      : "";
  const context = parentContext?.key === contextKey ? parentContext : null;
  useEffect(() => {
    const scope = scopeRef.current;
    if (!active || !scope || !contextSessionId || !contextAnswerId) return;
    let visible = true;
    const key = `${contextSessionId}:${contextAnswerId}`;
    void Promise.resolve().then(async () => {
      if (!visible || !live(scope)) return;
      setParentContext({ key, state: "loading" });
      try {
        const parent = await scope.client.session(contextSessionId);
        if (!visible || !live(scope)) return;
        const value = followupContext(parent, {
          sessionId: contextSessionId,
          answerId: contextAnswerId,
        });
        setParentContext(
          value
            ? { key, state: "ready", value }
            : { key, state: "unavailable" },
        );
      } catch {
        if (visible && live(scope)) setParentContext({ key, state: "failed" });
      }
    });
    return () => {
      visible = false;
    };
  }, [active, contextSessionId, contextAnswerId, contextRetry, live]);
  const rememberSession = (value: LearningSession) => {
    requested.current = `${navigation.current.practiceRequestId}:${value.sessionId}`;
    // A completed background read/open may update retained memory, but must not
    // navigate back after the user has hidden this panel or changed modes.
    if (navigation.current.active)
      navigation.current.onSessionOpen?.(value.sessionId);
  };
  const accept = (value: LearningSession, scope: Scope, clearDraft = false) => {
    if (value.mode !== "drill" || !value.guided)
      throw new LearningClientError("INVALID_RESPONSE");
    if (!live(scope)) return;
    setSession(value);
    if (clearDraft) setDraft("");
  };
  const run = async (action: (scope: Scope) => Promise<void>) => {
    const scope = scopeRef.current;
    if (!scope || working.current) return;
    working.current = true;
    scope.read++;
    setRefreshLoading(false);
    setBusy(true);
    setError("");
    setRefreshError("");
    setNotice("");
    try {
      await action(scope);
    } catch (failure) {
      if (failure instanceof ConfirmedUnsentGrade && live(scope)) {
        accept(failure.session, scope);
        gradeUncertain.current = false;
      }
      if (
        pendingRoute.current === "grade" &&
        failure instanceof LearningClientError &&
        failure.code === "GRADE_UNCERTAIN"
      )
        gradeUncertain.current = true;
      if (live(scope))
        setError(
          failure instanceof LearningClientError &&
            failure.code === "ARCHIVE_BLOCKED"
            ? learningArchiveBlockedMessage
            : failure instanceof ConfirmedUnsentGrade
              ? "本轮检查未发送，作答已保留。请调整作答后重试。"
              : gradeUncertain.current
                ? "检查发送状态尚不确定，作答与原操作已保留。核对操作将只读取已有结果，不会重发检查。"
                : failure instanceof LearningClientError &&
                    failure.code === "SOURCE_UNAVAILABLE" &&
                    pendingRoute.current === "open"
                  ? "这道题的追问当前不可用，可能已掌握、已完成追问或来源已变化。原反馈与原操作仍保留，未改开其他题。"
                  : scope.queue.hasConflict
                    ? "练习状态已变化，草稿已保留。请只读刷新当前练习，核对后再保存。"
                    : scope.queue.hasPending
                      ? "操作结果尚未核对，原操作与草稿已保留。请核对原操作，暂勿重复提交。"
                      : failure instanceof LearningClientError &&
                          failure.code === "USAGE_LIMIT"
                        ? "批改额度不足，已保存的作答仍会保留，请稍后再检查。"
                        : "此次读取或操作未完成，当前作答已保留，请重试。",
        );
    } finally {
      working.current = false;
      if (live(scope)) {
        setBusy(false);
        setPending(scope.queue.hasPending);
        setConflict(scope.queue.hasConflict);
      }
    }
  };
  const commit = async (
    scope: Scope,
    route: LearningRoute,
    input: LearningMutationInput,
  ) => {
    pendingRoute.current = route;
    setOperationRoute(route);
    if (route === "grade") gradeUncertain.current = false;
    const work = scope.queue.perform(route, input);
    setGradeOperationId(
      route === "grade" ? scope.queue.pendingOperationId : null,
    );
    const result = await work;
    if (live(scope)) setGradeOperationId(null);
    if (
      route === "open" &&
      "basis" in input &&
      input.basis &&
      !sameFollowupBasis(result.session.guided?.basis, input.basis)
    )
      throw new LearningClientError("INVALID_RESPONSE");
    accept(result.session, scope);
    return result.session;
  };
  const allowReplacement = () => {
    if (!draft) return true;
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
      session.guided?.state !== "passed"
    ) {
      setNotice("请先补答当前小问，或保存并提前结束，再切换其他追问。");
      return;
    }
    if (
      working.current ||
      pending ||
      (id !== session?.sessionId && !allowReplacement())
    )
      return;
    await run(async (scope) => {
      try {
        const value = await scope.client.session(id);
        accept(value, scope, id !== session?.sessionId);
        if (live(scope) && id !== practiceSessionId) rememberSession(value);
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
    requested.current = request;
    void Promise.resolve().then(() => loadSession(practiceSessionId));
  });
  const writable =
    !!session &&
    session.state === "active" &&
    !session.readOnly &&
    session.guided?.state !== "passed";
  const canGrade = (value: LearningSession) =>
    mode !== "disabled" &&
    principal.kind === "account" &&
    principal.capabilities.includes("own:learning:grade") &&
    value.state === "active" &&
    !value.readOnly &&
    !uncertain(value) &&
    !grading(value) &&
    value.guided?.state !== "passed";
  const saveDraft = async (
    scope: Scope,
    value: LearningSession,
    text: string,
  ) => {
    const saved = await commit(scope, "answer", {
      sessionId: value.sessionId,
      expectedRevision: value.revision,
      questionId: value.guided!.questionId,
      answer: text,
    });
    if (live(scope)) setDraft("");
    return saved;
  };
  const submit = (check: boolean, text = draft) => {
    if (!session || !writable || pending || (check && !canGrade(session)))
      return;
    void run(async (scope) => {
      const saved = text.trim()
        ? await saveDraft(scope, session, text)
        : session;
      if (!live(scope)) return;
      if (
        check &&
        scope.mode !== "disabled" &&
        canGrade(saved) &&
        saved.answers.at(-1) &&
        !saved.answers.at(-1)!.grade
      ) {
        await commit(scope, "grade", {
          sessionId: saved.sessionId,
          expectedRevision: saved.revision,
        });
        if (live(scope)) setNotice("作答已保存并检查，请查看反馈。");
      } else setNotice("作答已保存并核对，可以稍后继续检查。");
      void refresh(scope);
    });
  };
  const reconcile = () =>
    void run(async (scope) => {
      if (scope.queue.hasConflict) {
        accept(await scope.queue.recoverConflict(), scope);
        if (live(scope))
          setNotice("已读取最新记录，草稿仍保留，请核对后再决定是否保存。");
        return;
      }
      if (pendingRoute.current === "grade" && session) {
        const current = await scope.client.session(session.sessionId);
        accept(current, scope);
        if (!live(scope)) return;
        const wasUncertain = gradeUncertain.current || uncertain(current);
        const terminal =
          current.job?.state === "complete" ||
          (current.job?.state === "failed" &&
            current.job.delivery === "not_sent") ||
          current.job?.state === "cancelled";
        if (uncertain(current)) gradeUncertain.current = true;
        else if (terminal) gradeUncertain.current = false;
        if (
          wasUncertain ||
          gradeUncertain.current ||
          grading(current) ||
          scope.mode === "disabled"
        ) {
          setNotice(
            terminal && !uncertain(current)
              ? "已只读取得最终状态。请核对反馈；再次点击核对原操作时，只使用原操作 ID 核对回执。"
              : "仅刷新了已有结果。发送状态尚不确定或检查不可用时，不会重发检查。",
          );
          return;
        }
      }
      const result = await scope.queue.retry();
      accept(
        result.session,
        scope,
        pendingRoute.current === "answer" || pendingRoute.current === "open",
      );
      if (live(scope) && pendingRoute.current === "open")
        rememberSession(result.session);
      if (live(scope))
        setNotice("原操作已保存并核对；如需检查作答，请明确点击提交并检查。");
      void refresh(scope);
    });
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
  const openCandidate = (candidate: FollowupCandidate | undefined | null) => {
    if (
      !candidate ||
      invalidFollowupTarget ||
      pending ||
      working.current ||
      (session &&
        session.state !== "archived" &&
        session.guided?.state !== "passed") ||
      !allowReplacement()
    )
      return;
    void run(async (scope) => {
      const opened = await commit(scope, "open", {
        source: candidate.source,
        mode: "drill",
        basis: candidate.basis,
      });
      accept(opened, scope, true);
      if (live(scope)) rememberSession(opened);
      void refresh(scope);
    });
  };
  const openNext = () => {
    if (!followupBasis && !invalidFollowupTarget) openCandidate(next);
  };
  const finish = () => {
    if (!session || session.readOnly || session.state !== "active" || pending)
      return;
    void run(async (scope) => {
      const saved = draft.trim()
        ? await saveDraft(scope, session, draft)
        : session;
      if (!live(scope)) return;
      await commit(scope, "archive", {
        sessionId: saved.sessionId,
        expectedRevision: saved.revision,
      });
      if (live(scope)) {
        setDraft("");
        setNotice("已保存作答并提前结束，可从练习记录恢复。");
      }
      void refresh(scope);
    });
  };
  const latest = session?.answers.at(-1),
    locked = busy || pending;
  const canChoose =
    !session ||
    session.state === "archived" ||
    session.guided?.state === "passed";
  const returnToList = () => {
    if (!canChoose || locked || !allowReplacement()) return;
    void run(async (scope) => {
      if (live(scope)) {
        setSession(null);
        setDraft("");
        onSessionClose?.();
      }
      void refresh(scope);
    });
  };
  const saved = history
    .filter(
      (entry) =>
        entry.mode === "drill" &&
        entry.state === "active" &&
        (!materialVersionId ||
          entry.summary?.materialVersionId === materialVersionId),
    )
    .slice(0, 3);
  const gradeReady =
    !!session &&
    canGrade(session) &&
    (!!draft.trim() || (!!latest && !latest.grade));
  return (
    <section className="native-followup" aria-label="精细追问" hidden={!active}>
      <h3>一次弄懂一个小问题</h3>
      <p>
        先自己解释，再根据反馈补答。追问不会改变掌握度、复习日期或错误次数。
      </p>
      <p>
        点击检查会将已保存的作答交给
        DeepSeek；内测期间管理员可以查看你的作答，用于改进。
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
      {error && <p role="alert">{error}</p>}
      {refreshError && <p role="alert">{refreshError}</p>}
      {remaining && (
        <p role="status" className="learning-quota">
          {temporaryQuota ||
            `北京时间 ${remaining.day} 剩余 ${remaining.questions}/100 题。`}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {pending && (
        <button type="button" disabled={busy} onClick={reconcile}>
          {conflict
            ? "刷新当前练习并保留草稿"
            : operationRoute === "grade"
              ? "查看上次批改状态"
              : operationRoute === "answer"
                ? "确认上次保存结果"
                : "确认上次操作结果"}
        </button>
      )}
      {refreshLoading && <p role="status">正在读取追问与最近记录…</p>}
      {invalidFollowupTarget && (
        <p role="alert">
          追问链接无效，请从具体反馈重新进入。未创建或改开其他题。
        </p>
      )}
      {contextKey && !invalidFollowupTarget && (
        <section aria-label="追问来源与原反馈" className="followup-context">
          <h4>
            {followupBasis && !currentInProgress
              ? "指定错题的上下文"
              : "这次追问来自哪道题"}
          </h4>
          {(!context || context.state === "loading") && (
            <p role="status">正在只读核对原题、原答和反馈…</p>
          )}
          {context?.state === "failed" && (
            <p role="alert">
              原作答读取失败，尚不能确认这道题的追问。未创建或改开其他题。
            </p>
          )}
          {context?.state === "unavailable" && (
            <p role="status">
              指定原作答或反馈当前不可用，未创建或改开其他题。
            </p>
          )}
          {context?.value && (
            <>
              <h5>掌握检测原题</h5>
              <p>{context.value.question}</p>
              <h5>掌握检测原答</h5>
              <p style={{ whiteSpace: "pre-wrap" }}>{context.value.answer}</p>
              <h5>原批改反馈</h5>
              <p>{context.value.feedback}</p>
              <h5>
                {context.value.candidate
                  ? "对应小问题"
                  : "原反馈中的追问（仅供回看）"}
              </h5>
              <p>{context.value.prompt}</p>
              {!context.value.candidate && (
                <p>
                  这条反馈当前没有可用的可靠小问题。原题、原答和反馈仍可查看。
                </p>
              )}
            </>
          )}
          {followupBasis && targetDiffers && currentInProgress && (
            <p role="status">
              当前还有另一道追问，请先保存并提前结束，再开始指定错题的追问。
            </p>
          )}
          {followupBasis &&
            sameFollowupBasis(context?.value?.basis, followupBasis) &&
            context?.value?.candidate &&
            canChoose && (
              <button
                type="button"
                disabled={
                  locked ||
                  Boolean(session && (grading(session) || uncertain(session)))
                }
                onClick={() => openCandidate(context.value?.candidate)}
              >
                开始这题追问
              </button>
            )}
          <button
            type="button"
            disabled={locked || context?.state === "loading"}
            onClick={() => setContextRetry((value) => value + 1)}
          >
            重新读取原题与反馈
          </button>
        </section>
      )}
      {!session && !followupBasis && !invalidFollowupTarget && (
        <div>
          <h4>可继续的追问</h4>
          <p>
            {!loaded
              ? refreshError
                ? "可用追问读取失败，暂时无法判断是否有可用追问。请重试读取。"
                : "正在读取可用追问…"
              : next
                ? `有 ${materialCandidates.length} 项来自本人已检查作答的追问。`
                : "暂时没有可用追问。先完成一次掌握检测并检查作答；只有可靠的小问题才会出现在这里。"}
          </p>
          {next && (
            <button type="button" disabled={locked} onClick={openNext}>
              开始一个小问题
            </button>
          )}
          {practiceSessionId && (
            <button
              type="button"
              disabled={locked}
              onClick={() => void loadSession(practiceSessionId)}
            >
              继续选中的追问
            </button>
          )}
        </div>
      )}
      {canChoose && saved.length > 0 && (
        <div aria-label="最近保存的追问">
          <h4>最近保存的追问</h4>
          <ul>
            {saved.map((entry, index) => (
              <li key={entry.sessionId}>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void loadSession(entry.sessionId)}
                >
                  追问 {index + 1} · {stamp(entry.updatedAt)}
                </button>
              </li>
            ))}
          </ul>
          <p>完整记录可在侧栏“练习记录”查看。</p>
        </div>
      )}
      <button type="button" disabled={locked} onClick={() => void run(refresh)}>
        刷新追问与最近记录
      </button>
      {session?.guided && (
        <div aria-label="当前追问">
          {canChoose && (
            <button type="button" disabled={locked} onClick={returnToList}>
              返回追问列表
            </button>
          )}
          <h4>当前小问题</h4>
          <p className="followup-prompt">{session.guided.prompt}</p>
          {session.readOnly && (
            <p role="status">材料资格已更新，此份追问只读，现有作答仍保留。</p>
          )}
          {session.state === "archived" && (
            <p role="status">此追问已结束，可在保留期内恢复。</p>
          )}
          <LearningProgressStatus
            session={session}
            requestPending={busy && operationRoute === "grade"}
            operationId={gradeOperationId}
            unconfirmedInput={Boolean(
              draft || (pending && operationRoute === "answer"),
            )}
          />
          <p role="status">
            {draft.trim()
              ? pending && operationRoute === "answer"
                ? "保存结果待确认，请确认上次保存结果。"
                : busy && operationRoute === "answer"
                  ? "正在保存并确认作答…"
                  : error
                    ? "作答尚未确认保存，当前输入已保留。"
                    : "当前输入待保存。"
              : latest
                ? "作答已确认保存。"
                : "尚未作答。"}
          </p>
          {latest?.grade && (
            <a
              className="followup-feedback-link"
              href={`#followup-feedback-${session.sessionId}-${latest.answerId}`}
            >
              查看本轮反馈
            </a>
          )}
          {session.answers.map((answer, index) => (
            <article
              className="followup-answer"
              key={answer.answerId}
              id={`followup-feedback-${session.sessionId}-${answer.answerId}`}
            >
              <h4>
                {index === 0 ? "追问作答" : `补答 ${index}`} ·{" "}
                {stamp(answer.savedAt)}
              </h4>
              <p>{answer.text}</p>
              {answer.grade ? (
                <div>
                  <strong>
                    {
                      {
                        correct: "正确",
                        partial: "部分正确，请补答",
                        incorrect: "需要修正，请补答",
                      }[answer.grade.verdict]
                    }
                  </strong>
                  <p>{answer.grade.feedback}</p>
                  {answer.grade.keyPoints?.length ? (
                    <>
                      <h5>理解要点</h5>
                      <ul>
                        {answer.grade.keyPoints.map((point, pointIndex) => (
                          <li key={pointIndex}>{point}</li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </div>
              ) : (
                <p>作答已保存，尚无已核对的检查结果。</p>
              )}
            </article>
          ))}
          {session.guided.state === "needs_correction" && (
            <p role="status">
              看过要点后，请用自己的话重新解释当前问题。补答会追加保存，原答会保留。
            </p>
          )}
          {session.guided.state !== "passed" && (
            <label>
              我的{session.answers.length ? "补答" : "作答"}
              <textarea
                aria-label={`我的${session.answers.length ? "补答" : "作答"}`}
                value={draft}
                maxLength={8000}
                rows={6}
                disabled={
                  locked || !writable || grading(session) || uncertain(session)
                }
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
          )}
          <div className="followup-actions">
            {session.guided.state !== "passed" && (
              <>
                <button
                  type="button"
                  disabled={
                    locked ||
                    !writable ||
                    !draft.trim() ||
                    grading(session) ||
                    uncertain(session)
                  }
                  onClick={() => submit(false)}
                >
                  保存草稿
                </button>
                <button
                  type="button"
                  disabled={locked || !gradeReady}
                  onClick={() => submit(true)}
                >
                  提交并检查
                </button>
                <button
                  type="button"
                  disabled={
                    locked || !writable || !canGrade(session) || !!draft.trim()
                  }
                  onClick={() => submit(true, "不会")}
                >
                  不会，保存并看要点
                </button>
              </>
            )}
            <button
              type="button"
              disabled={locked}
              onClick={() => void loadSession(session.sessionId)}
            >
              读取已有批改结果
            </button>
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
                恢复此追问
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  locked ||
                  session.readOnly ||
                  grading(session) ||
                  uncertain(session)
                }
                onClick={finish}
              >
                保存并提前结束
              </button>
            )}
          </div>
          {session.guided.state === "passed" && (
            <div role="status">
              <p>这一小问已通过，可以继续下一项。</p>
              {next && !followupBasis && !invalidFollowupTarget ? (
                <button
                  type="button"
                  disabled={
                    locked || session.state !== "active" || session.readOnly
                  }
                  onClick={openNext}
                >
                  继续下一项
                </button>
              ) : (
                <p>当前没有其他可用追问。</p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
