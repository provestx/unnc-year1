"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  usableGuidedPrompt,
  type LearningSession,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import { latestAnswers } from "../../lib/learning/completion";
import { LearningProgressStatus } from "./LearningProgressStatus";
import "./mastery-answer-page.css";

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
  messages: ReactNode;
  onSave: (
    questionId: string,
    text: string,
  ) => Promise<LearningSession | undefined>;
  onGrade: () => void;
  onRefresh: () => void;
  onBack: () => void;
  onDraftChange: (content: string) => void;
  onFollowup?: (basis: FollowupBasis) => void;
};

const editorText = (text?: string) => (text?.trim() ? text : "");

export function MasteryAnswerPage(props: Props) {
  const { session, locked, grading, onDraftChange } = props;
  const saved = latestAnswers(session);
  const allLatestGraded =
    session.source.questions.length > 0 &&
    session.source.questions.every(
      (question) => saved.get(question.questionId)?.grade,
    );
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      session.source.questions.map((question) => [
        question.questionId,
        editorText(saved.get(question.questionId)?.text),
      ]),
    ),
  );
  const [saveFailed, setSaveFailed] = useState(false);
  const [savingQuestion, setSavingQuestion] = useState("");
  const [lastSaveQuestion, setLastSaveQuestion] = useState("");
  const saving = Boolean(savingQuestion);
  const [retry, setRetry] = useState(0);
  const [showFeedback, setShowFeedback] = useState(
    () => Boolean(props.initialShowFeedback) && allLatestGraded,
  );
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
  const draftContent = dirty.length ? JSON.stringify(drafts) : "";
  useEffect(() => {
    onDraftChange(draftContent);
    return () => onDraftChange("");
  }, [draftContent, onDraftChange]);
  useEffect(() => {
    document.querySelector<HTMLElement>(".mastery-answer-page h2")?.focus();
    window.scrollTo(0, 0);
  }, []);
  // Save one changed answer at a time, always using the latest server revision.
  // Unknown delivery and conflicts stay in the existing idempotent queue.
  useEffect(() => {
    if (
      locked ||
      grading ||
      session.readOnly ||
      props.withdrawn ||
      session.state !== "active"
    )
      return;
    const answers = latestAnswers(session);
    const question = session.source.questions.find(
      (item) =>
        editorText(drafts[item.questionId]) !==
        editorText(answers.get(item.questionId)?.text),
    );
    if (!question || sending.current || saveFailed) return;
    const timer = window.setTimeout(async () => {
      sending.current = true;
      setSavingQuestion(question.questionId);
      setLastSaveQuestion(question.questionId);
      const result = await propsRef.current.onSave(
        question.questionId,
        drafts[question.questionId] || " ",
      );
      sending.current = false;
      setSavingQuestion("");
      if (!result) setSaveFailed(true);
      else setRetry((value) => value + 1);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [drafts, session, locked, grading, saveFailed, retry, props.withdrawn]);
  const firstIncomplete = session.source.questions.find(
    (question) => !drafts[question.questionId]?.trim(),
  );
  const questionHeadingId = (questionId: string) =>
    `mastery-question-${session.sessionId}-${questionId}`;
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
  const feedbackAvailable =
    allLatestGraded && !dirty.length && !grading && !props.pending;
  const feedbackId = `feedback-${session.sessionId}`;
  useEffect(() => {
    if (!showFeedback) return;
    const element = document.getElementById(feedbackId);
    element?.focus();
    element?.scrollIntoView({ block: "start" });
  }, [showFeedback, feedbackId]);
  return (
    <section className="mastery-answer-page" aria-label="掌握检测作答页">
      <header>
        <button
          type="button"
          disabled={locked || Boolean(draftContent)}
          onClick={props.onBack}
        >
          返回练习列表
        </button>
        <h2 tabIndex={-1}>掌握检测</h2>
        <p role="status">
          已完成 {completed} / {session.source.questions.length} 题 ·{" "}
          {saveStatus}
        </p>
        <p>
          可以分批完成，稍后从练习列表继续。全部答完并保存后即可开始 AI 批改。
        </p>
      </header>
      {!props.withdrawn && (
        <nav className="mastery-question-nav" aria-label="本轮题号导航">
          <h3>题号导航</h3>
          <p>✓ 已填写 · ○ 未填写；填写后仍需保存确认。</p>
          <div className="mastery-question-links">
            {session.source.questions.map((question, index) => {
              const filled = Boolean(drafts[question.questionId]?.trim());
              return (
                <button
                  type="button"
                  key={question.questionId}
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
          资料已移入回收站。作答草稿仍保留，恢复资料后可继续。
        </p>
      )}
      {saveFailed && dirty.length > 0 && !locked && !props.pending && (
        <button
          type="button"
          onClick={() => {
            setSaveFailed(false);
            setRetry((value) => value + 1);
          }}
        >
          重试自动保存
        </button>
      )}
      {session.source.questions.map((question, index) => (
        <article key={question.questionId} hidden={props.withdrawn}>
          <h3
            className="mastery-question-number"
            id={questionHeadingId(question.questionId)}
            tabIndex={-1}
          >
            第 {index + 1} 题
          </h3>
          <label htmlFor={`mastery-${question.questionId}`}>
            <span className="mastery-question-text">{question.prompt}</span>
            <span className="mastery-question-save-state">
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
          </label>
          <textarea
            id={`mastery-${question.questionId}`}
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
              setSaveFailed(false);
              setShowFeedback(false);
              setDrafts((previous) => ({
                ...previous,
                [question.questionId]: text,
              }));
            }}
          />
        </article>
      ))}
      <footer>
        <p>
          {completed < session.source.questions.length
            ? `还剩 ${session.source.questions.length - completed} 题，全部答完后可批改。`
            : dirty.length
              ? props.conflict
                ? "作答保存失败，请先核对最新练习记录。"
                : props.pending
                  ? "保存结果尚未确认，确认后才可批改。"
                  : saveFailed
                    ? "作答保存失败，请先恢复保存。"
                    : "正在保存作答，保存确认后可批改。"
              : grading
                ? "当前批改尚未完成，请查看下方进度。"
                : hasGrades && !props.gradeable
                  ? "本轮批改已完成，可以查看本轮反馈。"
                  : "全部题目已完成。"}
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
        <button
          type="button"
          disabled={Boolean(
            blocked || dirty.length || !props.gradeable || !props.aiEnabled,
          )}
          onClick={props.onGrade}
        >
          {grading ? "AI 批改中…" : "开始 AI 批改"}
        </button>
        {(grading || hasGrades || session.job?.state === "unknown") && (
          <button
            type="button"
            disabled={locked || Boolean(draftContent)}
            onClick={props.onRefresh}
          >
            查看上次批改状态
          </button>
        )}
        {feedbackAvailable && !props.gradeable && (
          <a href={`#${feedbackId}`} onClick={() => setShowFeedback(true)}>
            查看本轮反馈
          </a>
        )}
        {!props.withdrawn && (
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
      </footer>
      {showFeedback && feedbackAvailable && (
        <section
          id={feedbackId}
          aria-label="本轮批改反馈"
          tabIndex={-1}
          className="mastery-feedback"
        >
          <h3>本轮批改反馈</h3>
          {session.source.questions.map((question, index) => {
            const answer = saved.get(question.questionId);
            return answer?.grade ? (
              <article key={question.questionId}>
                <h4>第 {index + 1} 题</h4>
                <p>{question.prompt}</p>
                <p style={{ whiteSpace: "pre-wrap" }}>{answer.text}</p>
                <p>
                  <strong>
                    {
                      {
                        correct: "正确",
                        partial: "部分正确",
                        incorrect: "需要修正",
                      }[answer.grade.verdict]
                    }
                  </strong>
                  。{answer.grade.feedback}
                </p>
                {answer.grade.keyPoints?.length ? (
                  <ul>
                    {answer.grade.keyPoints.map((point, pointIndex) => (
                      <li key={pointIndex}>{point}</li>
                    ))}
                  </ul>
                ) : null}
                {props.onFollowup &&
                  answer.grade.verdict !== "correct" &&
                  usableGuidedPrompt(
                    answer.grade.nextPrompt,
                    question.prompt,
                  ) && (
                    <button
                      type="button"
                      disabled={Boolean(
                        locked ||
                        dirty.length ||
                        saving ||
                        props.pending ||
                        props.withdrawn,
                      )}
                      onClick={() =>
                        props.onFollowup?.({
                          sessionId: session.sessionId,
                          answerId: answer.answerId,
                        })
                      }
                    >
                      针对这题精细追问
                    </button>
                  )}
              </article>
            ) : null;
          })}
        </section>
      )}
    </section>
  );
}
