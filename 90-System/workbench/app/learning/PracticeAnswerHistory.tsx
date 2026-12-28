import { StudyText } from "../../components/StudyText";
import { ControlIcon } from "../../components/control-icon";
import { BookOpen } from "lucide-react";
import { recordedDontKnow } from "../../lib/learning/history-status";
import {
  usableGuidedPrompt,
  type LearningSession,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
function PreviousAnswers({
  answers,
  index,
}: {
  answers: LearningSession["answers"];
  index: number;
}) {
  const earlier = answers
    .slice(0, index)
    .map((answer, i) => ({ answer, i }))
    .filter(({ answer }) => answer.questionId === answers[index].questionId);
  if (!earlier.length) return null;
  return (
    <details className="older-answers">
      <summary>对照同题的旧回答</summary>
      {earlier.map(({ answer, i }) => (
        <blockquote key={answer.answerId}>
          <small>第 {i + 1} 次保存</small>
          <StudyText>
            {answer.kind === "dont_know"
              ? "不会（已保存选择）"
              : answer.text || "未作答"}
          </StudyText>
        </blockquote>
      ))}
    </details>
  );
}

export function PracticeAnswerHistory({
  session,
  locked,
  onFollowup,
}: {
  session: LearningSession;
  locked: boolean;
  onFollowup?: (basis: FollowupBasis) => void;
}) {
  return (
    <section className="learning-answer-history" aria-label="练习反馈">
      <h4>原答与补答记录</h4>
      {!session.answers.length && <p>这轮尚未保存作答。</p>}
      {session.answers.map((saved, index) => (
        <article key={saved.answerId}>
          <PreviousAnswers answers={session.answers} index={index} />
          <h4>
            第 {index + 1} 次保存 · 第{" "}
            {session.source.questions.findIndex(
              (q) => q.questionId === saved.questionId,
            ) + 1}{" "}
            题
          </h4>
          <p className="learning-question">
            <StudyText>
              {session.guided?.prompt ||
                session.source.questions.find(
                  (q) => q.questionId === saved.questionId,
                )?.prompt}
            </StudyText>
          </p>
          <p className="saved-practice-answer">
            <StudyText>
              {recordedDontKnow(saved, !!session.guided)
                ? "不会（已保存选择）"
                : saved.text.trim()
                  ? saved.text
                  : "未作答"}
            </StudyText>
          </p>
          {saved.grade?.formatIssues?.length ? (
            <p>反馈暂无法完整显示，原答已保留。</p>
          ) : saved.grade ? (
            <>
              <p className="learning-grade">
                {
                  {
                    correct: "正确",
                    partial: "部分正确",
                    incorrect: "需要修正",
                  }[saved.grade.verdict]
                }
                。<StudyText>{saved.grade.feedback}</StudyText>
              </p>
              {saved.grade.keyPoints && (
                <ul>
                  {saved.grade.keyPoints.map((point, n) => (
                    <li key={n}>
                      <StudyText>{point}</StudyText>
                    </li>
                  ))}
                </ul>
              )}
              {onFollowup &&
                session.mode !== "drill" &&
                saved.grade.verdict !== "correct" &&
                usableGuidedPrompt(
                  saved.grade.nextPrompt,
                  session.source.questions.find(
                    (q) => q.questionId === saved.questionId,
                  )?.prompt ?? "",
                ) && (
                  <button
                    type="button"
                    disabled={locked || Boolean(session.readOnly)}
                    onClick={() =>
                      onFollowup({
                        sessionId: session.sessionId,
                        answerId: saved.answerId,
                      })
                    }
                  >
                    <ControlIcon icon={BookOpen} />
                    错题追问
                  </button>
                )}
            </>
          ) : (
            <p>
              {recordedDontKnow(saved, !!session.guided)
                ? "已记录暂时不会，没有提交批改。"
                : !saved.text.trim()
                  ? "未作答"
                  : session.job?.validatedGrade?.failures?.some(
                        (item) =>
                          item.answerId === saved.answerId &&
                          item.questionId === saved.questionId,
                      )
                    ? "该题批改未完成，原答案已保留。"
                    : "尚未批改"}
            </p>
          )}
        </article>
      ))}
    </section>
  );
}
