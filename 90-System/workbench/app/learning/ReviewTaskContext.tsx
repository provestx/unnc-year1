"use client";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { Eye, RefreshCw } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";

import { useEffect, useState } from "react";
import { StudyText } from "../../components/StudyText";
import { createLearningClient } from "../../lib/learning/client";
import type { LearningSession } from "../../lib/learning/domain";
import type { Task } from "../../lib/workbench-types";
import { QuestionSourceViewer } from "./QuestionSourceViewer";

export function ReviewTaskContext({
  task,
  accountId,
  csrfToken,
}: {
  task: Task;
  accountId: string;
  csrfToken: string;
}) {
  const link = task.reviewLink!;
  const [state, setState] = useState<{
    key: string;
    session?: LearningSession;
    failed?: boolean;
  }>();
  const [page, setPage] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const key = `${accountId}:${link.sessionId}:${link.answerId}:${link.materialVersionId}:${link.setId}:${link.setRevision}:${link.questionId}`;
  useEffect(() => {
    const controller = new AbortController();
    void createLearningClient({
      accountId,
      csrfToken,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    })
      .session(link.sessionId)
      .then((session) => {
        if (controller.signal.aborted) return;
        const selection = session.source.selection;
        if (
          selection.materialVersionId !== link.materialVersionId ||
          selection.setId !== link.setId ||
          selection.setRevision !== link.setRevision ||
          !session.source.questions.some(
            (q) => q.questionId === link.questionId,
          ) ||
          !session.answers.some(
            (a) =>
              a.answerId === link.answerId && a.questionId === link.questionId,
          )
        )
          throw Error("source mismatch");
        setState({ key, session });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ key, failed: true });
      });
    return () => controller.abort();
  }, [
    accountId,
    csrfToken,
    key,
    link.sessionId,
    link.answerId,
    link.materialVersionId,
    link.setId,
    link.setRevision,
    link.questionId,
    retry,
  ]);
  const current = state?.key === key ? state : undefined;
  const question = current?.session?.source.questions.find(
    (q) => q.questionId === link.questionId,
  );
  const answer = current?.session?.answers.find(
    (a) => a.answerId === link.answerId && a.questionId === link.questionId,
  );
  const sourcePage = question?.sources.find(
    (source) => !source.unit || source.unit === "page",
  )?.page;
  return (
    <section className="review-task-context" aria-label="复习内容">
      <h2>复习题目</h2>
      {question ? (
        <StudyText>{question.prompt}</StudyText>
      ) : (
        <p role="status">
          {current?.failed ? "原题暂时无法读取。" : "正在读取原题…"}
        </p>
      )}
      {current?.failed && (
        <button
          type="button"
          onClick={() => {
            setState(undefined);
            setRetry((value) => value + 1);
          }}
        >
          <ControlIcon icon={RefreshCw} />
          重试读取原题
        </button>
      )}
      {sourcePage && (
        <>
          <button type="button" onClick={() => setPage(sourcePage)}>
            <ControlIcon icon={Eye} />
            查看原资料第 {sourcePage} 页
          </button>
          <p>看过原资料后，请在复测作答条件中标记参考过资料。</p>
        </>
      )}
      {current?.session && (
        <details open>
          <DisclosureSummary>回看原作答与反馈</DisclosureSummary>
          <p>看过后，请在复测作答条件中标记参考过资料。</p>
          {answer?.text?.trim() && (
            <>
              <h3>原作答</h3>
              <StudyText>{answer.text}</StudyText>
            </>
          )}
          {answer?.kind === "dont_know" && <p>原作答选择了不会。</p>}
          {answer?.grade?.feedback && (
            <>
              <h3>已有批改反馈</h3>
              <StudyText>{answer.grade.feedback}</StudyText>
            </>
          )}
          {!answer?.grade && <p>原作答没有可显示的批改反馈。</p>}
        </details>
      )}
      {page !== null && (
        <QuestionSourceViewer
          materialVersionId={link.materialVersionId}
          page={page}
          ownerId={accountId}
          onClose={() => setPage(null)}
        />
      )}
    </section>
  );
}
