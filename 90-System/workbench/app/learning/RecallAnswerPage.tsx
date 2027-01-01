"use client";
import { AnswerContext } from "./AnswerContext";
import { QuestionSheet, RuledTextarea } from "@/components/ui/studio";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { useFirstPracticeEvidence } from "../account/first-practice-state";
import { StudyText } from "../../components/StudyText";
import { StudyMarkdown } from "../../components/lazy-study-markdown";
import { QuestionSourceViewer } from "./QuestionSourceViewer";
import { useRetainedState } from "../../hooks/use-retained-state";
import { useRegisterLeaveSave } from "../../hooks/use-save-before-leave";
import { useForegroundPause } from "../../hooks/use-foreground-resume";
import {
  memo,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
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
} from "lucide-react";
import { actionPendingProps } from "../../lib/action-feedback";
import {
  sameAnswersAsUncertainJob,
  type LearningSession,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import {
  gradableAnswers,
  hasConfirmedGrade,
  latestAnswers,
} from "../../lib/learning/completion";
import { learningProgress } from "../../lib/learning/progress";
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
import { LearningProgressMessage } from "./LearningProgressStatus";
import { PracticeSaveFeedback } from "./PracticeSaveFeedback";

import {
  resolvePracticeTheme,
  type PracticeThemeInfo,
} from "../../lib/learning/practice-theme";
import "./recall-answer-page.css";

type LocalText = { questionId: string; text: string; hinted: boolean };
type TabDraft = RecallDraftSnapshot & { unmerged?: LocalText[] };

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
  recovery?: {
    blocked?: string;
    kind: "answer" | "grade";
    busy: boolean;
    notice: string;
    confirm: () => void;
  };
  aiEnabled: boolean;
  withdrawn?: boolean;
  initialShowFeedback?: boolean;
  allowInitialFocus?: () => boolean;
  onViewReport?: () => void;
  messages: ReactNode;
  nextReview?: ReactNode;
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
  suspended?: boolean;
  onDraftChange: (content: string) => void;
  onFollowup?: (basis: FollowupBasis) => void;
  theme?: PracticeThemeInfo;
};

