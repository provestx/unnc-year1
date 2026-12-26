"use client";
import { QuestionSheet, RuledTextarea } from "@/components/ui/studio";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { useFirstPracticeEvidence } from "../account/first-practice-state";
import { StudyText } from "../../components/StudyText";
import { StudyMarkdown } from "../../components/StudyMarkdown";
import { QuestionSourceViewer } from "./QuestionSourceViewer";
import { useRetainedState } from "../../hooks/use-retained-state";
import { useForegroundPause } from "../../hooks/use-foreground-resume";
import {
  memo,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ActionPendingLabel } from "../../components/action-control";
import { ControlIcon } from "../../components/control-icon";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Circle,
  CircleHelp,
  ClipboardCheck,
  FileText,
  Flag,
  LayoutGrid,
  List,
  Pencil,
  Save,
  ScanSearch,
  Sparkles,
  SquareStop,
  X,
} from "lucide-react";
import { actionPendingProps } from "../../lib/action-feedback";
import {
  sameAnswersAsUncertainJob,
  type LearningSession,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import { gradableAnswers, latestAnswers } from "../../lib/learning/completion";
import {
  answerEditorText as editorText,
  nextAnswerSave,
  shouldRestoreRecallDraft,
  type RecallDraftSnapshot,
} from "../../lib/learning/autosave";
import { nextSavedQuestion } from "../../lib/learning/continuation";
import {
  formatQuestionSourceList,
  uniqueSourcePages,
} from "../../lib/learning/question-sources";
import { LearningProgressStatus } from "./LearningProgressStatus";
import { PracticeSaveFeedback } from "./PracticeSaveFeedback";

import {
  resolvePracticeTheme,
  type PracticeThemeInfo,
} from "../../lib/learning/practice-theme";
import "./recall-answer-page.css";

const AnswerPreview = memo(function AnswerPreview({ text }: { text: string }) {
  const deferredText = useDeferredValue(text);
  return (
    <div className="recall-answer-preview">
      <div className="markdown-reader">
        <StudyMarkdown
          components={{ img: ({ alt }) => <span>{alt || "图片"}</span> }}
        >
          {deferredText || "输入内容后可在这里预览文字和公式。"}
        </StudyMarkdown>
      </div>
    </div>
  );
});

type Props = {
  session: LearningSession;
  locked: boolean;
  pending: boolean;
  conflict: boolean;
  gradeable: boolean;
  grading: boolean;
  gradeRequestPending?: boolean;
  gradeOperationId?: string | null;
  aiEnabled: boolean;
  withdrawn?: boolean;
  initialShowFeedback?: boolean;
  allowInitialFocus?: () => boolean;
  onViewReport?: () => void;
  messages: ReactNode;
  operationStatus?: string;
  operationAttention?: boolean;
  onSave: (
    questionId: string,
    text: string,
    answerKind?: "text" | "dont_know",
    condition?: "unknown" | "independent" | "hinted",
  ) => Promise<LearningSession | undefined>;
  onGrade: () => void;
  onRefresh: () => void;
  onEndUncertainGrade?: () => void;
  onBack: () => void;
  onEndChange?: (ended: boolean) => void;
  onDraftChange: (content: string) => void;
  onFollowup?: (basis: FollowupBasis) => void;
  theme?: PracticeThemeInfo;
};

export function RecallAnswerPage(props: Props) {
  const { session, locked, grading, onDraftChange, theme } = props;
  const currentTheme = theme || resolvePracticeTheme({ session });
  const [ended, setEnded] = useRetainedState(
    `ui:recall-ended:${session.sessionId}`,
    false,
  );
  const [focusMode, setFocusMode] = useState(false);
  const [focusedQuestion, setFocusedQuestion] = useState(
    session.source.questions[Math.max(0, nextSavedQuestion(session))]
      ?.questionId ?? "",
  );
  const floatingActions = useRef<HTMLElement>(null);
  useEffect(() => {
    const bar = floatingActions.current;
    if (!bar) return;
    const observer = new ResizeObserver(() =>
      bar
        .closest<HTMLElement>(".recall-answer-page")
        ?.style.setProperty(
          "--recall-action-height",
          `${bar.getBoundingClientRect().height}px`,
        ),
    );
    observer.observe(bar);
    return () => observer.disconnect();
  }, [ended]);
  const overviewHeading = useRef<HTMLHeadingElement>(null);
  const previouslyEnded = useRef(ended);
  const saved = latestAnswers(session);
  const [retainedDraft, retainDraft] =
    useRetainedState<RecallDraftSnapshot | null>(
      `recall-draft:${session.sessionId}`,
      null,
    );
  const restored = retainedDraft;
  const restoreQuestion = (questionId: string) =>
    shouldRestoreRecallDraft(restored, questionId, session.revision, saved);
  const restoredIds = session.source.questions
    .map(({ questionId }) => questionId)
    .filter(restoreQuestion);
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      session.source.questions.map(({ questionId }) => [
        questionId,
        restoreQuestion(questionId)
          ? restored!.drafts[questionId]
          : editorText(saved.get(questionId)?.text),
      ]),
    ),
  );
  const [kinds, setKinds] = useState<Record<string, "text" | "dont_know">>(() =>
    Object.fromEntries(
      session.source.questions.map(({ questionId }) => [
        questionId,
        restoreQuestion(questionId)
          ? restored!.kinds[questionId]
          : saved.get(questionId)?.kind === "dont_know"
            ? "dont_know"
            : "text",
      ]),
    ),
  );
  const [conditions, setConditions] = useState<
    Record<string, "unknown" | "independent" | "hinted">
  >(() =>
    Object.fromEntries(
      session.source.questions.map(({ questionId }) => [
        questionId,
        restoreQuestion(questionId)
          ? restored!.conditions[questionId]
          : (saved.get(questionId)?.condition ?? "unknown"),
      ]),
    ),
  );
  const editedQuestions = useRef(new Set(restoredIds));
  const editedAt = useRef(new Map<string, number>());
  useEffect(() => {
    const confirmedAnswers = latestAnswers(session);
    setDrafts((current) => {
      const next = { ...current };
      let changed = false;
      for (const { questionId } of session.source.questions) {
        const confirmed = editorText(confirmedAnswers.get(questionId)?.text);
        // A user may clear/revert an answer while its earlier save is in
        // flight. Text equality with the previous snapshot is not proof that
        // this question was untouched. Release the edit marker only once a
        // new confirmed snapshot matches the current input (also on retry).
        const confirmedKind =
          confirmedAnswers.get(questionId)?.kind === "dont_know"
            ? "dont_know"
            : "text";
        if (
          kinds[questionId] === confirmedKind &&
          (conditions[questionId] ?? "unknown") ===
            (confirmedAnswers.get(questionId)?.condition ?? "unknown") &&
          (confirmedKind === "dont_know" ||
            editorText(current[questionId]) === confirmed)
        ) {
          editedQuestions.current.delete(questionId);
        } else if (
          !editedQuestions.current.has(questionId) &&
          confirmedKind === "text"
        ) {
          next[questionId] = confirmed;
          changed = true;
        }
      }
      return changed ? next : current;
    });
    setKinds((current) => {
      const next = { ...current };
      let changed = false;
      for (const { questionId } of session.source.questions) {
        if (editedQuestions.current.has(questionId)) continue;
        const confirmed =
          confirmedAnswers.get(questionId)?.kind === "dont_know"
            ? "dont_know"
            : "text";
        if (current[questionId] !== confirmed) {
          next[questionId] = confirmed;
          changed = true;
        }
      }
      return changed ? next : current;
    });
    setConditions((current) => {
      const next = { ...current };
      let changed = false;
      for (const { questionId } of session.source.questions) {
        if (editedQuestions.current.has(questionId)) continue;
        const confirmed =
          confirmedAnswers.get(questionId)?.condition ?? "unknown";
        if (current[questionId] !== confirmed) {
          next[questionId] = confirmed;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [session, kinds, conditions]);
  const [saveFailed, setSaveFailed] = useState(
    Boolean(
      restoredIds.length &&
      restored?.revision !== session.revision &&
      restoredIds.some(
        (questionId) =>
          editorText(restored!.drafts[questionId]) !==
            editorText(saved.get(questionId)?.text) ||
          restored!.kinds[questionId] !==
            (saved.get(questionId)?.kind === "dont_know"
              ? "dont_know"
              : "text") ||
          restored!.conditions[questionId] !==
            (saved.get(questionId)?.condition ?? "unknown"),
      ),
    ),
  );
  const [savingQuestion, setSavingQuestion] = useState("");
  const [sourceRequest, setSourceRequest] = useState<{
    questionId: string;
    page: number;
  } | null>(null);
  const [sourceViewer, setSourceViewer] = useState<{
    questionId: string;
    page: number;
  } | null>(null);
  const [lastSaveQuestion, setLastSaveQuestion] = useState("");
  const saving = Boolean(savingQuestion);
  const [retry, setRetry] = useState(0);
  const sending = useRef(false);
  const composingAnswer = useRef<string | null>(null);
  const propsRef = useRef(props);
  useEffect(() => {
    propsRef.current = props;
  });
  const matchesSaved = (questionId: string) =>
    (conditions[questionId] ?? "unknown") ===
      (saved.get(questionId)?.condition ?? "unknown") &&
    (kinds[questionId] ?? "text") ===
      (saved.get(questionId)?.kind === "dont_know" ? "dont_know" : "text") &&
    (kinds[questionId] === "dont_know" ||
      editorText(drafts[questionId]) ===
        editorText(saved.get(questionId)?.text));
  const dirty = session.source.questions.filter(
    (question) => !matchesSaved(question.questionId),
  );
  const persistDraft = () =>
    retainDraft(
      dirty.length
        ? {
            revision: session.revision,
            drafts,
            kinds,
            conditions,
            ids: dirty.map((q) => q.questionId),
          }
        : null,
    );
  useForegroundPause(persistDraft);
  useEffect(() => {
    if (!dirty.length) retainDraft(null);
  }, [dirty.length, retainDraft]);
  useEffect(() => {
    const hide = () => persistDraft();
    window.addEventListener("pagehide", hide);
    return () => window.removeEventListener("pagehide", hide);
  });
  const sourceConfirmed = Boolean(
    sourceRequest &&
    !saving &&
    !props.pending &&
    !props.conflict &&
    !locked &&
    saved.get(sourceRequest.questionId)?.condition === "hinted" &&
    matchesSaved(sourceRequest.questionId),
  );
  useEffect(() => {
    if (!sourceRequest || !sourceConfirmed) return;
    // Opening follows the asynchronous server confirmation, never the click.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSourceViewer(sourceRequest);
    setSourceRequest(null);
  }, [sourceRequest, sourceConfirmed]);
  useEffect(() => {
    propsRef.current.onEndChange?.(ended);
    if (
      ended &&
      (!previouslyEnded.current ||
        propsRef.current.allowInitialFocus?.() !== false)
    ) {
      overviewHeading.current?.focus({ preventScroll: true });
      overviewHeading.current?.scrollIntoView({ block: "start" });
    } else if (!ended && previouslyEnded.current) {
      const next = nextSavedQuestion(session);
      const questionId =
        dirty[0]?.questionId ??
        session.source.questions[Math.max(0, next)]?.questionId;
      requestAnimationFrame(() => {
        const heading = document.getElementById(
          `recall-question-${session.sessionId}-${questionId}`,
        );
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView({ block: "start" });
      });
    }
    previouslyEnded.current = ended;
    // Only an explicit end/resume changes presentation or moves focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended]);
  const draftContent = dirty.length
    ? JSON.stringify({ drafts, kinds, conditions })
    : "";
  useEffect(() => {
    onDraftChange(draftContent);
    return () => onDraftChange("");
  }, [draftContent, onDraftChange]);
  useEffect(() => {
    if (propsRef.current.allowInitialFocus?.() === false) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active.matches('input, textarea, select, [contenteditable="true"]')
    )
      return;
    const next = nextSavedQuestion(session);
    const target =
      next >= 0
        ? document.getElementById(
            `recall-question-${session.sessionId}-${session.source.questions[next].questionId}`,
          )
        : document.getElementById(`recall-next-${session.sessionId}`);
    if (!target) return;
    target.focus({ preventScroll: true });
    // Route restoration schedules its own scroll to zero. Position the first
    // unanswered question after that frame unless the learner has moved on.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (
          document.activeElement !== target ||
          propsRef.current.allowInitialFocus?.() === false ||
          window.history.state?.workbenchScrollY > 0
        )
          return;
        target.scrollIntoView({ block: "start", behavior: "instant" });
      });
    });
    return () => cancelAnimationFrame(frame);
    // Mount is keyed by session ID. Saving must not move focus while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Save one changed answer at a time, always using the latest server revision.
  // Unknown delivery and conflicts stay in the existing idempotent queue.
  useEffect(() => {
    if (
      locked ||
      grading ||
      session.readOnly ||
      props.withdrawn ||
      session.state !== "active" ||
      session.job?.state === "unknown" ||
      session.job?.delivery === "possibly_sent"
    )
      return;
    const question = nextAnswerSave(
      session,
      drafts,
      editedAt.current,
      performance.now(),
      kinds,
      conditions,
    );
    if (!question || sending.current || saveFailed) return;
    const timer = window.setTimeout(async () => {
      // A paused IME candidate is not a submitted answer. Composition end
      // or blur schedules the final text through this same revision queue.
      if (composingAnswer.current === question.questionId) return;
      sending.current = true;
      setSavingQuestion(question.questionId);
      setLastSaveQuestion(question.questionId);
      try {
        const result = await propsRef.current.onSave(
          question.questionId,
          kinds[question.questionId] === "dont_know"
            ? ""
            : drafts[question.questionId] || " ",
          kinds[question.questionId] ?? "text",
          conditions[question.questionId] ?? "unknown",
        );
        if (!result) setSaveFailed(true);
        else setRetry((value) => value + 1);
      } catch {
        setSaveFailed(true);
      } finally {
        sending.current = false;
        setSavingQuestion("");
      }
    }, question.delay);
    return () => window.clearTimeout(timer);
  }, [
    drafts,
    kinds,
    conditions,
    session,
    locked,
    grading,
    saveFailed,
    retry,
    props.withdrawn,
  ]);
  const firstIncomplete = session.source.questions.find(
    (question) =>
      kinds[question.questionId] !== "dont_know" &&
      !drafts[question.questionId]?.trim(),
  );
  const questionHeadingId = (questionId: string) =>
    `recall-question-${session.sessionId}-${questionId}`;
  const jumpToQuestion = (questionId: string) => {
    setFocusedQuestion(questionId);
    const focusQuestion = () => {
      const heading = document.getElementById(questionHeadingId(questionId));
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "start" });
    };
    if (focusMode && focusedQuestion !== questionId)
      requestAnimationFrame(focusQuestion);
    else focusQuestion();
  };
  const completed = session.source.questions.filter(
    (question) =>
      kinds[question.questionId] !== "dont_know" &&
      drafts[question.questionId]?.trim(),
  ).length;
  const dontKnow = session.source.questions.filter(
    (question) => kinds[question.questionId] === "dont_know",
  ).length;
  const savedResponses = session.source.questions.filter((question) => {
    const answer = saved.get(question.questionId);
    return answer?.kind === "dont_know" || answer?.text.trim();
  }).length;
  const blocked =
    locked ||
    grading ||
    session.readOnly ||
    props.withdrawn ||
    session.state !== "active" ||
    session.job?.state === "unknown" ||
    session.job?.delivery === "possibly_sent";
  const hasGrades = session.answers.some((answer) => answer.grade);
  const allGraded = session.source.questions.every(
    (question) => saved.get(question.questionId)?.grade,
  );
  const seenGrades = useRef(hasGrades);
  useEffect(() => {
    if (hasGrades && !seenGrades.current) {
      document
        .getElementById(`recall-next-${session.sessionId}`)
        ?.scrollIntoView({ block: "nearest" });
    }
    seenGrades.current = hasGrades;
  }, [hasGrades, session.sessionId]);
  useFirstPracticeEvidence(session.ownerId, "answer", {
    sessionId: session.sessionId,
    ended,
    revision: session.revision,
    latestGraded: allGraded,
    materialId: session.source.selection.materialVersionId,
    total: session.source.questions.length,
    saved: savedResponses,
    written: session.source.questions.filter((q) => {
      const answer = saved.get(q.questionId);
      return answer?.kind !== "dont_know" && answer?.text.trim();
    }).length,
    dontKnow: session.source.questions.filter(
      (q) => saved.get(q.questionId)?.kind === "dont_know",
    ).length,
    resultsAvailable: !dirty.length && !saving && !props.pending,
    next: Math.max(0, nextSavedQuestion(session)),
    dirty: Boolean(dirty.length),
    saving,
    failed: saveFailed || props.conflict,
    blocked: Boolean(blocked),
    pending: Boolean(props.pending),
    gradeRequestPending: Boolean(props.gradeRequestPending),
    job: session.job?.state ?? null,
    gradeable:
      !ended &&
      props.gradeable &&
      !dirty.length &&
      !saving &&
      !blocked &&
      props.aiEnabled,
  });
  const retryAutoSave = () => {
    setSaveFailed(false);
    setRetry((value) => value + 1);
  };
  const saveStatus =
    props.conflict && dirty.length
      ? "保存失败，练习状态已变化，当前输入仍保留"
      : props.pending && dirty.length
        ? "保存结果待确认，请确认上次保存结果"
        : saving
          ? "正在保存并确认作答…"
          : saveFailed && dirty.length
            ? "保存失败，当前输入仍保留"
            : dirty.length
              ? "有作答待保存"
              : saved.size === 0
                ? "尚未作答"
                : "作答已自动保存并确认";
  const backToPractice = () => {
    persistDraft();
    props.onBack();
  };
  const endPractice = () => {
    // End only the visible answering period. Keep this component and its exact
    // revision-bound save queue alive, including an already dispatched write.
    for (const question of dirty)
      editedAt.current.set(question.questionId, -Infinity);
    props.onEndChange?.(true);
    setEnded(true);
    setRetry((value) => value + 1);
  };
  const reviewConsequence = session.reviewBasis && (
    <p role="status" className="recall-answer-status">
      {session.job
        ? "本轮已提交。可在批改报告核对待办状态，下一轮由你安排。"
        : session.answers.some((answer) => answer.kind === "dont_know")
          ? "已记录“不会”。查看本轮结果可核对待办和下一次建议。"
          : "保存文字只留草稿。成功提交批改或保存“不会”会完成关联待办，批改失败也不会重开。下一轮由你安排。"}
    </p>
  );
  if (ended)
    return (
      <section
        className="recall-answer-page recall-ended-overview"
        aria-label="本轮练习概览"
      >
        <h2 ref={overviewHeading} tabIndex={-1}>
          本次作答已结束
        </h2>
        <p>练习记录保留，之后仍可继续作答。</p>
        <p className="recall-answer-status" role="status">
          已确认保存 {savedResponses} / {session.source.questions.length} 题选择
        </p>
        <p role="status">{saveStatus}</p>
        {reviewConsequence}
        {dirty.length > 0 && (
          <p>待保存输入仍保留在本页；关闭或刷新前请确认保存。</p>
        )}
        {props.messages}
        {saveFailed && dirty.length > 0 && !locked && !props.pending && (
          <button type="button" onClick={retryAutoSave}>
            <ControlIcon icon={Save} />
            重试保存待存作答
          </button>
        )}
        <LearningProgressStatus
          session={session}
          requestPending={props.gradeRequestPending}
          operationId={props.gradeOperationId}
          unconfirmedInput={Boolean(
            dirty.length ||
            saving ||
            (props.pending && !props.gradeOperationId),
          )}
        />
        <details
          className="recall-ended-answers"
          open={session.source.questions.length <= 3}
        >
          <DisclosureSummary>查看本轮题目与作答</DisclosureSummary>
          {session.source.questions.map((question, index) => (
            <section key={question.questionId}>
              <h3>第 {index + 1} 题</h3>
              <p>
                <StudyText>{question.prompt}</StudyText>
              </p>
              <p>
                <strong>我的回答：</strong>{" "}
                <StudyText>
                  {kinds[question.questionId] === "dont_know"
                    ? "不会"
                    : drafts[question.questionId]?.trim() || "未作答"}
                </StudyText>
              </p>
            </section>
          ))}
        </details>
        <div className="recall-overview-actions">
          <button
            type="button"
            data-first-practice="resume-practice"
            onClick={() => {
              const next = nextSavedQuestion(session);
              const questionId =
                dirty[0]?.questionId ??
                session.source.questions[Math.max(0, next)]?.questionId;
              if (questionId) setFocusedQuestion(questionId);
              props.onEndChange?.(false);
              setEnded(false);
            }}
          >
            <ControlIcon icon={Pencil} />
            继续本轮作答
          </button>
          {props.onViewReport && !dirty.length && !saving && (
            <button
              type="button"
              data-first-practice="ended-report"
              onClick={props.onViewReport}
            >
              <ControlIcon icon={ClipboardCheck} />
              {hasGrades || session.job ? "查看本轮批改状态" : "查看本轮结果"}
            </button>
          )}
          {!dirty.length && !locked && (
            <button type="button" onClick={props.onBack}>
              <ControlIcon icon={ArrowLeft} />
              {currentTheme.backButton}
            </button>
          )}
        </div>
      </section>
    );
  return (
    <section
      className="recall-answer-page"
      aria-label={`${currentTheme.title}作答页`}
      data-read-only={session.readOnly || undefined}
      data-unconfirmed={
        props.pending ||
        session.job?.state === "unknown" ||
        session.job?.delivery === "possibly_sent" ||
        undefined
      }
    >
      <header className="recall-answer-header">
        <div className="recall-session-actions">
          <button
            type="button"
            className="recall-back-button"
            onClick={backToPractice}
          >
            <ControlIcon icon={ArrowLeft} />
            {currentTheme.backButton}
          </button>
          <button
            type="button"
            className="recall-end-button"
            onClick={endPractice}
          >
            <ControlIcon icon={SquareStop} />
            结束本次练习
          </button>
        </div>
        <PracticeSaveFeedback
          progress={
            <>
              已写 {completed} 题 · 不会 {dontKnow} 题 · 共{" "}
              {session.source.questions.length} 题
            </>
          }
          status={props.operationStatus ?? saveStatus}
          recovery={
            (saveFailed && dirty.length > 0) ||
            props.pending ||
            props.conflict ||
            props.operationAttention
          }
        >
          {props.messages}
          {saveFailed && dirty.length > 0 && !locked && !props.pending && (
            <button
              data-first-practice="save-recovery"
              type="button"
              onClick={retryAutoSave}
            >
              <ControlIcon icon={Save} />
              重试自动保存
            </button>
          )}
        </PracticeSaveFeedback>
        {restored?.ids.length &&
        restored.revision !== session.revision &&
        saveFailed ? (
          <p role="status">
            练习记录已更新。保留的草稿尚未重新保存，请核对后再选择重试保存。
          </p>
        ) : null}
        <p className="recall-theme-subtitle">{currentTheme.subtitle}</p>
      </header>
      <div
        className="recall-view-switch"
        aria-label="作答视图"
        data-focus-mode={focusMode || undefined}
      >
        <button
          type="button"
          aria-pressed={!focusMode}
          onClick={() => {
            setFocusMode(false);
            jumpToQuestion(focusedQuestion);
          }}
        >
          <ControlIcon icon={List} />
          全景滚动
        </button>
        <button
          type="button"
          aria-pressed={focusMode}
          onClick={() => {
            setFocusMode(true);
            requestAnimationFrame(() => jumpToQuestion(focusedQuestion));
          }}
        >
          <ControlIcon icon={LayoutGrid} />
          单题聚焦
        </button>
        {focusMode && (
          <div className="recall-focus-controls">
            <button
              type="button"
              disabled={
                session.source.questions[0]?.questionId === focusedQuestion
              }
              onClick={() => {
                const index = session.source.questions.findIndex(
                  (q) => q.questionId === focusedQuestion,
                );
                if (index > 0)
                  jumpToQuestion(
                    session.source.questions[index - 1].questionId,
                  );
              }}
            >
              <ControlIcon icon={ArrowLeft} />
              上一题
            </button>
            <span
              className="recall-focus-index"
              aria-live="polite"
              aria-atomic="true"
            >
              {session.source.questions.findIndex(
                (q) => q.questionId === focusedQuestion,
              ) + 1}{" "}
              / {session.source.questions.length}
            </span>
            <button
              type="button"
              disabled={
                session.source.questions.at(-1)?.questionId === focusedQuestion
              }
              onClick={() => {
                const index = session.source.questions.findIndex(
                  (q) => q.questionId === focusedQuestion,
                );
                if (index < session.source.questions.length - 1)
                  jumpToQuestion(
                    session.source.questions[index + 1].questionId,
                  );
              }}
            >
              <ControlIcon icon={ArrowRight} />
              下一题
            </button>
            <span
              className="recall-focus-save"
              data-error={
                saveFailed || props.conflict || props.pending || undefined
              }
            >
              {props.operationStatus ?? saveStatus}
            </span>
          </div>
        )}
      </div>
      {!props.withdrawn && (
        <nav className="recall-question-nav" aria-label="本轮题号导航">
          <details open={!focusMode}>
            <DisclosureSummary>题号导航</DisclosureSummary>
            <p>✓ 已写答案 · ? 不会 · ○ 未作答；选择后仍需保存确认。</p>
            <div className="recall-question-links">
              {session.source.questions.map((question, index) => {
                const unknown = kinds[question.questionId] === "dont_know";
                const filled =
                  !unknown && Boolean(drafts[question.questionId]?.trim());
                return (
                  <button
                    type="button"
                    key={question.questionId}
                    aria-current={
                      focusedQuestion === question.questionId
                        ? "step"
                        : undefined
                    }
                    data-filled={filled || undefined}
                    aria-label={`第 ${index + 1} 题，${unknown ? "不会" : filled ? "已填写" : "未填写"}`}
                    onClick={() => jumpToQuestion(question.questionId)}
                  >
                    <ControlIcon
                      icon={unknown ? CircleHelp : filled ? Check : Circle}
                    />
                    <span>{index + 1}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              disabled={!firstIncomplete}
              onClick={() =>
                firstIncomplete && jumpToQuestion(firstIncomplete.questionId)
              }
            >
              <ControlIcon icon={Flag} />
              跳到首道未完成题
            </button>
          </details>
        </nav>
      )}
      {props.withdrawn && (
        <p role="status">
          资料当前不可用。作答草稿仍保留，请核对资料状态，恢复可用后可继续。
        </p>
      )}
      {session.source.questions.map((question, index) => (
        <QuestionSheet
          indexLabel={
            <h3
              className="recall-question-number"
              id={questionHeadingId(question.questionId)}
              tabIndex={-1}
            >
              第 {index + 1} 题
            </h3>
          }
          prompt={
            <label
              className="recall-question-prompt"
              htmlFor={`recall-${question.questionId}`}
            >
              <span className="recall-question-text">
                <StudyText>{question.prompt}</StudyText>
              </span>
            </label>
          }
          sourceBadge={
            <p className="recall-question-source">
              来源：{formatQuestionSourceList(question.sources)}
            </p>
          }
          className="recall-question"
          key={question.questionId}
          hidden={
            props.withdrawn ||
            (focusMode && focusedQuestion !== question.questionId)
          }
        >
          {uniqueSourcePages(question.sources).map((page) => (
            <button
              key={page}
              id={`recall-source-${question.questionId}-${page}`}
              type="button"
              disabled={Boolean(blocked || props.pending || sourceRequest)}
              onClick={() => {
                editedQuestions.current.add(question.questionId);
                editedAt.current.set(question.questionId, -Infinity);
                setSaveFailed(false);
                setConditions((current) => ({
                  ...current,
                  [question.questionId]: "hinted",
                }));
                setSourceRequest({
                  questionId: question.questionId,
                  page,
                });
              }}
            >
              <ControlIcon icon={FileText} />
              参考原资料第 {page} 页
            </button>
          ))}
          {sourceRequest?.questionId === question.questionId && (
            <p role="status">
              {saveFailed || props.conflict || props.pending
                ? "参考状态尚未确认，请先处理保存状态。"
                : "正在保存参考状态，确认后打开原资料…"}{" "}
              <button type="button" onClick={() => setSourceRequest(null)}>
                <ControlIcon icon={X} />
                取消打开
              </button>
            </p>
          )}
          <div className="recall-answer-field-heading" aria-hidden="true">
            <span>你的回答</span>
            <small>先用自己的话回答</small>
          </div>
          <RuledTextarea
            data-guide-question={index}
            onCompositionStart={() => {
              composingAnswer.current = question.questionId;
            }}
            onCompositionEnd={() => {
              composingAnswer.current = null;
              editedAt.current.set(question.questionId, performance.now());
              setRetry((value) => value + 1);
            }}
            aria-keyshortcuts="Control+s Meta+s"
            onKeyDown={(event) => {
              if (
                !(event.ctrlKey || event.metaKey) ||
                event.altKey ||
                event.shiftKey ||
                event.key.toLowerCase() !== "s"
              )
                return;
              event.preventDefault();
              if (
                event.repeat ||
                event.nativeEvent.isComposing ||
                composingAnswer.current ||
                saveFailed ||
                props.pending ||
                props.conflict
              )
                return;
              for (const item of dirty)
                editedAt.current.set(item.questionId, -Infinity);
              setRetry((value) => value + 1);
            }}
            onFocus={() => setFocusedQuestion(question.questionId)}
            id={`recall-${question.questionId}`}
            aria-label={`第 ${index + 1} 题作答`}
            value={
              kinds[question.questionId] === "dont_know"
                ? ""
                : (drafts[question.questionId] ?? "")
            }
            maxLength={8000}
            disabled={Boolean(
              kinds[question.questionId] === "dont_know" ||
              props.pending ||
              grading ||
              session.readOnly ||
              session.state !== "active" ||
              session.job?.state === "unknown" ||
              session.job?.delivery === "possibly_sent" ||
              (locked && !saving),
            )}
            placeholder={
              kinds[question.questionId] === "dont_know"
                ? "已选择不会。改为作答可恢复本页原输入。"
                : "在这里填写你的回答"
            }
            onChange={(event) => {
              const text = event.target.value;
              editedQuestions.current.add(question.questionId);
              editedAt.current.set(question.questionId, performance.now());
              setSaveFailed(false);
              if (
                session.answers.some(
                  (a) =>
                    a.questionId === question.questionId &&
                    (a.grade || a.condition === "hinted"),
                )
              )
                setConditions((current) => ({
                  ...current,
                  [question.questionId]: "hinted",
                }));
              setDrafts((previous) => ({
                ...previous,
                [question.questionId]: text,
              }));
            }}
            onBlur={() => {
              composingAnswer.current = null;
              // Leaving a field flushes its debounce. Navigation and grading
              // remain blocked until the existing server confirmation arrives.
              editedAt.current.set(question.questionId, -Infinity);
              setRetry((value) => value + 1);
            }}
          />
          {reviewConsequence}
          {kinds[question.questionId] !== "dont_know" && (
            <details>
              <DisclosureSummary>预览文字和公式</DisclosureSummary>
              <AnswerPreview text={drafts[question.questionId] ?? ""} />
            </details>
          )}
          <div className="recall-response-choice">
            <button
              type="button"
              aria-pressed={kinds[question.questionId] === "dont_know"}
              aria-label={`第 ${index + 1} 题${kinds[question.questionId] === "dont_know" ? "改为作答" : "选择不会"}`}
              disabled={Boolean(
                props.pending ||
                grading ||
                session.readOnly ||
                session.state !== "active" ||
                session.job?.state === "unknown" ||
                session.job?.delivery === "possibly_sent" ||
                (locked && !saving),
              )}
              onClick={() => {
                editedQuestions.current.add(question.questionId);
                editedAt.current.set(question.questionId, -Infinity);
                setSaveFailed(false);
                if (
                  session.answers.some(
                    (a) =>
                      a.questionId === question.questionId &&
                      (a.grade || a.condition === "hinted"),
                  )
                )
                  setConditions((current) => ({
                    ...current,
                    [question.questionId]: "hinted",
                  }));
                setKinds((current) => ({
                  ...current,
                  [question.questionId]:
                    current[question.questionId] === "dont_know"
                      ? "text"
                      : "dont_know",
                }));
              }}
            >
              {kinds[question.questionId] === "dont_know" ? (
                <>
                  <ControlIcon icon={Pencil} />
                  改为作答
                </>
              ) : (
                <>
                  <ControlIcon icon={CircleHelp} />
                  不会
                </>
              )}
            </button>
            <span>
              {kinds[question.questionId] === "dont_know"
                ? "已选择暂时不会，可随时改为作答。"
                : "可以写答案，或明确选择不会。"}
            </span>
          </div>
          <details className="recall-condition">
            <DisclosureSummary>
              {conditions[question.questionId] === "hinted"
                ? "已标记参考提示或资料"
                : conditions[question.questionId] === "independent"
                  ? "已标记没有参考"
                  : "标记作答时是否参考资料（可选）"}
            </DisclosureSummary>
            <label>
              本次是否参考了提示或资料？
              <select
                aria-label={`第 ${index + 1} 题作答条件`}
                value={conditions[question.questionId] ?? "unknown"}
                disabled={Boolean(
                  blocked ||
                  props.pending ||
                  kinds[question.questionId] === "dont_know" ||
                  Boolean(saved.get(question.questionId)?.grade),
                )}
                onChange={(event) => {
                  editedQuestions.current.add(question.questionId);
                  editedAt.current.set(question.questionId, -Infinity);
                  setSaveFailed(false);
                  const value = event.target.value as
                    "unknown" | "independent" | "hinted";
                  setConditions((current) => ({
                    ...current,
                    [question.questionId]: value,
                  }));
                }}
              >
                <option
                  value="unknown"
                  disabled={session.answers.some(
                    (a) =>
                      a.questionId === question.questionId &&
                      (a.grade || a.condition === "hinted"),
                  )}
                >
                  未标记
                </option>
                <option
                  value="independent"
                  disabled={session.answers.some(
                    (a) =>
                      a.questionId === question.questionId &&
                      (a.grade || a.condition === "hinted"),
                  )}
                >
                  没有参考
                </option>
                <option value="hinted">参考了提示或资料</option>
              </select>
            </label>
          </details>
          <span
            className="recall-question-save-state"
            data-confirmed={
              (saved.has(question.questionId) &&
                matchesSaved(question.questionId)) ||
              undefined
            }
          >
            {!matchesSaved(question.questionId)
              ? props.conflict && lastSaveQuestion === question.questionId
                ? "保存失败，输入已保留"
                : props.pending && lastSaveQuestion === question.questionId
                  ? "保存结果待确认"
                  : savingQuestion === question.questionId
                    ? "保存中"
                    : saveFailed && lastSaveQuestion === question.questionId
                      ? "保存失败，输入已保留"
                      : "待保存"
              : saved.has(question.questionId)
                ? saved.get(question.questionId)?.kind === "dont_know"
                  ? "已保存：不会"
                  : saved.get(question.questionId)?.text.trim()
                    ? "已确认保存"
                    : "未作答"
                : "尚未作答"}
          </span>
        </QuestionSheet>
      ))}
      {sourceViewer && !props.withdrawn && !session.readOnly && (
        <QuestionSourceViewer
          materialVersionId={session.source.selection.materialVersionId}
          page={sourceViewer.page}
          ownerId={session.ownerId}
          returnFocusId={`recall-source-${sourceViewer.questionId}-${sourceViewer.page}`}
          onClose={() => setSourceViewer(null)}
        />
      )}
      <aside
        ref={floatingActions}
        className="recall-floating-actions"
        aria-label="作答操作"
      >
        <span className="recall-action-count">
          已写 {completed} / {session.source.questions.length} 题
        </span>
        <span className="recall-save-indicator" role="status">
          <span className="recall-visually-hidden">{saveStatus}</span>
          {(saving || (dirty.length > 0 && !saveFailed)) &&
            !props.conflict &&
            !props.pending && (
              <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
                <rect
                  className="recall-save-shape"
                  x="3"
                  y="3"
                  width="10"
                  height="10"
                  rx="2"
                />
                <circle className="recall-save-shape" cx="23" cy="8" r="5" />
                <path className="recall-save-shape" d="M8 18 14 28H2Z" />
                <rect
                  className="recall-save-shape"
                  x="18"
                  y="18"
                  width="10"
                  height="10"
                  rx="1"
                  transform="rotate(45 23 23)"
                />
              </svg>
            )}
        </span>
        <button
          type="button"
          data-first-practice="grade"
          className="recall-grade-button"
          disabled={Boolean(
            blocked || dirty.length || !props.gradeable || !props.aiEnabled,
          )}
          {...actionPendingProps(grading)}
          onClick={props.onGrade}
        >
          <ControlIcon icon={Sparkles} />
          <ActionPendingLabel pending={grading} pendingLabel="AI 批改中…">
            开始 AI 批改
          </ActionPendingLabel>
        </button>
        {(props.conflict ||
          props.pending ||
          (saveFailed && dirty.length > 0) ||
          !props.aiEnabled ||
          (!dirty.length && !saving && blocked)) && (
          <span className="recall-action-notice">
            {props.conflict
              ? "保存失败，输入仍保留，请先核对练习记录。"
              : props.pending
                ? "上次保存结果待确认，请确认后再批改。"
                : saveFailed && dirty.length > 0
                  ? "保存失败，输入仍保留，请重试保存。"
                  : !props.aiEnabled
                    ? "AI 批改当前不可用。"
                    : "请先完成当前操作。"}
          </span>
        )}
      </aside>
      <footer className="recall-answer-next">
        <h3 id={`recall-next-${session.sessionId}`} tabIndex={-1}>
          本轮下一步
        </h3>
        <p>
          {props.conflict && dirty.length
            ? "作答保存失败，请先核对最新练习记录。"
            : props.pending && dirty.length
              ? "保存结果尚未确认，确认后才可批改。"
              : saveFailed && dirty.length
                ? "自动保存失败，输入仍保留在本页。请重试保存，确认后再离开。"
                : dirty.length
                  ? "正在保存作答，保存确认后可批改。"
                  : grading
                    ? "当前批改尚未完成，请查看下方进度。"
                    : allGraded && !props.gradeable
                      ? "本轮批改已完成。"
                      : props.gradeable && props.aiEnabled
                        ? "本轮已保存，可以批改。"
                        : `已写 ${completed} 题、不会 ${dontKnow} 题，其余未作答。可查看本轮结果。`}
        </p>
        <LearningProgressStatus
          session={session}
          requestPending={props.gradeRequestPending}
          operationId={props.gradeOperationId}
          unconfirmedInput={Boolean(
            dirty.length ||
            saving ||
            (props.pending && !props.gradeOperationId),
          )}
        />
        {saveFailed && dirty.length > 0 && !locked && !props.pending && (
          <button
            data-first-practice="save-recovery"
            type="button"
            onClick={retryAutoSave}
          >
            <ControlIcon icon={Save} />
            重试保存本轮作答
          </button>
        )}
        {(grading ||
          (hasGrades && !allGraded) ||
          session.job?.state === "unknown" ||
          session.job?.delivery === "possibly_sent") && (
          <button type="button" disabled={locked} onClick={props.onRefresh}>
            <ControlIcon icon={ScanSearch} />
            查看上次批改状态
          </button>
        )}
        {session.job?.state === "unknown" && (
          <>
            <p role="status">
              发送结果无法确认。作答已保留。结束等待不会退回额度（当时无法确认是否已计费），也不会重新发送。之后若改写并再次检查，会作为新的一轮计费。
            </p>
            {props.onEndUncertainGrade && (
              <button
                type="button"
                disabled={locked}
                onClick={props.onEndUncertainGrade}
              >
                <ControlIcon icon={SquareStop} />
                结束等待并保留作答
              </button>
            )}
          </>
        )}
        {sameAnswersAsUncertainJob(
          session.job,
          gradableAnswers(session),
          session.answers,
        ) && (
          <p role="status">
            上次检查结果无法确认，额度不退。请先改写再检查；再次检查会作为新的一轮计费。
          </p>
        )}
        {hasGrades && firstIncomplete && (
          <button
            type="button"
            className="recall-report-primary"
            onClick={() => jumpToQuestion(firstIncomplete.questionId)}
          >
            <ControlIcon icon={ArrowRight} />
            下一题
          </button>
        )}
        {(hasGrades || session.job || (!dirty.length && !saving)) && (
          <a
            data-first-practice="view-results"
            className={
              !dirty.length &&
              !saving &&
              (allGraded || !props.gradeable) &&
              !firstIncomplete
                ? "recall-report-primary"
                : undefined
            }
            href={`/practice/reports/${session.sessionId}`}
            onClick={(event) => {
              if (
                props.onViewReport &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey &&
                event.button === 0
              ) {
                event.preventDefault();
                props.onViewReport();
              }
            }}
          >
            <ControlIcon icon={ClipboardCheck} />
            {hasGrades
              ? "查看批改报告"
              : session.job
                ? "查看批改进度"
                : "查看本轮结果"}
          </a>
        )}
        {!props.withdrawn && firstIncomplete && (
          <button
            type="button"
            disabled={!firstIncomplete}
            onClick={() =>
              firstIncomplete && jumpToQuestion(firstIncomplete.questionId)
            }
          >
            <ControlIcon icon={Flag} />
            跳到首道未完成题
          </button>
        )}
        <button
          type="button"
          className="recall-end-button"
          onClick={endPractice}
        >
          <ControlIcon icon={SquareStop} />
          结束本次练习
        </button>
      </footer>
    </section>
  );
}
