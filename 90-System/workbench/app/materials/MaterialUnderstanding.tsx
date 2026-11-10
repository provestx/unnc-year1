"use client";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { ModelProviderName } from "../../components/model-provider-name";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { StudyText } from "../../components/StudyText";
import {
  ArrowDown,
  Check,
  CircleHelp,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "../../components/ui/button";
import { ControlIcon } from "../../components/control-icon";
import { NearLimitHint } from "../../components/near-limit-hint";
import { ActionPendingLabel } from "../../components/action-control";
import { beginPending } from "../../hooks/use-action-pending";
import { actionPendingProps } from "../../lib/action-feedback";
import {
  useRetainedState,
  useRetainedOperation,
} from "../../hooks/use-retained-state";
import {
  canUsePrivateLearning,
  createLearningClient,
  ConfirmedUnsentGrade,
  RejectedUnsentGrade,
  LearningClientError,
  LearningMutationQueue,
  type LearningMutationInput,
  type LearningRoute,
} from "../../lib/learning/client";
import type { LearningSession } from "../../lib/learning/domain";
import type {
  InitialQuestionSet,
  TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { useUnderstandingDrafts } from "../../hooks/use-understanding-drafts";
import {
  normalizeUnderstandingWhitespace,
  unpackUnderstandingFollowup,
} from "../../lib/learning/understanding";
import { isPrivateMaterialAccessFailure } from "../../lib/learning/access-failure";
import "./material-understanding.css";

type Props = {
  principal: TrustedPrincipal;
  csrfToken: string;
  materialVersionId: string;
  materialName?: string;
  originalId?: string;
  initialOpen?: boolean;
  embedded?: boolean;
  inRecord?: boolean;
  initialSessionId?: string;
  recordSelectionVersion?: number;
  onViewRecord?: (sessionId?: string) => void;
  onPrepareQuestions?: () => void;
  mode: "disabled" | "synthetic" | "approved_live";
  onProtectionChange?: (value: boolean, content?: string) => void;
};
type Draft = {
  open: boolean;
  question: string;
  excerpt: string;
  questionId: string;
  sourceSetId?: string;
  sourceSetRevision?: string;
  sessionId?: string;
  recordSelectionVersion?: number;
  newQuestion?: boolean;
};
const freshDraft = (): Draft => ({
  open: false,
  question: "",
  excerpt: "",
  questionId: "",
});
const accessFailure = (error: unknown) => isPrivateMaterialAccessFailure(error);
class UnderstandingOperation {
  controller = new AbortController();
  client: ReturnType<typeof createLearningClient>;
  queue: LearningMutationQueue;
  readonly listeners = new Set<() => void>();
  working = false;
  session: LearningSession | null = null;
  selectionVersion: number | undefined;
  constructor(
    private readonly accountId: string,
    private readonly csrfToken: string,
  ) {
    this.client = createLearningClient({
      accountId,
      csrfToken,
      signal: this.controller.signal,
    });
    this.queue = new LearningMutationQueue(this.client);
  }
  revive() {
    if (!this.controller.signal.aborted) return;
    const pending = this.queue.exportPending();
    this.controller = new AbortController();
    this.client = createLearningClient({
      accountId: this.accountId,
      csrfToken: this.csrfToken,
      signal: this.controller.signal,
    });
    this.queue = new LearningMutationQueue(this.client);
    this.queue.adoptPending(pending);
  }
  notify() {
    this.listeners.forEach((listener) => listener());
  }
  begin() {
    if (this.working) return false;
    this.working = true;
    this.notify();
    return true;
  }
  finish() {
    this.working = false;
    this.notify();
  }
  remember(session: LearningSession | null, selectionVersion?: number) {
    this.session = session;
    this.selectionVersion = selectionVersion;
    this.notify();
  }
}
const disposeScope = (value: { controller: AbortController }) =>
  value.controller.abort();
function isModEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  return (
    (event.metaKey || event.ctrlKey) &&
    event.key === "Enter" &&
    !event.nativeEvent.isComposing &&
    !event.repeat
  );
}
export function MaterialUnderstanding(props: Props) {
  if (
    props.principal.kind !== "account" ||
    !canUsePrivateLearning(props.principal)
  )
    return null;
  return (
    <BoundUnderstanding
      key={
        props.principal.accountId +
        ":" +
        props.materialVersionId +
        ":" +
        props.csrfToken +
        ":" +
        (props.initialSessionId ?? "")
      }
      {...props}
      accountId={props.principal.accountId}
    />
  );
}
function BoundUnderstanding({
  accountId,
  csrfToken,
  materialVersionId,
  materialName,
  originalId,
  initialOpen = false,
  embedded = false,
  inRecord = false,
  initialSessionId,
  recordSelectionVersion,
  onViewRecord,
  onPrepareQuestions,
  mode,
  onProtectionChange,
}: Props & { accountId: string }) {
  // Input remains in the established identity-scoped page cache through app
  // navigation. Credentials and pending mutations are never written to storage.
  const [draft, setDraft] = useRetainedState<Draft>(
    "understanding:draft:" +
      materialVersionId +
      (initialSessionId ? ":" + initialSessionId : ""),
    freshDraft,
  );
  useEffect(() => {
    if (initialOpen) setDraft((value) => ({ ...value, open: true }));
  }, [initialOpen, setDraft]);
  const [initial, setInitial] = useState<InitialQuestionSet | null>(null);
  const [initialReadState, setInitialReadState] = useState<
    "idle" | "loading" | "ready" | "failed"
  >("idle");
  const [resumeReadFailed, setResumeReadFailed] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [session, setSession] = useState<LearningSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const [pollState, setPollState] = useState<"active" | "retrying" | "paused">(
    "active",
  );
  const scope = useRetainedOperation(
    "understanding:operation:" +
      materialVersionId +
      ":" +
      csrfToken +
      (initialSessionId ? ":" + initialSessionId : ""),
    () => new UnderstandingOperation(accountId, csrfToken),
    disposeScope,
  );
  const checkDrafts = useUnderstandingDrafts(accountId);
  const questionKey = JSON.stringify([
    "question",
    materialVersionId,
    initialSessionId ?? "",
  ]);
  useLayoutEffect(() => {
    const retained = checkDrafts.entries.get(questionKey);
    if (!initialSessionId && retained && retained.text !== retained.saved) {
      const [question, excerpt, questionId, sourceSetId, sourceSetRevision] =
        JSON.parse(retained.text) as [string, string, string, string, string];
      setDraft((value) => ({
        ...value,
        question,
        excerpt,
        questionId,
        sourceSetId,
        sourceSetRevision,
        newQuestion: true,
      }));
    }
  }, [checkDrafts, initialSessionId, questionKey, setDraft]);
  useLayoutEffect(() => {
    if (initialSessionId && recordSelectionVersion !== undefined)
      checkDrafts.selections.set(initialSessionId, recordSelectionVersion);
  }, [checkDrafts, initialSessionId, recordSelectionVersion]);
  const selectionIsCurrent = () =>
    !initialSessionId ||
    recordSelectionVersion === undefined ||
    checkDrafts.selections.get(initialSessionId) === recordSelectionVersion;
  const clearRevokedSource = () => {
    setAccessDenied(true);
    setInitial(null);
    setSession(null);
    scope.remember(null);
    setResumeReadFailed(false);
    setInitialReadState("failed");
    setDraft((value) => ({
      ...value,
      excerpt: "",
      questionId: "",
      sourceSetId: undefined,
      sourceSetRevision: undefined,
    }));
  };
  const [, render] = useState(0);
  useEffect(() => {
    const changed = () => render((n) => n + 1);
    checkDrafts.listeners.add(changed);
    return () => {
      checkDrafts.listeners.delete(changed);
    };
  }, [checkDrafts]);
  useEffect(() => {
    const changed = () => {
      render((n) => n + 1);
      if (
        scope.session &&
        (recordSelectionVersion === undefined ||
          scope.selectionVersion === recordSelectionVersion)
      )
        setSession(scope.session);
    };
    scope.listeners.add(changed);
    return () => {
      scope.listeners.delete(changed);
    };
  }, [scope, recordSelectionVersion]);
  const setField = (patch: Partial<Draft>) => {
    if (!selectionIsCurrent()) return;
    if ("question" in patch || "excerpt" in patch || "questionId" in patch) {
      const questionId =
        patch.questionId ??
        (draft.questionId ||
          initial?.questions.find((q) => q.sourceText?.length)?.questionId ||
          "");
      const rebinding = "questionId" in patch || !draft.questionId;
      const sourceSetId = rebinding
        ? (initial?.setId ?? "")
        : (draft.sourceSetId ?? "");
      const sourceSetRevision = rebinding
        ? (initial?.revision ?? "")
        : (draft.sourceSetRevision ?? "");
      patch = { ...patch, questionId, sourceSetId, sourceSetRevision };
      checkDrafts.set(
        questionKey,
        JSON.stringify([
          patch.question ?? draft.question,
          patch.excerpt ?? draft.excerpt,
          questionId,
          sourceSetId,
          sourceSetRevision,
        ]),
        JSON.stringify(["", "", questionId, sourceSetId, sourceSetRevision]),
      );
    }
    setDraft((value) => ({ ...value, ...patch }));
  };
  const accept = (value: LearningSession) => {
    if (
      value.mode !== "understanding" ||
      value.source.selection.materialVersionId !== materialVersionId
    )
      throw new Error("Source mismatch");
    if (!selectionIsCurrent()) return value;
    setResumeReadFailed(false);
    const expectedQuestion =
      draft.question.trim() || "请解释我选中的这段资料。";
    if (
      value.understanding?.question === expectedQuestion &&
      value.source.selection.setId === draft.sourceSetId &&
      value.source.selection.setRevision === draft.sourceSetRevision &&
      value.source.selection.questionIds[0] === draft.questionId &&
      (value.understanding.excerpt ?? "") ===
        normalizeUnderstandingWhitespace(draft.excerpt)
    )
      checkDrafts.confirm(
        questionKey,
        JSON.stringify([
          draft.question,
          draft.excerpt,
          draft.questionId,
          draft.sourceSetId ?? "",
          draft.sourceSetRevision ?? "",
        ]),
      );
    scope.remember(value, recordSelectionVersion);
    setPollState("active");
    setSession(value);
    setField({
      sessionId: value.sessionId,
      newQuestion: false,
      recordSelectionVersion,
    });
    return value;
  };
  useEffect(() => {
    if (!draft.open) return;
    const current = scope;
    if (!current) return;
    current.revive();
    let active = true;
    const readController = new AbortController();
    const readClient = createLearningClient({
      accountId,
      csrfToken,
      signal: AbortSignal.any([
        current.controller.signal,
        readController.signal,
      ]),
    });
    const timeout = window.setTimeout(() => readController.abort(), 15000);
    void (async () => {
      let initialLoaded = false;
      current.revive();
      setBusy(true);
      setError("");
      setResumeReadFailed(false);
      setInitialReadState("loading");
      try {
        if (current.queue.hasPending) {
          try {
            const saved = current.queue.hasConflict
              ? await current.queue.recoverConflict()
              : (await current.queue.retry()).session;
            if (active) accept(saved);
          } catch (failure) {
            if (
              active &&
              current.queue.hasPending &&
              !(
                failure instanceof LearningClientError &&
                failure.code === "PENDING_OPERATION"
              )
            )
              setResumeReadFailed(true);
          }
        }
        const selectedAnotherRecord =
          recordSelectionVersion !== undefined &&
          draft.recordSelectionVersion !== recordSelectionVersion;
        if (initialSessionId && (!draft.newQuestion || selectedAnotherRecord)) {
          // The record can lead to a new follow-up session. On remount, resume
          // the confirmed current session rather than replacing it with the
          // original history selection.
          const saved = await readClient.session(
            selectedAnotherRecord
              ? initialSessionId
              : (draft.sessionId ??
                  scope.session?.sessionId ??
                  initialSessionId),
          );
          if (active) {
            accept(saved);
            setInitialReadState("ready");
          }
          return;
        }
        const value = await readClient.initial(
          materialVersionId,
          "understanding",
        );
        if (!active) return;
        initialLoaded = true;
        setInitial(value);
        setInitialReadState("ready");
        // Recover only a confirmed server session. Navigation never replays a
        // paid request; queued/running/unknown jobs are read-only until settled.
        const pointer = draft.sessionId ?? scope.session?.sessionId;
        const history =
          pointer || draft.newQuestion || draft.question.trim() || draft.excerpt
            ? null
            : await readClient.history(true);
        const id =
          pointer ??
          history?.find(
            (e) =>
              e.state === "active" &&
              e.summary?.materialVersionId === materialVersionId,
          )?.sessionId;
        if (id) {
          const saved = await readClient.session(id);
          if (active) {
            accept(saved);
            setInitialReadState("ready");
          }
        }
      } catch (failure) {
        if (active) {
          if (accessFailure(failure)) {
            clearRevokedSource();
            return;
          }
          setInitialReadState(initialLoaded ? "ready" : "failed");
          setResumeReadFailed(true);
          setError(
            initialLoaded
              ? "资料已读取，但讲解记录未能核对。请重新读取记录后继续。"
              : "资料或讲解记录读取未完成。输入仍保留，请重新读取。",
          );
        }
      } finally {
        window.clearTimeout(timeout);
        if (active) setBusy(false);
      }
    })();
    return () => {
      active = false;
      window.clearTimeout(timeout);
      readController.abort();
    };
    // Opening or changing material creates a fresh authenticated read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.open, accountId, csrfToken, materialVersionId, initialSessionId]);
  const pendingJob =
    session?.job &&
    ["queued", "running", "validated"].includes(session.job.state);
  useEffect(() => {
    const current = scope;
    if (!draft.open || !current || !session || !pendingJob) return;
    let active = true;
    let failures = 0;
    let timer: number;
    const poll = async () => {
      try {
        const value = await current.client.session(session.sessionId);
        if (active) {
          setPollState("active");
          accept(value);
        }
      } catch (failure) {
        if (!active) return;
        if (accessFailure(failure)) {
          clearRevokedSource();
          return;
        }
        failures++;
        setPollState(failures >= 3 ? "paused" : "retrying");
        // Retry reads only, serially and with a finite budget. A failed GET
        // never replays a paid request or changes an unknown job's delivery.
        if (failures < 3)
          timer = window.setTimeout(poll, 2000 * 2 ** (failures - 1));
      }
    };
    timer = window.setTimeout(poll, 2000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.open, session, pendingJob]);
  const sourceChanged = Boolean(
    !session &&
    initial &&
    draft.questionId &&
    (draft.sourceSetId !== initial.setId ||
      draft.sourceSetRevision !== initial.revision ||
      !initial.questions.some(
        (q) => q.questionId === draft.questionId && q.sourceText?.length,
      )),
  );
  const sourceQuestion =
    session?.source.questions[0] ??
    (sourceChanged
      ? undefined
      : draft.questionId
        ? initial?.questions.find((q) => q.questionId === draft.questionId)
        : initial?.questions.find((q) => q.sourceText?.length));
  const sourceMissingConfirmed =
    initialReadState === "ready" &&
    !busy &&
    !error &&
    !sourceChanged &&
    !sourceQuestion?.sourceText?.length;
  const readBlocked = !session && initialReadState !== "ready";
  const showQuestionControls =
    !readBlocked &&
    Boolean(
      session || !sourceMissingConfirmed || draft.question || draft.excerpt,
    );
  const explanationAnswer = session?.answers.find(
    (a) => a.grade?.understanding,
  );
  const explanation = explanationAnswer?.grade?.understanding;
  const latest = session?.answers.at(-1);
  // Drafts stay in the account-scoped memory and follow the exact check.
  const checkKey = JSON.stringify([
    "check",
    materialVersionId,
    session?.sessionId ?? "",
    session?.source.questions[0]?.questionId ?? "",
    session?.understanding?.checkPrompt ?? "",
  ]);
  const answer = checkDrafts.entries.get(checkKey)?.text ?? "";
  const followupKey = JSON.stringify([
    "followup",
    materialVersionId,
    session?.sessionId ?? "",
    session?.source.questions[0]?.questionId ?? "",
    session?.understanding?.question ?? "",
  ]);
  const followup = checkDrafts.entries.get(followupKey)?.text ?? "";
  const checkAnswers =
    session?.answers.filter(
      (answer) => answer.answerId !== explanationAnswer?.answerId,
    ) ?? [];
  const protectedInput =
    scope.queue.hasPending ||
    scope.working ||
    (!session && Boolean(draft.question || draft.excerpt)) ||
    checkDrafts.dirty();
  useEffect(() => {
    onProtectionChange?.(
      protectedInput,
      JSON.stringify([
        draft.question,
        draft.excerpt,
        answer,
        followup,
        scope.queue.pendingOperationId,
      ]),
    );
  }, [
    protectedInput,
    draft.question,
    draft.excerpt,
    answer,
    followup,
    scope.queue.pendingOperationId,
    onProtectionChange,
  ]);
  useEffect(() => () => onProtectionChange?.(false), [onProtectionChange]);
  const uncertain =
    session?.job?.state === "unknown" ||
    (session?.job?.state === "queued" &&
      session.job.delivery === "possibly_sent") ||
    (!pendingJob && session?.job?.delivery === "possibly_sent") ||
    (session?.job?.state === "failed" && !session.job.delivery);
  const locked =
    busy ||
    resumeReadFailed ||
    scope.working ||
    !!pendingJob ||
    !!uncertain ||
    !!session?.readOnly ||
    session?.state === "archived";
  const lockReason =
    session?.state === "archived"
      ? "这次讲解已经归档，不能继续改这一条。点下方「新建空白问题」即可另开一条。"
      : resumeReadFailed
        ? "讲解记录还没核对上。先重试读取，避免再发一次请求。"
        : uncertain
          ? "结果还没确认。请查看进度；查看不会再扣额度。"
          : pendingJob
            ? "正在生成讲解，请稍等。确认前不要另开一条。"
            : session?.readOnly
              ? "当前是只读记录，不能在这里继续提问。"
              : "";
  const run = async (work: (current: typeof scope) => Promise<void>) => {
    const current = scope;
    if (!current.begin()) return;
    beginPending(() => {
      setBusy(true);
      setError("");
    });
    try {
      await work(current);
    } catch (failure) {
      if (!current.controller.signal.aborted) {
        if (accessFailure(failure)) {
          clearRevokedSource();
          return;
        }
        if (failure instanceof ConfirmedUnsentGrade) accept(failure.session);
        setError(
          failure instanceof ConfirmedUnsentGrade
            ? "本次请求已确认未发送，输入已保留。请查看下方状态后再继续。"
            : failure instanceof RejectedUnsentGrade
              ? failure.code === "MODEL_DISABLED"
                ? "模型暂未启用，本次请求未发送。输入已保留，请稍后再试。"
                : "本次请求未发送，输入已保留。请核对问题与资料后再试。"
              : "操作结果未确认，输入仍保留。先核对当前状态或重试同一操作；不要另开讲解重复提交。",
        );
      }
    } finally {
      current.finish();
      if (!current.controller.signal.aborted) setBusy(false);
    }
  };
  const perform = async (
    current: typeof scope,
    route: LearningRoute,
    input: LearningMutationInput,
    stillCurrent?: () => boolean,
  ) => {
    const result = await current.queue.perform(
      route,
      input,
      route === "grade" ? { backgroundGrade: true } : undefined,
    );
    return stillCurrent && !stillCurrent()
      ? result.session
      : accept(result.session);
  };
  const generate = () =>
    run(async (current) => {
      if (!session && (!sourceQuestion || !initial)) return;
      let value = session;
      if (!value) {
        const question = draft.question.trim() || "请解释我选中的这段资料。";
        value = await perform(current, "open", {
          mode: "understanding",
          source: {
            materialVersionId,
            setId: initial!.setId,
            setRevision: initial!.revision,
            questionIds: [sourceQuestion!.questionId],
          },
          understanding: {
            question,
            ...(draft.excerpt
              ? { excerpt: normalizeUnderstandingWhitespace(draft.excerpt) }
              : {}),
          },
        });
        if (!selectionIsCurrent()) return;
      }
      if (!value.answers.length)
        value = await perform(current, "answer", {
          sessionId: value.sessionId,
          expectedRevision: value.revision,
          questionId: value.source.questions[0].questionId,
          answer: value.understanding!.question,
        });
      if (!selectionIsCurrent()) return;
      if (value.answers.at(-1)?.grade || value.job?.state === "unknown") return;
      await perform(current, "grade", {
        sessionId: value.sessionId,
        expectedRevision: value.revision,
      });
    });
  const submitFollowup = () =>
    run(async (current) => {
      if (!session || !explanation || !followup.trim()) return;
      const submittedFollowup = checkDrafts.entries.get(followupKey);
      if (!submittedFollowup) return;
      const followupIsCurrent = () =>
        selectionIsCurrent() &&
        checkDrafts.entries.get(followupKey)?.revision ===
          submittedFollowup.revision;
      // A follow-up is a new assisted explanation, never an answer to the check.
      // Include the previous explanation as untrusted conversational context.
      const text = followup.trim();
      const previousRaw = session.understanding?.question ?? "";
      const priorQuestion = (
        unpackUnderstandingFollowup(previousRaw)?.question ?? previousRaw
      ).slice(0, 300);
      const question = `针对上次讲解继续追问（长度${text.length}）：${text}\n上次问题摘要（长度${priorQuestion.length}）：${priorQuestion}\n上次讲解摘要（仅供上下文）：${explanation.explanation.slice(0, 600)}`;
      let value = await perform(
        current,
        "open",
        {
          mode: "understanding",
          source: session.source.selection,
          understanding: {
            question,
            ...(session.understanding?.excerpt
              ? { excerpt: session.understanding.excerpt }
              : {}),
          },
        },
        followupIsCurrent,
      );
      if (!followupIsCurrent()) return;
      if (!checkDrafts.clearIfRevision(followupKey, submittedFollowup.revision))
        return;
      value = await perform(current, "answer", {
        sessionId: value.sessionId,
        expectedRevision: value.revision,
        questionId: value.source.questions[0].questionId,
        answer: value.understanding!.question,
      });
      if (!selectionIsCurrent()) return;
      await perform(current, "grade", {
        sessionId: value.sessionId,
        expectedRevision: value.revision,
      });
    });
  const submitCheck = () =>
    run(async (current) => {
      if (!session || !answer.trim()) return;
      let value = session;
      if (value.answers.at(-1)?.text !== answer || value.answers.at(-1)?.grade)
        value = await perform(current, "answer", {
          sessionId: value.sessionId,
          expectedRevision: value.revision,
          questionId: value.source.questions[0].questionId,
          answer,
        });
      if (value.answers.at(-1)?.text === answer)
        checkDrafts.confirm(checkKey, answer);
      if (!selectionIsCurrent()) return;
      await perform(current, "grade", {
        sessionId: value.sessionId,
        expectedRevision: value.revision,
      });
    });
  const refresh = () =>
    run(async (current) => {
      current.revive();
      if (current.queue.hasPending) {
        const result = current.queue.hasConflict
          ? await current.queue.recoverConflict()
          : (await current.queue.retry()).session;
        accept(result);
      } else if (
        initialSessionId &&
        recordSelectionVersion !== undefined &&
        draft.recordSelectionVersion !== recordSelectionVersion
      ) {
        accept(await current.client.session(initialSessionId));
      } else if (
        session ||
        draft.sessionId ||
        (initialSessionId && !draft.newQuestion)
      )
        accept(
          await current.client.session(
            session?.sessionId ?? draft.sessionId ?? initialSessionId!,
          ),
        );
      else {
        setInitialReadState("loading");
        setResumeReadFailed(false);
        let initialLoaded = false;
        const readController = new AbortController();
        const timeout = window.setTimeout(() => readController.abort(), 15000);
        const readClient = createLearningClient({
          accountId,
          csrfToken,
          signal: AbortSignal.any([
            current.controller.signal,
            readController.signal,
          ]),
        });
        try {
          setInitial(
            await readClient.initial(materialVersionId, "understanding"),
          );
          initialLoaded = true;
          setInitialReadState("ready");
          if (draft.newQuestion || draft.question.trim() || draft.excerpt)
            return;
          const history = await readClient.history(true);
          const found = history.find(
            (e) =>
              e.state === "active" &&
              e.summary?.materialVersionId === materialVersionId,
          );
          if (found) accept(await readClient.session(found.sessionId));
        } catch (failure) {
          if (accessFailure(failure)) {
            clearRevokedSource();
            return;
          }
          if (initialLoaded) {
            setInitialReadState("ready");
            setResumeReadFailed(true);
            setError("资料已读取，但讲解记录未能核对。请重新读取记录后继续。");
            return;
          }
          setInitialReadState("failed");
          throw failure;
        } finally {
          window.clearTimeout(timeout);
        }
      }
    });
  const startNewQuestion = (keepSource: boolean) =>
    run(async (current) => {
      if (!session) return;
      const available =
        initial ??
        (await current.client.initial(materialVersionId, "understanding"));
      if (!selectionIsCurrent()) return;
      if (!available) {
        setError("当前资料片段尚未准备好，请先准备资料片段。");
        return;
      }
      setInitial(available);
      setInitialReadState("ready");
      const retained = checkDrafts.entries.get(questionKey);
      if (retained && retained.text !== retained.saved) {
        const [question, excerpt, questionId, sourceSetId, sourceSetRevision] =
          JSON.parse(retained.text) as [string, string, string, string, string];
        scope.remember(null, recordSelectionVersion);
        setSession(null);
        setDraft({
          ...freshDraft(),
          open: true,
          newQuestion: true,
          recordSelectionVersion,
          question,
          excerpt,
          questionId,
          sourceSetId,
          sourceSetRevision,
        });
        setError("已恢复此记录下未提交的问题草稿，请核对资料片段后继续。");
        return;
      }
      const questionId = keepSource
        ? session.source.questions[0].questionId
        : "";
      const excerpt = keepSource ? (session.understanding?.excerpt ?? "") : "";
      if (
        keepSource &&
        (available.setId !== session.source.selection.setId ||
          available.revision !== session.source.selection.setRevision ||
          !available.questions.some(
            (q) =>
              q.questionId === questionId &&
              q.sourceText?.some(
                (source) =>
                  !excerpt ||
                  normalizeUnderstandingWhitespace(source.text).includes(
                    normalizeUnderstandingWhitespace(excerpt),
                  ),
              ),
          ))
      ) {
        setError("当前资料片段已不可用，请新建空白问题并重新选择片段。");
        return;
      }
      scope.remember(null, recordSelectionVersion);
      setSession(null);
      setDraft({
        ...freshDraft(),
        open: true,
        newQuestion: true,
        recordSelectionVersion,
        questionId,
        excerpt,
        sourceSetId: keepSource ? available.setId : "",
        sourceSetRevision: keepSource ? available.revision : "",
      });
      checkDrafts.set(
        questionKey,
        JSON.stringify([
          "",
          excerpt,
          questionId,
          keepSource ? available.setId : "",
          keepSource ? available.revision : "",
        ]),
        JSON.stringify([
          "",
          "",
          questionId,
          keepSource ? available.setId : "",
          keepSource ? available.revision : "",
        ]),
      );
    });
  const rawQuestion = session?.understanding?.question ?? "";
  const followupContext = unpackUnderstandingFollowup(rawQuestion);
  const actualSources = session?.source.questions[0]?.sourceText ?? [];
  const excerpt = session?.understanding?.excerpt;
  const generateBlockedReason =
    mode === "disabled"
      ? "当前模型未启用，输入仍保留。"
      : locked
        ? lockReason || "正在处理，请稍候。"
        : !sourceQuestion?.sourceText?.length
          ? "还没有可讲解的文字。"
          : !session && !draft.question.trim() && !draft.excerpt
            ? "请先选一段原文，或写下你的问题。"
            : scope.queue.hasPending
              ? "还有未完成的操作，请先核对或重试。"
              : "";
  return (
    <section className="material-understanding" aria-label="帮我理解当前资料">
      {(!embedded || !inRecord) && (
        <div className="understanding-toolbar">
          {!embedded && (
            <Button
              variant="outline"
              onClick={() => setField({ open: !draft.open })}
              aria-expanded={draft.open}
            >
              <ControlIcon icon={CircleHelp} />
              帮我理解
            </Button>
          )}
          {!inRecord && (
            <a
              className="understanding-record-link"
              href="/history?hmode=understanding"
              onClick={(event) => {
                if (
                  onViewRecord &&
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey
                ) {
                  event.preventDefault();
                  onViewRecord();
                }
              }}
            >
              理解记录
            </a>
          )}
        </div>
      )}
      {draft.open && accessDenied && (
        <div className="understanding-read-state" role="alert">
          登录状态或资料权限已变化，已隐藏资料。请重新登录或确认权限后刷新页面。
        </div>
      )}
      {draft.open && !accessDenied && (
        <div className="understanding-content">
          <h3>{materialName ? `正在讲解：${materialName}` : "讲解当前资料"}</h3>
          {readBlocked && (
            <div
              className="understanding-read-state"
              role={initialReadState === "failed" ? "alert" : "status"}
            >
              <h3>
                {initialReadState === "failed"
                  ? "资料尚未就绪"
                  : "正在读取资料"}
              </h3>
              <p>
                {initialReadState === "failed"
                  ? "读取未完成，当前不能开始讲解。"
                  : "正在核对可用资料片段。"}
              </p>
              {initialReadState === "failed" && (
                <Button disabled={busy} onClick={() => void refresh()}>
                  <ControlIcon icon={RefreshCw} />
                  重新读取资料
                </Button>
              )}
              {(draft.question || draft.excerpt) && (
                <details className="understanding-retained" open>
                  <DisclosureSummary>保留的输入</DisclosureSummary>
                  {draft.excerpt && <p>已选片段：{draft.excerpt}</p>}
                  <label>
                    你的问题
                    <textarea
                      aria-label="保留的资料问题"
                      value={draft.question}
                      onChange={(event) =>
                        setField({ question: event.target.value })
                      }
                    />
                  </label>
                </details>
              )}
            </div>
          )}
          {!readBlocked && resumeReadFailed && (
            <div className="understanding-read-state" role="alert">
              <p>资料已读取，但讲解记录尚未核对。为避免重复提交，请先重试。</p>
              <Button disabled={busy} onClick={() => void refresh()}>
                <ControlIcon icon={RefreshCw} />
                重试读取讲解记录
              </Button>
            </div>
          )}
          {!readBlocked && (
            <p className="understanding-muted">
              内容交给
              <ModelProviderName />
              ；讲解和检查各占用一次练习额度。
            </p>
          )}
          {lockReason && (
            <div className="understanding-read-state" role="status">
              <p>{lockReason}</p>
            </div>
          )}
          {originalId && (
            <a
              className="understanding-original-link"
              href={
                "/api/local/v2/materials/original?originalId=" +
                encodeURIComponent(originalId)
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              查看原资料
            </a>
          )}
          {!readBlocked &&
            !session &&
            initial?.questions.some((q) => q.sourceText?.length) && (
              <label>
                当前资料片段
                <select
                  aria-label="当前资料页或片段"
                  value={sourceQuestion?.questionId ?? ""}
                  disabled={locked}
                  onChange={(event) =>
                    setField({ questionId: event.target.value, excerpt: "" })
                  }
                >
                  {sourceChanged && (
                    <option value="" disabled>
                      资料已变化，请重新选择片段
                    </option>
                  )}
                  {initial.questions
                    .filter((q) => q.sourceText?.length)
                    .map((q) => (
                      <option key={q.questionId} value={q.questionId}>
                        {q.prompt.startsWith("第 ")
                          ? `${q.prompt}：${normalizeUnderstandingWhitespace(q.sourceText![0].text).slice(0, 80)}`
                          : `${q.sourceText![0].unit ?? "page"} ${q.sourceText![0].page}: ${normalizeUnderstandingWhitespace(q.sourceText![0].text).slice(0, 100)}`}
                      </option>
                    ))}
                </select>
              </label>
            )}
          {!readBlocked &&
            !session &&
            initial?.questions.some((q) => q.sourceText?.length) && (
              <p className="understanding-muted">
                讲解仅使用所选片段，可能不覆盖整份资料。
              </p>
            )}
          {sourceChanged && (
            <p className="understanding-alert" role="alert">
              原资料片段或题集已变化，请重新选择片段；问题草稿仍保留。
            </p>
          )}
          {!session && draft.excerpt && !sourceChanged && (
            <p>切换资料片段会清除当前选中的原文，问题会保留。</p>
          )}
          {!session && !readBlocked && sourceQuestion?.sourceText?.length && (
            <Button
              className="understanding-jump-question"
              variant="outline"
              onClick={() => questionInput.current?.focus()}
            >
              <ControlIcon icon={ArrowDown} />
              跳到提问输入框
            </Button>
          )}
          {!session && !readBlocked && sourceQuestion?.sourceText?.length ? (
            <div aria-label="资料原文">
              <h4>选择要讲解的原文</h4>
              {sourceQuestion.sourceText.map((text, index) => (
                <div key={index} className="understanding-source">
                  <strong>
                    {text.unit === "slide"
                      ? `第 ${text.page} 张幻灯片`
                      : text.unit === "document"
                        ? `文档单位 ${text.page}（非页码）`
                        : text.unit === "image"
                          ? `第 ${text.page} 张图片`
                          : `第 ${text.page} 页`}
                  </strong>
                  <blockquote
                    onTouchEnd={(event) => {
                      const target = event.currentTarget;
                      window.setTimeout(() => {
                        const selection = window.getSelection();
                        const selected = normalizeUnderstandingWhitespace(
                          selection?.toString() ?? "",
                        );
                        if (
                          !session &&
                          !locked &&
                          selected &&
                          normalizeUnderstandingWhitespace(text.text).includes(
                            selected,
                          ) &&
                          target.contains(selection?.anchorNode ?? null) &&
                          target.contains(selection?.focusNode ?? null)
                        )
                          setField({
                            excerpt: normalizeUnderstandingWhitespace(selected),
                          });
                      }, 0);
                    }}
                    onMouseUp={(event) => {
                      if (session || locked) return;
                      const selection = window.getSelection();
                      const selected = selection?.toString().trim() ?? "";
                      if (
                        selected &&
                        normalizeUnderstandingWhitespace(text.text).includes(
                          normalizeUnderstandingWhitespace(selected),
                        ) &&
                        event.currentTarget.contains(
                          selection?.anchorNode ?? null,
                        ) &&
                        event.currentTarget.contains(
                          selection?.focusNode ?? null,
                        )
                      )
                        setField({
                          excerpt: normalizeUnderstandingWhitespace(selected),
                        });
                    }}
                  >
                    {text.text}
                  </blockquote>
                  {!session && (
                    <Button
                      variant="ghost"
                      disabled={locked}
                      onClick={() => setField({ excerpt: text.text })}
                    >
                      <ControlIcon icon={Check} />
                      使用这一段
                    </Button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            !session &&
            sourceMissingConfirmed && (
              <div className="understanding-empty-next" role="status">
                <h4>暂无课件原文</h4>
                <p>暂无课件原文。请先完成出题准备，即可选择对应段落提问。</p>
                {onPrepareQuestions ? (
                  <Button onClick={onPrepareQuestions}>
                    <ControlIcon icon={Sparkles} />
                    去补识别或生成练习题
                  </Button>
                ) : (
                  <p>当前没有补识别入口，请打开回忆练习或课程资料后再试。</p>
                )}
              </div>
            )
          )}
          {!session && showQuestionControls && (
            <>
              {draft.excerpt && (
                <div className="understanding-excerpt">
                  <p>已选择：{draft.excerpt}</p>
                  <Button
                    variant="ghost"
                    disabled={locked}
                    title={locked ? lockReason || "当前不能改选择" : undefined}
                    onClick={() => setField({ excerpt: "" })}
                  >
                    <ControlIcon icon={X} />
                    清除选择
                  </Button>
                </div>
              )}
              <label>
                你想理解什么？
                <textarea
                  ref={questionInput}
                  aria-label="针对当前资料的问题"
                  value={draft.question}
                  maxLength={2000}
                  disabled={locked}
                  placeholder="对选中的课件内容有疑问？在这里输入，AI 将为你解答……"
                  onChange={(event) =>
                    setField({ question: event.target.value })
                  }
                  onKeyDown={(event) => {
                    if (!isModEnter(event)) return;
                    event.preventDefault();
                    if (generateBlockedReason) return;
                    void generate();
                  }}
                />
                <NearLimitHint value={draft.question} max={2000} />
              </label>
            </>
          )}
          {session && (
            <div className="understanding-question">
              <p>
                {followupContext ? "你的追问：" : "你的问题："}
                {followupContext?.question ?? rawQuestion}
              </p>
              {followupContext && (
                <details open>
                  <DisclosureSummary>上次问答摘要</DisclosureSummary>
                  <p>上次问题摘要：{followupContext.previousQuestion}</p>
                  <p>上次讲解摘要：{followupContext.previousExplanation}</p>
                </details>
              )}
            </div>
          )}
          {!explanation && showQuestionControls && (
            <>
              <Button
                disabled={Boolean(generateBlockedReason)}
                title={generateBlockedReason || undefined}
                onClick={() => void generate()}
                {...actionPendingProps(busy && !explanation)}
              >
                <ControlIcon
                  icon={session?.job?.state === "failed" ? RefreshCw : Sparkles}
                />
                <ActionPendingLabel
                  pending={busy && !explanation}
                  pendingLabel="正在生成讲解…"
                >
                  {mode === "synthetic"
                    ? "生成合成讲解"
                    : session?.job?.state === "failed"
                      ? "重试"
                      : session
                        ? "继续生成讲解"
                        : "解释这段资料"}
                </ActionPendingLabel>
              </Button>
              {generateBlockedReason &&
                generateBlockedReason !== lockReason && (
                  <p className="understanding-disabled-reason">
                    {generateBlockedReason}
                  </p>
                )}
            </>
          )}
          {explanation && (
            <>
              <div className="understanding-result" aria-label="AI解释">
                <h4>AI 解释</h4>
                <StudyText>{explanation.explanation}</StudyText>
              </div>
              {explanation.example && (
                <div className="understanding-example" aria-label="补充例子">
                  <h4>补充例子 · AI 假设情境，非资料原文</h4>
                  <details open>
                    <DisclosureSummary>查看例子</DisclosureSummary>
                    <StudyText>{explanation.example}</StudyText>
                  </details>
                </div>
              )}
              <p className="understanding-limitation">
                资料可确认范围：
                <StudyText>{explanation.limitation}</StudyText>{" "}
                请对照下方实际来源核对。
              </p>
              <div
                className="understanding-actions"
                aria-label="讲解后的下一步"
              >
                <p>可以直接追问，或按提示做一次理解检查。</p>
              </div>
              <label>
                继续追问
                <textarea
                  aria-label="继续追问"
                  maxLength={1000}
                  disabled={locked}
                  value={followup}
                  placeholder="对选中的课件内容有疑问？在这里输入，AI 将为你解答……"
                  onChange={(event) =>
                    checkDrafts.set(followupKey, event.target.value, "")
                  }
                  onKeyDown={(event) => {
                    if (!isModEnter(event)) return;
                    event.preventDefault();
                    if (
                      locked ||
                      mode === "disabled" ||
                      !followup.trim() ||
                      scope.queue.hasPending
                    )
                      return;
                    void submitFollowup();
                  }}
                />
                <small className="char-limit-hint">
                  {followup.length} / 1000
                </small>
              </label>
              <Button
                disabled={
                  locked ||
                  mode === "disabled" ||
                  !followup.trim() ||
                  !!scope.queue.hasPending
                }
                title={
                  locked
                    ? lockReason || "当前不能追问"
                    : mode === "disabled"
                      ? "当前模型未启用，输入仍保留。"
                      : !followup.trim()
                        ? "请先写下要追问的内容。"
                        : scope.queue.hasPending
                          ? "还有未完成的操作，请先核对或重试。"
                          : undefined
                }
                onClick={() => void submitFollowup()}
              >
                <ControlIcon icon={Sparkles} />
                生成追问讲解
              </Button>
              <p className="understanding-muted">
                将结合当前上下文继续深入解答（消耗 1 次额度）。
              </p>
              {mode === "disabled" && (
                <p className="understanding-disabled-reason">
                  当前模型未启用，输入仍保留。
                </p>
              )}
              <label>
                <strong>理解检查 · 有讲解辅助</strong>
                <StudyText>
                  {session?.understanding?.checkPrompt ?? ""}
                </StudyText>
                <textarea
                  aria-label="理解检查答案"
                  value={answer}
                  maxLength={8000}
                  disabled={locked}
                  onChange={(event) =>
                    checkDrafts.set(
                      checkKey,
                      event.target.value,
                      latest?.text ?? "",
                    )
                  }
                  onKeyDown={(event) => {
                    if (!isModEnter(event)) return;
                    event.preventDefault();
                    if (
                      locked ||
                      mode === "disabled" ||
                      !answer.trim() ||
                      scope.queue.hasPending
                    )
                      return;
                    void submitCheck();
                  }}
                />
                <NearLimitHint value={answer} max={8000} />
              </label>
              <Button
                variant="outline"
                disabled={
                  locked ||
                  mode === "disabled" ||
                  !answer.trim() ||
                  !!scope.queue.hasPending
                }
                title={
                  locked
                    ? lockReason || "当前不能提交检查"
                    : mode === "disabled"
                      ? "当前模型未启用，输入仍保留。"
                      : !answer.trim()
                        ? "请先写下你的理解。"
                        : scope.queue.hasPending
                          ? "还有未完成的操作，请先核对或重试。"
                          : undefined
                }
                onClick={() => void submitCheck()}
              >
                <ControlIcon icon={Save} />
                保存并检查我的理解
              </Button>
              {checkAnswers.length > 0 && (
                <div aria-label="辅助检查记录">
                  <h4>辅助检查记录</h4>
                  {checkAnswers.map((checkAnswer, index) => (
                    <div key={checkAnswer.answerId}>
                      <strong>第 {index + 1} 次回答</strong>
                      <StudyText>{checkAnswer.text}</StudyText>
                      {checkAnswer.grade && (
                        <>
                          <p>
                            {checkAnswer.grade.verdict === "correct"
                              ? "本次辅助检查通过；这不代表无提示独立检测通过。"
                              : "还可以再想一想，补答会另外保留。"}
                          </p>
                          <StudyText>{checkAnswer.grade.feedback}</StudyText>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          {pendingJob && !uncertain ? (
            <div
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className="understanding-progress"
              aria-label={explanation ? "理解检查处理状态" : "讲解处理状态"}
              data-understanding-phase={
                pollState === "active" ? session?.job?.state : pollState
              }
            >
              <strong>
                {pollState === "paused"
                  ? "自动核对已暂停"
                  : pollState === "retrying"
                    ? explanation
                      ? "正在重新核对检查状态"
                      : "正在重新核对讲解状态"
                    : session?.job?.state === "queued"
                      ? explanation
                        ? "等待检查理解"
                        : "等待生成讲解"
                      : session?.job?.state === "validated"
                        ? explanation
                          ? "正在保存检查结果"
                          : "正在保存讲解"
                        : explanation
                          ? "正在检查理解"
                          : "正在生成讲解"}
              </strong>
              <p>
                {pollState === "paused"
                  ? "暂时无法读取结果。请重新读取当前状态，不会重新生成讲解。"
                  : pollState === "retrying"
                    ? "状态读取中断，正在重试读取；不会重复调用模型。"
                    : "本次请求已保存，正在自动核对结果。可从理解记录回到这次任务。"}
              </p>
            </div>
          ) : scope.working && !readBlocked ? (
            <p role="status" className="understanding-progress">
              {explanation
                ? "正在核对并保存本次操作，请保留本页；确认前不要重复提交。"
                : "正在生成讲解"}
            </p>
          ) : null}
          {uncertain && (
            <p role="status">
              模型投递或结果仍待确认，已保留原任务与输入，不会自动重发。
            </p>
          )}
          {session?.job?.state === "failed" &&
            session.job.delivery === "not_sent" && (
              <p role="status">
                {session.job.failureCode === "USAGE_LIMIT"
                  ? "额度不足，本次未发送。输入已保留；额度恢复后可继续原问题。"
                  : session.job.failureCode === "DAY_CHANGED"
                    ? "日期已变化，本次未发送。输入已保留；请重新核对额度后继续原问题。"
                    : "本次未发送，输入已保留；请核对状态后继续原问题。"}
              </p>
            )}
          {session?.job?.state === "failed" &&
            session.job.delivery === "returned" && (
              <p role="status">
                本次结果不可用，输入已保留。不会自动重新生成；请核对当前状态后决定是否重试。
              </p>
            )}
          {error && !readBlocked && (
            <p className="understanding-alert" role="alert">
              {error}
            </p>
          )}
          {session && (
            <details className="understanding-used-source" open>
              <DisclosureSummary>本次使用的资料原文</DisclosureSummary>
              <p>
                {materialName ?? "当前课程资料"} ·
                以下是随请求提供的资料片段，不代表整份资料。
              </p>
              {excerpt && (
                <>
                  <p>你选中的文字：</p>
                  <blockquote>{excerpt}</blockquote>
                </>
              )}
              {actualSources.length > 0 ? (
                actualSources.map((source, index) => (
                  <div key={index}>
                    <strong>
                      {source.unit === "slide"
                        ? `第 ${source.page} 张幻灯片`
                        : source.unit === "document"
                          ? `文档单位 ${source.page}（非页码）`
                          : source.unit === "image"
                            ? `第 ${source.page} 张图片`
                            : `第 ${source.page} 页`}
                    </strong>
                    <blockquote>{source.text}</blockquote>
                  </div>
                ))
              ) : (
                <p>来源文字暂不可用，请回到原资料核对。</p>
              )}
            </details>
          )}
          {session && (
            <a
              href={
                "/history?hmode=understanding&hsid=" +
                encodeURIComponent(session.sessionId)
              }
              onClick={(event) => {
                if (
                  onViewRecord &&
                  event.button === 0 &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey
                ) {
                  event.preventDefault();
                  onViewRecord(session.sessionId);
                }
              }}
            >
              查看这次理解记录
            </a>
          )}
          {!readBlocked && (
            <div className="understanding-actions">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void refresh()}
              >
                <ControlIcon icon={RefreshCw} />
                {scope.queue.hasPending
                  ? "核对／重试同一操作"
                  : "重新读取当前状态"}
              </Button>
              {session &&
                !scope.queue.hasPending &&
                (session.state === "archived" || !locked) && (
                  <>
                    <Button
                      variant="ghost"
                      onClick={() => void startNewQuestion(false)}
                    >
                      <ControlIcon icon={Plus} />
                      新建空白问题
                    </Button>
                    {session.state !== "archived" && (
                      <Button
                        variant="ghost"
                        onClick={() => void startNewQuestion(true)}
                      >
                        <ControlIcon icon={CircleHelp} />
                        基于当前资料片段提问
                      </Button>
                    )}
                  </>
                )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