export function RecallAnswerPage(props: Props) {
  const { session, locked, grading, onDraftChange, theme } = props;
  const currentTheme = theme || resolvePracticeTheme({ session });
  const [afterSave, setAfterSave] = useState<
    "grade" | "finish" | "leave" | null
  >(null);
  const leaveResolve = useRef<((ok: boolean) => void) | null>(null);
  useEffect(
    () => () => {
      leaveResolve.current?.(false);
      leaveResolve.current = null;
    },
    [],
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
  }, []);
  const saved = latestAnswers(session);
  const [retainedDraft, retainDraft] = useRetainedState<TabDraft | null>(
    `recall-draft:${session.sessionId}`,
    null,
  );
  const restored = retainedDraft;
  const restoreQuestion = (questionId: string) =>
    shouldRestoreRecallDraft(restored, questionId, session.revision, saved);
  const restoredIds = session.source.questions
    .map(({ questionId }) => questionId)
    .filter(restoreQuestion);
  // A receipt can be lost after the server accepts an earlier edit. Keep
  // newer typing separate from the confirmed answer and the autosave queue.
  const [unmerged, setUnmerged] = useState<LocalText[]>(() => {
    const copies: LocalText[] = [];
    for (const { questionId } of session.source.questions) {
      const previous = restored?.unmerged?.find(
        (item) => item.questionId === questionId,
      );
      const text =
        restored?.ids.includes(questionId) &&
        !restoredIds.includes(questionId) &&
        restored.revision !== session.revision &&
        restored.kinds[questionId] === "text"
          ? editorText(restored.drafts[questionId])
          : "";
      const confirmed = editorText(saved.get(questionId)?.text);
      if (text && text !== confirmed) {
        copies.push({
          questionId,
          text,
          hinted: restored?.conditions[questionId] === "hinted",
        });
      } else if (previous && previous.text !== confirmed) copies.push(previous);
    }
    return copies;
  });
  // A matching confirmed answer no longer needs a separate copy.
  const differs = (item: LocalText) =>
    editorText(saved.get(item.questionId)?.text) !== item.text;
  if (!unmerged.every(differs)) setUnmerged(unmerged.filter(differs));
  const copiesOnly = useMemo<TabDraft | null>(
    () =>
      unmerged.length
        ? {
            revision: session.revision,
            ids: [],
            drafts: {},
            kinds: {},
            conditions: {},
            unmerged,
          }
        : null,
    [session.revision, unmerged],
  );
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
            unmerged,
          }
        : copiesOnly,
    );
  useForegroundPause(persistDraft);
  useEffect(() => {
    if (!dirty.length) retainDraft(copiesOnly);
  }, [dirty.length, copiesOnly, retainDraft]);
  useEffect(() => {
    const hide = () => persistDraft();
    window.addEventListener("pagehide", hide);
    return () => window.removeEventListener("pagehide", hide);
  });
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
  // Only explicit navigation moves focus. A draft save or a textarea focus
  // can change the current question without asking for a scroll.
  const [navigation, setNavigation] = useState<{ headingId: string } | null>(
    null,
  );
  const jumpToQuestion = (questionId: string) => {
    setFocusedQuestion(questionId);
    setNavigation({ headingId: questionHeadingId(questionId) });
  };
  useLayoutEffect(() => {
    if (!navigation) return;
    // React has now revealed the preceding sheets and resized the toolbar.
    const heading = document.getElementById(navigation.headingId);
    if (!heading) return;
    const toolbar = heading
      .closest(".recall-answer-page")
      ?.querySelector(".recall-view-switch[data-focus-mode]");
    heading.style.setProperty(
      "--recall-switch-height",
      `${toolbar?.getBoundingClientRect().height ?? 0}px`,
    );
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start", behavior: "instant" });
  }, [navigation]);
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
  const progress = learningProgress(session, {
    requestPending: props.gradeRequestPending,
    operationId: props.gradeOperationId,
  });
  const allGraded =
    session.source.questions.length > 0 &&
    session.source.questions.every((question) =>
      hasConfirmedGrade(saved.get(question.questionId)),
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
    ended: false,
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
  const canRetrySave =
    saveFailed &&
    dirty.length > 0 &&
    !blocked &&
    !props.conflict &&
    !props.pending &&
    !props.suspended &&
    !afterSave;
  const editText = (
    questionId: string,
    text: string,
    time: number,
    hinted = false,
  ) => {
    editedQuestions.current.add(questionId);
    editedAt.current.set(questionId, time);
    setSaveFailed(false);
    if (
      hinted ||
      session.answers.some(
        (a) =>
          a.questionId === questionId && (a.grade || a.condition === "hinted"),
      )
    )
      setConditions((current) => ({ ...current, [questionId]: "hinted" }));
    setDrafts((previous) => ({ ...previous, [questionId]: text }));
  };
  const copyId = (id: string) => `recall-copy-${session.sessionId}-${id}`;
  const removeCopy = (id: string) =>
    setUnmerged((current) => current.filter((item) => item.questionId !== id));
  const firstCopy = unmerged[0];
  const showCopies = !props.withdrawn && !props.suspended;
  const canUseCopy =
    !blocked &&
    !props.pending &&
    !props.conflict &&
    !saving &&
    !afterSave &&
    !dirty.length;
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
              : unmerged.length
                ? "当前作答已保存，另有本机草稿待核对"
                : saved.size === 0
                  ? "尚未作答"
                  : "作答已自动保存并确认";
  const backToPractice = () => {
    setAfterSave(null);
    persistDraft();
    props.onBack();
  };
  const canSubmit =
    !props.suspended &&
    !props.conflict &&
    !props.pending &&
    !session.readOnly &&
    !props.withdrawn &&
    session.state === "active" &&
    session.job?.state !== "unknown" &&
    session.job?.delivery !== "possibly_sent" &&
    !grading &&
    (!locked || saving);
  // Drain the same revision-bound queue as autosave. Do not carry a grading
  // request across an uncertain write, account change or manual recovery.
  const flush = (intent: "grade" | "finish" | "leave") => {
    for (const question of dirty)
      editedAt.current.set(question.questionId, -Infinity);
    setAfterSave(intent);
    setRetry((value) => value + 1);
  };
  useRegisterLeaveSave(
    canSubmit && dirty.length > 0 && !afterSave && !saveFailed,
    () => {
      if (composingAnswer.current || leaveResolve.current)
        return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        leaveResolve.current = resolve;
        flush("leave");
      });
    },
  );
  const requestAfterSave = (intent: "grade" | "finish") => {
    if (afterSave || composingAnswer.current || props.suspended) return;
    if (!dirty.length && !saving) {
      if (intent === "finish") {
        if ((savedResponses || session.job) && props.onViewReport)
          props.onViewReport();
        else backToPractice();
      } else if (canSubmit && props.gradeable && props.aiEnabled)
        props.onGrade();
      return;
    }
    if (!canSubmit || saveFailed) return;
    flush(intent);
  };
  useEffect(() => {
    if (!afterSave) return;
    if (
      !canSubmit ||
      saveFailed ||
      (afterSave === "grade" && !props.aiEnabled)
    ) {
      leaveResolve.current?.(false);
      leaveResolve.current = null;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAfterSave(null);
      return;
    }
    if (dirty.length || saving || locked) return;
    const timer = window.setTimeout(() => {
      setAfterSave(null);
      const current = propsRef.current;
      if (
        current.pending ||
        current.conflict ||
        current.locked ||
        current.suspended ||
        current.session.revision !== session.revision ||
        current.session.readOnly ||
        current.withdrawn ||
        sending.current
      ) {
        leaveResolve.current?.(false);
        leaveResolve.current = null;
        return;
      }
      if (afterSave === "leave") {
        leaveResolve.current?.(true);
        leaveResolve.current = null;
      } else if (afterSave === "grade") {
        if (current.gradeable && current.aiEnabled) current.onGrade();
      } else if (
        (savedResponses || current.session.job) &&
        current.onViewReport
      )
        current.onViewReport();
      else current.onBack();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    afterSave,
    canSubmit,
    dirty.length,
    locked,
    props.aiEnabled,
    saveFailed,
    savedResponses,
    saving,
    session.revision,
  ]);
  const gradeEnabled =
    canSubmit &&
    props.aiEnabled &&
    !afterSave &&
    (dirty.length || saving ? completed > 0 && !saveFailed : props.gradeable);
  // Only replace the disabled grading action once every current response
  // has a confirmed outcome. Never promote stale feedback during a save.
  const pinResults =
    canSubmit &&
    !afterSave &&
    !dirty.length &&
    !saving &&
    !props.gradeable &&
    !props.gradeRequestPending &&
    !props.recovery &&
    !props.operationAttention &&
    savedResponses > 0 &&
    session.source.questions.every(({ questionId }) => {
      const answer = saved.get(questionId);
      return answer?.kind === "dont_know" || hasConfirmedGrade(answer);
    });
  const reportLink = !afterSave &&
    (hasGrades || session.job || (!dirty.length && !saving)) && (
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
        {progress?.needsReview
          ? "查看待核对题目"
          : hasGrades
            ? "查看批改报告"
            : session.job
              ? "查看批改进度"
              : "查看本轮结果"}
      </a>
    );
  const reviewConsequence = session.reviewBasis && (
    <p role="status" className="recall-answer-status">
      {session.job
        ? "本轮已提交。可在批改报告核对待办状态，下一轮由你安排。"
        : session.answers.some((answer) => answer.kind === "dont_know")
          ? "已记录“不会”。查看本轮结果可核对待办和下一次建议。"
          : "提交批改或保存“不会”会完成本轮待办，批改失败也不会重开。仅存草稿不算完成。"}
    </p>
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
            disabled={Boolean(afterSave)}
            onClick={backToPractice}
          >
            <ControlIcon icon={ArrowLeft} />
            {currentTheme.backButton}
          </button>
          <button
            type="button"
            className="recall-end-button"
            disabled={Boolean(
              afterSave ||
              props.pending ||
              props.conflict ||
              props.gradeRequestPending ||
              (dirty.length && (!canSubmit || saveFailed)),
            )}
            onClick={() => requestAfterSave("finish")}
          >
            <ControlIcon icon={SquareStop} />
            {afterSave === "finish" ? "保存后结束…" : "结束本次练习"}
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
          {canRetrySave && (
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
      {reviewConsequence}
      {!dirty.length &&
        !locked &&
        !saving &&
        !props.pending &&
        !props.conflict &&
        !afterSave &&
        props.nextReview}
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
            jumpToQuestion(focusedQuestion);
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
              disabled={Boolean(!canSubmit || afterSave)}
              onClick={() => {
                editedQuestions.current.add(question.questionId);
                editedAt.current.set(question.questionId, -Infinity);
                setConditions((current) => ({
                  ...current,
                  [question.questionId]: "hinted",
                }));
                setSourceViewer({
                  questionId: question.questionId,
                  page,
                });
              }}
            >
              <ControlIcon icon={FileText} />
              参考原资料第 {page} 页
            </button>
          ))}
          {showCopies &&
            unmerged
              .filter((item) => item.questionId === question.questionId)
              .map((item) => (
                <section
                  key={item.questionId}
                  tabIndex={-1}
                  id={copyId(item.questionId)}
                  className="recall-local-copy"
                  aria-label={`第 ${index + 1} 题未保存的草稿`}
                >
                  <strong>这台设备上还有一份草稿</strong>
                  <p>请与下方作答核对。选择使用草稿会替换当前回答。</p>
                  <pre tabIndex={0} aria-label="本机草稿内容">
                    {item.text}
                  </pre>
                  <div className="recall-local-actions">
                    {!session.readOnly && (
                      <button
                        type="button"
                        className="recall-apply-copy"
                        disabled={!canUseCopy}
                        onClick={() => {
                          if (kinds[item.questionId] === "dont_know")
                            setKinds((current) => ({
                              ...current,
                              [item.questionId]: "text",
                            }));
                          editText(
                            item.questionId,
                            item.text,
                            performance.now(),
                            item.hinted,
                          );
                          // Move this text into the normal editable draft before
                          // positioning it. A late save must not move it again.
                          removeCopy(item.questionId);
                          setFocusedQuestion(item.questionId);
                          setNavigation({
                            headingId: `recall-${item.questionId}`,
                          });
                        }}
                      >
                        使用这份草稿并保存
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        saving ||
                        !!props.pending ||
                        !!afterSave ||
                        dirty.length > 0
                      }
                      onClick={() => {
                        if (!window.confirm("保留现有作答并清除这份本机草稿？"))
                          return;
                        removeCopy(item.questionId);
                        jumpToQuestion(item.questionId);
                      }}
                    >
                      放弃这份草稿
                    </button>
                  </div>
                </section>
              ))}
          <div className="recall-answer-field-heading" aria-hidden="true">
            <span>你的回答</span>
            <small>先用自己的话回答</small>
          </div>
          <AnswerContext prompt={question.prompt}>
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
                afterSave ||
                (locked && !saving),
              )}
              placeholder={
                kinds[question.questionId] === "dont_know"
                  ? "已选择不会。改为作答可恢复本页原输入。"
                  : "在这里填写你的回答"
              }
              onChange={(event) =>
                editText(
                  question.questionId,
                  event.target.value,
                  performance.now(),
                )
              }
              onBlur={() => {
                composingAnswer.current = null;
                // A blur and a submit drain the same autosave queue.
                editedAt.current.set(question.questionId, -Infinity);
                setRetry((value) => value + 1);
              }}
            />
          </AnswerContext>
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
                afterSave ||
                (locked && !saving),
              )}
              onClick={() => {
                setFocusedQuestion(question.questionId);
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
                ? "本题参考了资料或提示"
                : conditions[question.questionId] === "independent"
                  ? "独立回忆"
                  : "记录回忆方式（可选）"}
            </DisclosureSummary>
            {conditions[question.questionId] === "hinted" ? (
              <p>这次借助资料练习，下次可以试着独立回忆。</p>
            ) : (
              <label>
                这次是怎样想起来的？
                <select
                  aria-label={`第 ${index + 1} 题作答条件`}
                  value={conditions[question.questionId] ?? "unknown"}
                  disabled={Boolean(
                    blocked ||
                    afterSave ||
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
            )}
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
          {dontKnow ? (
            <>
              已写 {completed} · 不会 {dontKnow}
              <span>共 {session.source.questions.length} 题</span>
            </>
          ) : (
            <>
              已写 {completed} / {session.source.questions.length} 题
            </>
          )}
        </span>
        <span className="recall-save-indicator" aria-hidden="true">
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
        {props.recovery?.kind === "grade" ? (
          <span role="status">
            {props.recovery.blocked || "系统正在查询本次批改…"}
          </span>
        ) : props.recovery ? (
          <button
            type="button"
            className="recall-grade-button"
            disabled={props.recovery.busy}
            {...actionPendingProps(props.recovery.busy)}
            onClick={props.recovery.confirm}
          >
            <ControlIcon icon={ScanSearch} />
            <ActionPendingLabel
              pending={props.recovery.busy}
              pendingLabel="正在核对…"
            >
              核对本次保存
            </ActionPendingLabel>
          </button>
        ) : canRetrySave ? (
          <button
            data-first-practice="save-recovery"
            className="recall-grade-button"
            type="button"
            onClick={retryAutoSave}
          >
            <ControlIcon icon={Save} />
            重试保存本轮作答
          </button>
        ) : pinResults ? (
          reportLink
        ) : (
          <button
            type="button"
            data-first-practice="grade"
            className="recall-grade-button"
            disabled={!gradeEnabled}
            {...actionPendingProps(grading || afterSave === "grade")}
            onClick={() => requestAfterSave("grade")}
          >
            <ControlIcon icon={Sparkles} />
            <ActionPendingLabel
              pending={grading || afterSave === "grade"}
              pendingLabel={grading ? "AI 批改中…" : "正在保存作答…"}
            >
              开始 AI 批改
            </ActionPendingLabel>
          </button>
        )}
        {showCopies && firstCopy && !props.recovery && !canRetrySave && (
          <button
            type="button"
            className="recall-local-jump"
            aria-controls={copyId(firstCopy.questionId)}
            onClick={() => {
              setFocusedQuestion(firstCopy.questionId);
              setNavigation({ headingId: copyId(firstCopy.questionId) });
            }}
          >
            查看第{" "}
            {session.source.questions.findIndex(
              (q) => q.questionId === firstCopy.questionId,
            ) + 1}{" "}
            题未保存的草稿
          </button>
        )}
        {(props.conflict ||
          props.pending ||
          (saveFailed && dirty.length > 0) ||
          !props.aiEnabled ||
          (!dirty.length && !saving && blocked)) && (
          <span className="recall-action-notice" role="status">
            {props.recovery?.kind === "grade"
              ? props.recovery.blocked
                ? "未重复提交批改。"
                : props.recovery.notice || "系统会自动查询，不会重复提交。"
              : props.conflict
                ? "保存失败，输入仍保留，请先核对练习记录。"
                : props.pending
                  ? "上次作答尚未保存成功，已暂停批改。"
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
        {(!progress || dirty.length > 0) && (
          <p>
            {props.conflict && dirty.length
              ? "作答保存失败，请先核对最新练习记录。"
              : props.pending && dirty.length
                ? "作答尚未保存成功，已暂停批改。"
                : saveFailed && dirty.length
                  ? "自动保存失败，输入仍保留在本页。请重试保存，确认后再离开。"
                  : dirty.length
                    ? "作答会自动保存，点击批改可立即保存并提交。"
                    : grading
                      ? "当前批改尚未完成，请查看下方进度。"
                      : allGraded && !props.gradeable
                        ? "本轮批改已完成。"
                        : props.gradeable && props.aiEnabled
                          ? "本轮已保存，可以批改。"
                          : `已写 ${completed} 题、不会 ${dontKnow} 题，其余未作答。可查看本轮结果。`}
          </p>
        )}
        <LearningProgressMessage
          progress={progress}
          unconfirmedInput={Boolean(
            dirty.length ||
            saving ||
            (props.pending && !props.gradeOperationId),
          )}
        />
        {!props.pending &&
          (grading ||
            (hasGrades && !allGraded && !progress?.needsReview) ||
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
              作答已保留。结束等待不会重新发送，已使用的批改题数保持不变。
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
            上次结果仍在确认。修改后再次检查会使用今天的批改题数。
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
        {!pinResults && reportLink}
      </footer>
    </section>
  );
}
