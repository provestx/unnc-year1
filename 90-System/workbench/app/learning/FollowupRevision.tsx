"use client";
import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { QuestionSourceViewer } from "./QuestionSourceViewer";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { StudyText } from "../../components/StudyText";
import { ControlIcon } from "../../components/control-icon";
import { createLearningClient } from "../../lib/learning/client";
import type {
  FollowupCandidate,
  GuidedSubmission,
  LearningSession,
} from "../../lib/learning/domain";
import { guidedPriorAnswers } from "../../lib/learning/guided-answers";

export function FollowupHint({
  session,
  hint,
  disabled,
  onLater,
}: {
  session: LearningSession;
  hint?: string;
  disabled: boolean;
  onLater: () => void;
}) {
  const [page, setPage] = useState<number | null>(null);
  const pages = new Set(
    session.source.questions[0].sources
      .filter((source) => !source.unit || source.unit === "page")
      .map((source) => source.page),
  );
  return (
    <section aria-label="暂时不会时的帮助">
      {hint && (
        <details>
          <DisclosureSummary>给我一个提示</DisclosureSummary>
          <p>来自已有反馈，之后的作答记为有提示的练习。</p>
          <StudyText>{hint}</StudyText>
        </details>
      )}
      <div className="followup-actions">
        {[...pages].map((n) => (
          <button
            key={n}
            type="button"
            disabled={disabled}
            onClick={() => setPage(n)}
          >
            看原文 · 第 {n} 页
          </button>
        ))}
        <button type="button" disabled={disabled} onClick={onLater}>
          稍后再试
        </button>
      </div>
      {page !== null && (
        <QuestionSourceViewer
          ownerId={session.ownerId}
          materialVersionId={session.source.selection.materialVersionId}
          page={page}
          onClose={() => setPage(null)}
        />
      )}
    </section>
  );
}

export function FollowupRevision({
  session,
  target,
  base,
  draft,
  disabled,
  onEdit,
}: {
  session: LearningSession;
  target: GuidedSubmission;
  base: GuidedSubmission;
  draft: string;
  disabled: boolean;
  onEdit: (text: string, choice: GuidedSubmission) => void;
}) {
  const supplement = target.mode === "supplement";
  const prior = guidedPriorAnswers(session.answers, target);
  const feedback = prior.at(-1)?.grade;
  const points = feedback?.guidedPoints;
  return (
    <section className="followup-revision" aria-label="本次检查范围">
      <h4>{supplement ? "补充原答" : "完整重答"} · 有提示的练习</h4>
      {supplement ? (
        <>
          {points?.passed.length ? (
            <>
              <strong>已答对</strong>
              <ul>
                {points.passed.map((point, i) => (
                  <li key={i}>
                    <StudyText>{point}</StudyText>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>原反馈未逐项标注已答对的要点，请对照上方点评。</p>
          )}
          <strong>还需补充</strong>
          {points?.missing.length ? (
            <ul>
              {points.missing.map((point, i) => (
                <li key={i}>
                  <StudyText>{point}</StudyText>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              <StudyText>{feedback?.nextPrompt ?? ""}</StudyText>
            </p>
          )}
          <p>
            只写缺少的部分。提交补充即确认与原答没有矛盾，两部分将一起检查。
          </p>
          {prior.map((answer, i) => (
            <blockquote key={answer.answerId}>
              {i ? "上次补充" : "原答"}　{answer.text}
            </blockquote>
          ))}
          <button
            type="button"
            disabled={disabled}
            onClick={() => onEdit(draft, { mode: "full" })}
          >
            改为完整重答
          </button>
        </>
      ) : (
        <>
          <p>
            请完整回答当前小问题的所有要求。只检查输入框中的文字，不沿用旧答案。
          </p>
          <blockquote>{session.guided?.prompt}</blockquote>
          {base.mode === "supplement" && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onEdit(draft, base)}
            >
              改成补充原答
            </button>
          )}
        </>
      )}
    </section>
  );
}

type Round = Awaited<
  ReturnType<ReturnType<typeof createLearningClient>["followupRound"]>
>;
export function FollowupCompletion({
  session,
  accountId,
  csrfToken,
  disabled,
  onOriginal,
  onNext,
  recommendation,
}: {
  session: LearningSession;
  accountId: string;
  csrfToken: string;
  disabled: boolean;
  onOriginal?: () => void;
  onNext: (candidate: FollowupCandidate) => void;
  recommendation?: { candidate: FollowupCandidate; name: string };
}) {
  const basis = session.guided!.basis;
  const source = session.source.selection;
  const [result, setResult] = useState<Round | "failed">();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const client = createLearningClient({
      accountId,
      csrfToken,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    });
    let timer: number | undefined;
    const check = async (attempt: number) => {
      const result = await client
        .followupRound(basis.sessionId, source.materialVersionId)
        .catch(() => null);
      if (controller.signal.aborted) return;
      if (
        result?.completedAnswerIds.includes(basis.answerId) &&
        result.candidates.every(
          (candidate) =>
            candidate.source.setId === source.setId &&
            candidate.source.setRevision === source.setRevision,
        )
      ) {
        setResult(result);
      } else if (attempt < 2) {
        timer = window.setTimeout(
          () => void check(attempt + 1),
          attempt === 0 ? 500 : 1200,
        );
      } else setResult("failed");
    };
    void check(0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    accountId,
    csrfToken,
    basis.answerId,
    basis.sessionId,
    source.materialVersionId,
    source.setId,
    source.setRevision,
    retry,
  ]);
  const round = result && result !== "failed" ? result : null;
  const next = round?.candidates[0];
  const done = round?.completedAnswerIds.length ?? 0;
  const total = done + (round?.candidates.length ?? 0);
  const latest = session.answers.at(-1);
  return (
    <>
      <p role="status">
        <strong>
          {round
            ? next
              ? `本次错题追问已通过 ${done}/${total} 题`
              : `本次错题追问 ${done}/${total} 已完成`
            : "这一小问已通过。"}{" "}
        </strong>
        有提示的练习，原题成绩保留。
      </p>
      {latest?.grade?.feedback && (
        <p>
          <strong>本次修正</strong>　
          <StudyText>{latest.grade.feedback}</StudyText>
        </p>
      )}
      {next && (
        <button
          type="button"
          disabled={disabled || session.readOnly}
          className="followup-primary"
          onClick={() => onNext(next)}
        >
          下一题 · <StudyText>{next.prompt}</StudyText>
          <ControlIcon icon={ArrowRight} />
        </button>
      )}
      {onOriginal ? (
        <button
          type="button"
          disabled={disabled}
          className={next ? undefined : "followup-primary"}
          onClick={onOriginal}
        >
          <ControlIcon icon={ArrowLeft} />
          返回原题
        </button>
      ) : (
        <a href={`/practice/reports/${basis.sessionId}?raid=${basis.answerId}`}>
          返回原题
        </a>
      )}
      {!result && <p>正在核对本轮进度…</p>}
      {result && !round && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setResult(undefined);
            setRetry((n) => n + 1);
          }}
        >
          重新核对本轮进度
        </button>
      )}
      {round && !next && recommendation && (
        <aside className="followup-recommendation">
          <strong>其他资料 · 可选练习 1 题</strong>
          <p>
            <StudyText>{recommendation.candidate.prompt}</StudyText>
          </p>
          <button
            type="button"
            disabled={disabled || session.readOnly}
            onClick={() => onNext(recommendation.candidate)}
          >
            继续练习 · {recommendation.name}
          </button>
        </aside>
      )}
    </>
  );
}
