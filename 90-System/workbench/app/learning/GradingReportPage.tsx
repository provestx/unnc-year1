"use client";
import { ReviewSchedule } from "./ReviewSchedule";
import type { Task } from "../../lib/workbench-types";
import { StudyText } from "../../components/StudyText";

import { useEffect, useMemo, useRef, useState } from "react";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  canUsePrivateLearning,
  createLearningClient,
  LearningClientError,
} from "../../lib/learning/client";
import {
  registerResultQuery,
  refreshResultQuery,
  removeResourceResults,
} from "../../lib/device-result-cache";
import { useRetainedState } from "../../hooks/use-retained-state";
import {
  GRADING_REPORT_CACHE_KEY,
  gradingReport,
  rememberGradingReport,
  reportOverview,
  reportAnswer,
  cachedGradingReport,
  type GradingReportCache,
} from "../../lib/learning/report";
import {
  usableGuidedPrompt,
  type Answer,
  type FollowupCandidate,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import "./grading-report.css";
import { reportProgress } from "../../lib/learning/report-progress";

const verdict = { correct: "正确", partial: "部分正确", incorrect: "需要修正" };
export function GradingAnswerFeedback({ answer }: { answer?: Answer }) {
  const grade = answer?.grade;
  return (
    <>
      <section className="report-section report-answer">
        <h4>本人的回答</h4>
        <p>
          <StudyText>
            {answer?.text.trim() ? answer.text : "这道题没有已保存的回答。"}
          </StudyText>
        </p>
      </section>
      <section className="report-section report-feedback">
        <h4>针对回答的点评</h4>
        {grade ? (
          <>
            <strong
              className={`report-verdict report-verdict-${grade.verdict}`}
            >
              {verdict[grade.verdict]}
            </strong>
            <p>
              <StudyText>{grade.feedback}</StudyText>
            </p>
          </>
        ) : (
          <p className="report-unavailable">
            尚无批改反馈，暂不能判断回答是否正确。
          </p>
        )}
      </section>
      <section className="report-section report-missing">
        <h4>遗漏要点</h4>
        {grade?.report?.missingPoints ? (
          grade.report.missingPoints.length ? (
            <ul>
              {grade.report.missingPoints.map((point, i) => (
                <li key={i}>
                  <StudyText>{point}</StudyText>
                </li>
              ))}
            </ul>
          ) : (
            <p>本次批改明确记录：未发现遗漏要点。</p>
          )
        ) : (
          <p className="report-unavailable">
            {grade
              ? "这份反馈未提供独立的遗漏要点，请结合上方点评查看；不能据此认定没有遗漏。"
              : "尚无批改反馈，无法确认遗漏要点。"}
          </p>
        )}
      </section>
      <section className="report-section report-points">
        <h4>这道题的完整要点</h4>
        {grade?.report?.allPoints?.length ? (
          <ul>
            {grade.report.allPoints.map((point, i) => (
              <li key={i}>
                <StudyText>{point}</StudyText>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <p className="report-unavailable">
              这份报告未保存完整要点，暂无法展示。
            </p>
            {grade?.keyPoints?.length ? (
              <>
                <p>以下为旧反馈保存的部分要点，完整性未确认：</p>
                <ul>
                  {grade.keyPoints.map((point, i) => (
                    <li key={i}>
                      <StudyText>{point}</StudyText>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        )}
      </section>
    </>
  );
}
export function GradingReportPage({
  principal,
  csrfToken,
  sessionId,
  operationId,
  answerId,
  onMastery,
  onBack,
  onResume,
  onFollowup,
  tasks,
  onScheduled,
  onTasks,
  onTask,
  onMaterial,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  sessionId: string;
  operationId?: string;
  answerId?: string;
  onMastery?: (materialVersionId: string) => void;
  tasks?: Task[];
  onScheduled?: () => void;
  onTasks?: () => void;
  onTask?: (task: Task) => void;
  onBack: () => void;
  onResume?: () => void;
  onFollowup?: (basis: FollowupBasis) => void;
  onMaterial?: (materialVersionId: string) => void;
}) {
  const [reports, setReports] = useRetainedState<GradingReportCache>(
    GRADING_REPORT_CACHE_KEY,
    {},
  );
  const accountId = principal.kind === "account" ? principal.accountId : "";
  const eligible =
    canUsePrivateLearning(principal) &&
    Boolean(csrfToken) &&
    uuid.safeParse(sessionId).success;
  const cached = useMemo(
    () =>
      eligible ? cachedGradingReport(reports, accountId, sessionId) : null,
    [eligible, reports, accountId, sessionId],
  );
  const [loaded, setLoaded] = useRetainedState<typeof cached>(
    `learning:reports:session:${sessionId}`,
    null,
  );
  const report =
    eligible && loaded?.sessionId === sessionId && loaded.ownerId === accountId
      ? cachedGradingReport({ [sessionId]: loaded }, accountId, sessionId)
      : cached;
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [overviewQuestion, setOverviewQuestion] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [sessionId, operationId]);
  useEffect(() => {
    if (!eligible) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + 120000;
    const key = `learning:reports:session:${sessionId}`;
    const unsubscribe = registerResultQuery(
      accountId,
      key,
      async () => {
        try {
          return gradingReport(
            await createLearningClient({
              accountId,
              csrfToken,
              signal: AbortSignal.timeout(30000),
            }).session(sessionId),
          );
        } catch (failure) {
          if (
            failure instanceof LearningClientError &&
            [
              "AUTH_REQUIRED",
              "FORBIDDEN",
              "NOT_FOUND",
              "SOURCE_UNAVAILABLE",
            ].includes(failure.code)
          )
            removeResourceResults(accountId, sessionId);
          throw failure;
        }
      },
      (value) => {
        setLoaded(value);
        if (value.questions.some((q) => q.answers.some((a) => a.grade)))
          setReports((previous) => rememberGradingReport(previous, value));
      },
    );
    const read = () => {
      void refreshResultQuery<NonNullable<typeof cached>>(accountId, key)
        .then((value) => {
          if (controller.signal.aborted) return;
          if (!value) {
            schedule();
            return;
          }
          setState("ready");
          setError("");
          if (reportProgress(value, operationId, true).active) schedule();
        })
        .catch((failure) => {
          if (controller.signal.aborted) return;
          if (
            failure instanceof LearningClientError &&
            [
              "AUTH_REQUIRED",
              "FORBIDDEN",
              "NOT_FOUND",
              "SOURCE_UNAVAILABLE",
            ].includes(failure.code)
          ) {
            setLoaded(null);
            setReports((previous) =>
              Object.fromEntries(
                Object.entries(previous).filter(([id]) => id !== sessionId),
              ),
            );
            setError("这份报告暂不可访问，请核对登录账号和练习状态。");
          } else setError("报告读取失败，请重试。已缓存内容可能不是最新版本。");
          setState("failed");
        });
    };
    const schedule = () => {
      if (controller.signal.aborted) return;
      if (Date.now() >= deadline) {
        setError("批改仍未确认完成，已暂停自动核对。请重新读取批改状态。");
        setState("failed");
        return;
      }
      timer = setTimeout(() => {
        if (document.visibilityState === "visible") read();
        else schedule();
      }, 3000);
    };
    read();
    return () => {
      controller.abort();
      clearTimeout(timer);
      unsubscribe();
    };
  }, [
    eligible,
    accountId,
    csrfToken,
    sessionId,
    operationId,
    retry,
    setReports,
    setLoaded,
  ]);
  const [followupRead, setFollowupRead] = useState<{
    revision: string;
    state: "ready" | "failed";
    candidates: FollowupCandidate[];
  } | null>(null);
  const [followupRetry, setFollowupRetry] = useState(0);
  const reportRevision = report?.revision;
  const followupAvailable = Boolean(onFollowup);
  useEffect(() => {
    if (!eligible || state !== "ready" || !reportRevision || !followupAvailable)
      return;
    const controller = new AbortController();
    void createLearningClient({
      accountId,
      csrfToken,
      signal: controller.signal,
    })
      .followups()
      .then(
        (candidates) => {
          if (!controller.signal.aborted)
            setFollowupRead({
              revision: reportRevision,
              state: "ready",
              candidates,
            });
        },
        () => {
          if (!controller.signal.aborted)
            setFollowupRead({
              revision: reportRevision,
              state: "failed",
              candidates: [],
            });
        },
      );
    return () => controller.abort();
  }, [
    eligible,
    accountId,
    csrfToken,
    state,
    reportRevision,
    followupAvailable,
    followupRetry,
  ]);
  const progress = reportProgress(report, operationId, state === "ready");
  const processing =
    report?.jobState &&
    ["queued", "running", "validated"].includes(report.jobState);
  const overview = report && reportOverview(report, operationId);
  const followup =
    report &&
    overview &&
    state === "ready" &&
    report.mode !== "drill" &&
    report.mode !== "understanding" &&
    report.state === "active" &&
    !report.readOnly &&
    !processing &&
    (!operationId || report.jobOperationId === operationId)
      ? overview.rows.find(
          ({ question, answer }) =>
            answer?.grade &&
            answer.grade.verdict !== "correct" &&
            usableGuidedPrompt(answer.grade.nextPrompt, question.prompt) &&
            followupRead?.revision === report.revision &&
            followupRead.state === "ready" &&
            followupRead.candidates.some(
              (candidate) =>
                candidate.basis.sessionId === report.sessionId &&
                candidate.basis.answerId === answer.answerId,
            ),
        )
      : undefined;
  return (
    <section
      className="grading-report-page"
      aria-label="批改报告"
      aria-busy={state === "loading"}
    >
      <header className="report-header">
        <button className="report-back" type="button" onClick={onBack}>
          返回
        </button>
        <h2 ref={heading} tabIndex={-1}>
          批改报告
        </h2>
        <p>逐题回看原题、提交时的回答和已保存的批改结果。</p>
      </header>
      {!eligible ? (
        <p role="alert">报告链接无效或当前账号无权读取。</p>
      ) : (
        <>
          <section
            className={`report-status report-status-${progress.phase}`}
            data-report-phase={
              state === "failed" ? "read-failed" : progress.phase
            }
            role={progress.phase === "failed" ? "alert" : "status"}
            aria-live="polite"
            aria-atomic="true"
          >
            <h3>{state === "failed" ? "批改状态读取中断" : progress.title}</h3>
            {progress.active && state !== "failed" && (
              <span className="report-status-motion" aria-hidden="true" />
            )}
            <p>
              {state === "failed"
                ? "当前无法确认最新进度，已保存的回答和反馈仍保留。"
                : progress.detail}
            </p>
            {!progress.active &&
              state !== "failed" &&
              progress.phase !== "complete" && (
                <button
                  type="button"
                  onClick={() => {
                    setState("loading");
                    setRetry((n) => n + 1);
                  }}
                >
                  重新读取批改状态
                </button>
              )}
            {progress.canRetry &&
              onResume &&
              report?.mode === "recall" &&
              report.state === "active" &&
              !report.readOnly && (
                <button type="button" onClick={onResume}>
                  返回作答页核对后重试
                </button>
              )}
          </section>
          {state === "loading" && (
            <p role="status">
              {report
                ? "已显示缓存报告，正在核对最新版本…"
                : "正在读取已保存的报告…"}
            </p>
          )}
          {state === "failed" && (
            <div className="report-read-error" role="alert">
              <p>{error}</p>
              <button
                type="button"
                onClick={() => {
                  setState("loading");
                  setRetry((n) => n + 1);
                }}
              >
                重试读取报告
              </button>
            </div>
          )}
          {report ? (
            <>
              <p className="report-meta">
                共 {report.questions.length} 题 ·{" "}
                {report.mode === "understanding"
                  ? "帮我理解（有讲解辅助）"
                  : report.mode === "drill"
                    ? "精细追问"
                    : "回忆练习"}{" "}
                ·{" "}
                {new Date(report.updatedAt).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  hour12: false,
                })}{" "}
                北京时间{report.state === "archived" ? " · 已归档" : ""}
              </p>
              {overview && (
                <section className="report-overview" aria-label="本轮反馈概览">
                  <h3>
                    本轮已批改 {overview.graded} 题 · 待确认 {overview.pending}{" "}
                    题
                  </h3>
                  <p>
                    以下是当前已返回并保存的结果
                    {state !== "ready" ? "，最新状态尚未核对" : ""}
                    {overview.pending > 0
                      ? "；待确认题目的反馈尚不完整。"
                      : "。"}
                  </p>
                  {overview.gaps.length ? (
                    <ul>
                      {overview.gaps.map((gap, i) => (
                        <li key={i}>
                          <a
                            href={`#report-question-${gap.index}`}
                            onClick={() => setOverviewQuestion(gap.questionId)}
                          >
                            第 {gap.index + 1} 题：
                            <StudyText>{gap.point}</StudyText> · 查看原答和反馈
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>当前已保存的结构化反馈中没有可列出的缺漏。</p>
                  )}
                  {overview.missingUnknown > 0 && (
                    <p>
                      {overview.missingUnknown}{" "}
                      题尚无独立的缺漏字段或反馈；缺失不代表没有缺漏。
                    </p>
                  )}
                  {followup && onFollowup ? (
                    <>
                      <p>
                        下一步：按报告顺序，从第 {followup.index + 1}{" "}
                        题开始补练。这是首道已有可用追问且需要修正的题。
                      </p>
                      <button
                        className="report-action-primary"
                        type="button"
                        onClick={() =>
                          onFollowup({
                            sessionId: report.sessionId,
                            answerId: followup.answer!.answerId,
                          })
                        }
                      >
                        从第 {followup.index + 1} 题开始补练
                      </button>
                    </>
                  ) : (
                    <p>
                      {followupAvailable &&
                      (followupRead?.revision !== report.revision ||
                        followupRead.state !== "ready")
                        ? "补练资格尚未确认，可先回看资料，或重新读取报告核对。"
                        : "当前没有已确认可进入的追问，可先回看本轮资料，再核对原答和反馈。"}
                    </p>
                  )}
                  {followupAvailable &&
                    followupRead?.revision === report.revision &&
                    followupRead.state === "failed" && (
                      <button
                        type="button"
                        onClick={() => {
                          setFollowupRead(null);
                          setFollowupRetry((value) => value + 1);
                        }}
                      >
                        重新核对补练资格
                      </button>
                    )}
                </section>
              )}
              {state === "ready" && report.materialVersionId && onMaterial && (
                <nav className="report-next" aria-label="报告后的下一步">
                  <p>
                    {progress.phase === "complete"
                      ? "批改已完成。可回看本轮资料，或针对下方需要修正的回答继续追问、安排复习。"
                      : "可先回看本轮资料，再回来核对本轮批改状态。"}
                  </p>
                  <button
                    type="button"
                    onClick={() => onMaterial(report.materialVersionId!)}
                  >
                    回看本轮资料
                  </button>
                </nav>
              )}
              {state === "ready" && report.materialVersionId && onMastery && (
                <button
                  type="button"
                  onClick={() => onMastery(report.materialVersionId!)}
                >
                  查看此资料的掌握情况
                </button>
              )}
              {answerId &&
                !report.questions.some((q) =>
                  q.answers.some((a) => a.answerId === answerId),
                ) && (
                  <p role="alert">指定作答未在此报告中找到，请核对原记录。</p>
                )}
              {!report.questions.length && (
                <p role="status">这份记录中没有可展示的题目。</p>
              )}
              {report.questions.map((question, index) => {
                const selectedAnswer =
                  answerId && overviewQuestion !== question.questionId
                    ? question.answers.find((a) => a.answerId === answerId)
                    : undefined;
                const answer = reportAnswer(
                  report,
                  question,
                  operationId,
                  overviewQuestion === question.questionId
                    ? undefined
                    : answerId,
                );
                const earlier = question.answers.filter(
                  (item) => item !== answer && item.grade,
                );
                const newer =
                  answer &&
                  question.answers.at(-1)?.answerId !== answer.answerId;
                return (
                  <article
                    key={question.questionId}
                    className="report-question"
                    id={`report-question-${index}`}
                    tabIndex={-1}
                    ref={(element) => {
                      if (element && selectedAnswer)
                        // Returning from a task restores the report's saved
                        // position, including after a delayed report refresh.
                        if (!window.history.state?.workbenchTaskFocusId)
                          element.scrollIntoView({ block: "start" });
                    }}
                    data-selected-answer={selectedAnswer?.answerId}
                  >
                    <h3 className="report-question-heading">
                      第 {index + 1} 题{selectedAnswer ? " · 所选作答" : ""}
                    </h3>
                    {answer && (
                      <p className="report-meta report-answer-time">
                        作答时间：
                        {new Date(answer.savedAt).toLocaleString("zh-CN", {
                          timeZone: "Asia/Shanghai",
                          hour12: false,
                        })}
                        （北京时间）
                      </p>
                    )}
                    <section className="report-section report-prompt">
                      <h4>原题</h4>
                      <p>
                        <StudyText>{question.prompt}</StudyText>
                      </p>
                    </section>
                    {newer && (
                      <p className="report-unavailable">
                        本题之后还有保存记录；以下展示所选回答及其对应反馈。
                      </p>
                    )}
                    <GradingAnswerFeedback answer={answer} />
                    {onFollowup &&
                      report.mode !== "drill" &&
                      report.mode !== "understanding" &&
                      report.state === "active" &&
                      !report.readOnly &&
                      !processing &&
                      answer?.grade &&
                      answer.grade.verdict !== "correct" &&
                      usableGuidedPrompt(
                        answer.grade.nextPrompt,
                        question.prompt,
                      ) && (
                        <button
                          className="report-action-primary report-question-followup"
                          type="button"
                          onClick={() =>
                            onFollowup({
                              sessionId: report.sessionId,
                              answerId: answer.answerId,
                            })
                          }
                        >
                          针对这题精细追问
                        </button>
                      )}
                    {answer?.grade &&
                      report.mode === "recall" &&
                      !report.readOnly &&
                      report.state === "active" &&
                      !processing &&
                      (!operationId ||
                        report.jobOperationId === operationId) && (
                        <ReviewSchedule
                          key={answer.answerId}
                          sessionId={report.sessionId}
                          answer={answer}
                          csrfToken={csrfToken}
                          tasks={tasks}
                          onScheduled={onScheduled}
                          onTasks={onTasks}
                          onTask={onTask}
                        />
                      )}
                    {earlier.length > 0 && (
                      <details className="report-history" open>
                        <summary>
                          查看本题更早的批改记录（{earlier.length}）
                        </summary>
                        {earlier.map((item, i) => (
                          <div className="report-earlier" key={item.answerId}>
                            <h4>第 {i + 1} 次批改记录</h4>
                            <GradingAnswerFeedback answer={item} />
                          </div>
                        ))}
                      </details>
                    )}
                  </article>
                );
              })}
            </>
          ) : state === "loading" ? (
            <div className="report-skeleton" aria-hidden="true">
              {[
                "原题",
                "本人的回答",
                "针对回答的点评",
                "遗漏要点",
                "这道题的完整要点",
              ].map((label) => (
                <section key={label}>
                  <h4>{label}</h4>
                  <div />
                </section>
              ))}
            </div>
          ) : state === "ready" ? (
            <p role="status">暂无可展示的报告内容。</p>
          ) : null}
        </>
      )}
    </section>
  );
}
