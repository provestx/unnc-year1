"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LearningSession } from "../../lib/learning/domain";
import { latestAnswers } from "../../lib/learning/completion";
import "./mastery-answer-page.css";

type Props = {
  session: LearningSession;
  locked: boolean;
  pending: boolean;
  gradeable: boolean;
  grading: boolean;
  aiEnabled: boolean;
  withdrawn?: boolean;
  messages: ReactNode;
  onSave: (
    questionId: string,
    text: string,
  ) => Promise<LearningSession | undefined>;
  onGrade: () => void;
  onRefresh: () => void;
  onBack: () => void;
  onDraftChange: (content: string) => void;
};

const editorText = (text?: string) => (text?.trim() ? text : "");

export function MasteryAnswerPage(props: Props) {
  const { session, locked, grading, onDraftChange } = props;
  const saved = latestAnswers(session);
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      session.source.questions.map((question) => [
        question.questionId,
        editorText(saved.get(question.questionId)?.text),
      ]),
    ),
  );
  const [saveFailed, setSaveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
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
      setSaving(true);
      const result = await propsRef.current.onSave(
        question.questionId,
        drafts[question.questionId] || " ",
      );
      sending.current = false;
      setSaving(false);
      if (!result) setSaveFailed(true);
      else setRetry((value) => value + 1);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [drafts, session, locked, grading, saveFailed, retry, props.withdrawn]);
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
          {dirty.length ? "正在等待保存" : "作答已自动保存"}
        </p>
        <p>
          可以分批完成，稍后从练习列表继续。全部答完并保存后即可开始 AI 批改。
        </p>
      </header>
      {props.messages}
      {props.withdrawn && (
        <p role="status">
          资料已移入回收站。作答草稿仍保留，恢复资料后可继续。
        </p>
      )}
      {saveFailed && dirty.length > 0 && !locked && (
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
          <label htmlFor={`mastery-${question.questionId}`}>
            <span className="mastery-question-number">第 {index + 1} 题</span>
            <span className="mastery-question-text">{question.prompt}</span>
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
              ? "正在保存作答，保存确认后可批改。"
              : grading
                ? "AI 正在批改，可稍后回来查看结果。"
                : hasGrades && !props.gradeable
                  ? "本轮批改已完成，可前往练习记录查看反馈。"
                  : "全部题目已完成。"}
        </p>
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
            刷新批改状态
          </button>
        )}
      </footer>
    </section>
  );
}
