"use client";
import { useFirstPracticeEvidence } from "../account/first-practice-state";
import { StudyText } from "../../components/StudyText";
import { useRetainedState } from "../../hooks/use-retained-state";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LearningSession } from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import { latestAnswers } from "../../lib/learning/completion";
import {
  answerEditorText as editorText,
  nextAnswerSave,
} from "../../lib/learning/autosave";
import { nextSavedQuestion } from "../../lib/learning/continuation";
import { LearningProgressStatus } from "./LearningProgressStatus";
import "./recall-answer-page.css";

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
  onViewReport?: () => void;
  messages: ReactNode;
  onSave: (
    questionId: string,
    text: string,
  ) => Promise<LearningSession | undefined>;
  onGrade: () => void;
  onRefresh: () => void;
  onBack: () => void;
  onEndChange?: (ended: boolean) => void;
  onDraftChange: (content: string) => void;
  onFollowup?: (basis: FollowupBasis) => void;
};

export function RecallAnswerPage(props: Props) {
  const { session, locked, grading, onDraftChange } = props;
  const [ended, setEnded] = useRetainedState(
    `ui:recall-ended:${session.sessionId}`,
    false,
  );
  const overviewHeading = useRef<HTMLHeadingElement>(null);
  const previouslyEnded = useRef(false);
  const saved = latestAnswers(session);
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      session.source.questions.map((question) => [
        question.questionId,
        editorText(saved.get(question.questionId)?.text),
      ]),
    ),
  );
  const editedQuestions = useRef(new Set<string>());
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
        if (editorText(current[questionId]) === confirmed) {
          editedQuestions.current.delete(questionId);
        } else if (!editedQuestions.current.has(questionId)) {
          next[questionId] = confirmed;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [session]);
  const [saveFailed, setSaveFailed] = useState(false);
  const [savingQuestion, setSavingQuestion] = useState("");
  const [lastSaveQuestion, setLastSaveQuestion] = useState("");
  const saving = Boolean(savingQuestion);
  const [retry, setRetry] = useState(0);
  const sending = useRef(false);
  const propsRef = useRef(props);
  useEffect(() => {
    propsRef.current = props;
  });
  const dirty = session.source.questions.filter(
    (question) =>
      editorText(drafts[question.questionId]) !==
      editorText(saved.get(question.questionId)?.text),
  );
  useEffect(() => {
    propsRef.current.onEndChange?.(ended);
    if (ended) {
      overviewHeading.current?.focus({ preventScroll: true });
      overviewHeading.current?.scrollIntoView({ block: "start" });
    } else if (previouslyEnded.current) {
      const next = nextSavedQuestion(session);
      const questionId =
        dirty[0]?.questionId ??
        session.source.questions[Math.max(0, next)]?.questionId;
      const heading = document.getElementById(
        `recall-question-${session.sessionId}-${questionId}`,
      );
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "start" });
    }
    previouslyEnded.current = ended;
    // Only an explicit end/resume changes presentation or moves focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended]);
  const draftContent = dirty.length ? JSON.stringify(drafts) : "";
  useEffect(() => {
    onDraftChange(draftContent);
    return () => onDraftChange("");
  }, [draftContent, onDraftChange]);
  useEffect(() => {
    const next = nextSavedQuestion(session);
    const target =
      next >= 0
        ? document.getElementById(
            `recall-question-${session.sessionId}-${session.source.questions[next].questionId}`,
          )
        : document.getElementById(`recall-next-${session.sessionId}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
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
    );
    if (!question || sending.current || saveFailed) return;
    const timer = window.setTimeout(async () => {
      sending.current = true;
      setSavingQuestion(question.questionId);
      setLastSaveQuestion(question.questionId);
      try {
        const result = await propsRef.current.onSave(
          question.questionId,
          drafts[question.questionId] || " ",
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
  }, [drafts, session, locked, grading, saveFailed, retry, props.withdrawn]);
  const firstIncomplete = session.source.questions.find(
    (question) => !drafts[question.questionId]?.trim(),
  );
  const questionHeadingId = (questionId: string) =>
    `recall-question-${session.sessionId}-${questionId}`;
  const jumpToQuestion = (questionId: string) => {
    const heading = document.getElementById(questionHeadingId(questionId));
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  };
  const completed = session.source.questions.filter((question) =>
    drafts[question.questionId]?.trim(),
  ).length;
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
  useFirstPracticeEvidence(session.ownerId, "answer", {
    sessionId: session.sessionId,
    ended,
    revision: session.revision,
    latestGraded: allGraded,
    materialId: session.source.selection.materialVersionId,
    total: session.source.questions.length,
    saved: session.source.questions.filter((q) =>
      saved.get(q.questionId)?.text.trim(),
    ).length,
    next: Math.max(0, nextSavedQuestion(session)),
    dirty: Boolean(dirty.length),
    saving,
    failed: saveFailed || props.conflict,
    blocked: Boolean(blocked || props.pending),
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
  const endPractice = () => {
    // End only the visible answering period. Keep this component and its exact
    // revision-bound save queue alive, including an already dispatched write.
    for (const question of dirty)
      editedAt.current.set(question.questionId, -Infinity);
    props.onEndChange?.(true);
    setEnded(true);
    setRetry((value) => value + 1);
  };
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
          已确认保存{" "}
          {
            session.source.questions.filter((q) =>
              saved.get(q.questionId)?.text.trim(),
            ).length
          }{" "}
          / {session.source.questions.length} 题
        </p>
        <p role="status">{saveStatus}</p>
        {dirty.length > 0 && (
          <p>待保存输入仍保留在本页；关闭或刷新前请确认保存。</p>
        )}
        {props.messages}
        {saveFailed && dirty.length > 0 && !locked && !props.pending && (
          <button type="button" onClick={retryAutoSave}>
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
        <div className="recall-overview-actions">
          <button
            type="button"
            data-first-practice="resume-practice"
            onClick={() => {
              props.onEndChange?.(false);
              setEnded(false);
            }}
          >
            继续本轮作答
          </button>
          {(hasGrades || session.job) && props.onViewReport && (
            <button
              type="button"
              data-first-practice="ended-report"
              onClick={props.onViewReport}
            >
              查看本轮批改状态
            </button>
          )}
          {!dirty.length && !locked && (
            <button type="button" onClick={props.onBack}>
              返回回忆练习
            </button>
          )}
        </div>
      </section>
    );
  return (
    <section
      className="recall-answer-page"
      aria-label="回忆练习作答页"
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
            disabled={locked || Boolean(draftContent)}
            onClick={props.onBack}
          >
            返回回忆练习
          </button>
          <button
            type="button"
            className="recall-end-button"
            onClick={endPractice}
          >
            结束本次练习
          </button>
        </div>
        <h2 tabIndex={-1}>回忆练习</h2>
        <p className="recall-answer-status" role="status">
          <span className="recall-answer-count">
            已填写 {completed} / {session.source.questions.length} 题
          </span>{" "}
          · <span>{saveStatus}</span>
        </p>
        <p>
          可以分批完成，稍后从练习列表继续。全部答完并保存后即可开始 AI 批改。
        </p>
      </header>
      {!props.withdrawn && (
        <nav className="recall-question-nav" aria-label="本轮题号导航">
          <h3>题号导航</h3>
          <p>✓ 已填写 · ○ 未填写；填写后仍需保存确认。</p>
          <div className="recall-question-links">
            {session.source.questions.map((question, index) => {
              const filled = Boolean(drafts[question.questionId]?.trim());
              return (
                <button
                  type="button"
                  key={question.questionId}
                  data-filled={filled || undefined}
                  aria-label={`第 ${index + 1} 题，${filled ? "已填写" : "未填写"}`}
                  onClick={() => jumpToQuestion(question.questionId)}
                >
                  <span>{index + 1}</span>
                  <span aria-hidden="true">{filled ? "✓" : "○"}</span>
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
            跳到首道未完成题
          </button>
        </nav>
      )}
      {props.messages}
      {props.withdrawn && (
        <p role="status">
          资料当前不可用。作答草稿仍保留，请核对资料状态，恢复可用后可继续。
        </p>
      )}
      {saveFailed && dirty.length > 0 && !locked && !props.pending && (
        <button
          data-first-practice="save-recovery"
          type="button"
          onClick={retryAutoSave}
        >
          重试自动保存
        </button>
      )}
      {session.source.questions.map((question, index) => (
        <article
          className="recall-question"
          key={question.questionId}
          hidden={props.withdrawn}
        >
          <h3
            className="recall-question-number"
            id={questionHeadingId(question.questionId)}
            tabIndex={-1}
          >
            第 {index + 1} 题
          </h3>
          <label
            className="recall-question-prompt"
            htmlFor={`recall-${question.questionId}`}
          >
            <span className="recall-question-text">
              <StudyText>{question.prompt}</StudyText>
            </span>
          </label>
          <p className="recall-question-source">
            来源：
            {question.sources
              .map((source) =>
                source.unit === "slide"
                  ? `第 ${source.page} 张幻灯片`
                  : source.unit === "document"
                    ? `文档单位 ${source.page}（非页码）`
                    : source.unit === "image"
                      ? `第 ${source.page} 张图片`
                      : source.unit === "page"
                        ? `第 ${source.page} 页`
                        : `来源位置 ${source.page}`,
              )
              .join("、")}
          </p>
          <div className="recall-answer-field-heading" aria-hidden="true">
            <span>你的回答</span>
            <small>先用自己的话回答</small>
          </div>
          <textarea
            data-guide-question={index}
            id={`recall-${question.questionId}`}
            aria-label={`第 ${index + 1} 题作答`}
            value={drafts[question.questionId] ?? ""}
            maxLength={8000}
            disabled={Boolean(
              props.pending ||
              grading ||
              session.readOnly ||
              session.state !== "active" ||
              session.job?.state === "unknown" ||
              session.job?.delivery === "possibly_sent" ||
              (locked && !saving),
            )}
            placeholder="在这里填写你的回答"
            onChange={(event) => {
              const text = event.target.value;
              editedQuestions.current.add(question.questionId);
              editedAt.current.set(question.questionId, performance.now());
              setSaveFailed(false);
              setDrafts((previous) => ({
                ...previous,
                [question.questionId]: text,
              }));
            }}
            onBlur={() => {
              // Leaving a field flushes its debounce. Navigation and grading
              // remain blocked until the existing server confirmation arrives.
              editedAt.current.set(question.questionId, -Infinity);
              setRetry((value) => value + 1);
            }}
          />
          <span
            className="recall-question-save-state"
            data-confirmed={
              (saved.has(question.questionId) &&
                editorText(drafts[question.questionId]) ===
                  editorText(saved.get(question.questionId)?.text)) ||
              undefined
            }
          >
            {editorText(drafts[question.questionId]) !==
            editorText(saved.get(question.questionId)?.text)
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
                ? "已确认保存"
                : "尚未作答"}
          </span>
        </article>
      ))}
      <footer
        className="recall-answer-next"
        id={`recall-next-${session.sessionId}`}
        tabIndex={-1}
      >
        <h3>本轮下一步</h3>
        <p>
          {props.conflict && dirty.length
            ? "作答保存失败，请先核对最新练习记录。"
            : props.pending && dirty.length
              ? "保存结果尚未确认，确认后才可批改。"
              : saveFailed && dirty.length
                ? "自动保存失败，输入仍保留在本页。请重试保存，确认后再离开。"
                : completed < session.source.questions.length
                  ? `还剩 ${session.source.questions.length - completed} 题，全部答完后可批改。`
                  : dirty.length
                    ? "正在保存作答，保存确认后可批改。"
                    : grading
                      ? "当前批改尚未完成，请查看下方进度。"
                      : allGraded && !props.gradeable
                        ? "本轮批改已完成。"
                        : props.gradeable && props.aiEnabled
                          ? "本轮已保存，可以批改。"
                          : "本轮已保存，暂不能批改。"}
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
            重试保存本轮作答
          </button>
        )}
        {(!allGraded || dirty.length > 0 || grading) && (
          <button
            type="button"
            data-first-practice="grade"
            className="recall-grade-button"
            disabled={Boolean(
              blocked || dirty.length || !props.gradeable || !props.aiEnabled,
            )}
            onClick={props.onGrade}
          >
            {grading ? "AI 批改中…" : "开始 AI 批改"}
          </button>
        )}
        {(grading ||
          (hasGrades && !allGraded) ||
          session.job?.state === "unknown" ||
          session.job?.delivery === "possibly_sent") && (
          <button type="button" disabled={locked} onClick={props.onRefresh}>
            查看上次批改状态
          </button>
        )}
        {(hasGrades || session.job) && (
          <a
            className={
              allGraded && !dirty.length ? "recall-report-primary" : undefined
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
            {hasGrades ? "查看批改报告" : "查看批改进度"}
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
            跳到首道未完成题
          </button>
        )}
        <button
          type="button"
          className="recall-end-button"
          onClick={endPractice}
        >
          结束本次练习
        </button>
      </footer>
    </section>
  );
}
