"use client";
import {
  StudioDisclosure,
  StudioMetricBar,
  StudioMetricCell,
  StudioCallout,
  StatusPill,
} from "@/components/ui/studio";
import { DisclosureSummary } from "../../components/disclosure-summary";
import {
  Info,
  ArrowLeft,
  BarChart3,
  BookOpen,
  Eye,
  FolderOpen,
  List,
  ListFilter,
  MessageCircleQuestion,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  ScanSearch,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import { useFirstPracticeEvidence } from "../account/first-practice-state";
import { ListPagination } from "../list-pagination";
import { ReviewSchedule, ReviewOverview } from "./ReviewSchedule";
import type { Task } from "../../lib/workbench-types";
import { StudyText } from "../../components/StudyText";
import { InlinePending } from "../../components/inline-pending";

import { useEffect, useMemo, useRef, useState } from "react";
import { guidedPriorAnswers } from "../../lib/learning/guided-answers";
import { useActionPending } from "../../hooks/use-action-pending";
import { ActionPendingLabel } from "../../components/action-control";
import { actionPendingProps } from "../../lib/action-feedback";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import {
  canUsePrivateLearning,
  createLearningClient,
  LearningClientError,
  LearningIdentityMismatchError,
} from "../../lib/learning/client";
import {
  registerResultQuery,
  refreshResultQuery,
  removeResourceResults,
} from "../../lib/device-result-cache";
import { useRetainedState } from "../../hooks/use-retained-state";
import { QuestionSourceViewer } from "./QuestionSourceViewer";
import {
  formatQuestionSourceList,
  uniqueQuestionSources,
} from "../../lib/learning/question-sources";
import {
  GRADING_REPORT_CACHE_KEY,
  gradingReport,
  rememberGradingReport,
  reportOverview,
  reportAnswer,
  cachedGradingReport,
  type GradingReportCache,
  type GradingReport,
} from "../../lib/learning/report";
import {
  usableGuidedPrompt,
  isGuidedUnknownAnswer,
  type Answer,
  type FollowupCandidate,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import "./grading-report.css";
import { hasConfirmedGrade } from "../../lib/learning/completion";
import { followupStateLabel } from "../../lib/learning/history-status";
import { reportProgress } from "../../lib/learning/report-progress";
import { PracticeArchiveAction } from "./PracticeArchiveAction";
import { usePracticeArchive } from "./practice-archive";

import { unwrapJsonStringLayers } from "../../lib/learning/decode-grade-json";

function formatTechnicalDetail(raw: string): string {
  const unwrapped = unwrapJsonStringLayers(raw, 4);
  try {
    const parsed: unknown = JSON.parse(unwrapped);
    if (typeof parsed === "string") {
      try {
        return JSON.stringify(JSON.parse(parsed), null, 2);
      } catch {
        return parsed;
      }
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    return unwrapped;
  }
}

const verdict = { correct: "正确", partial: "部分正确", incorrect: "需要修正" };
export const displayOverview = reportOverview;

export function GradingAnswerFeedback({
  answer,
  answers,
  gradingIncomplete = false,
  failureRaw,
  guided = false,
}: {
  answer?: Answer;
  answers?: readonly Answer[];
  gradingIncomplete?: boolean;
  failureRaw?: { formatRaw?: string; formatTruncated?: boolean };
  guided?: boolean;
}) {
  const dontKnow =
    answer?.kind === "dont_know" || (guided && isGuidedUnknownAnswer(answer));
  const unanswered = !dontKnow && !answer?.text.trim();
  const issues = answer?.grade?.formatIssues;
  const malformed = Boolean(failureRaw?.formatRaw || issues?.length);
  const grade =
    dontKnow || unanswered || malformed || gradingIncomplete
      ? null
      : answer?.grade;
  return (
    <>
      <section className="report-section report-answer">
        <h4>
          本人的回答
          {answer?.guidedSubmission?.mode === "supplement"
            ? " · 补充原答（与前文一起检查）"
            : answer?.guidedSubmission
              ? " · 完整作答"
              : ""}
        </h4>
        {answer && (
          <p className="report-meta">
            {guided || answer.condition === "hinted"
              ? grade?.verdict === "correct"
                ? "在讲解帮助下答对 · 辅助练习"
                : "辅助练习"
              : answer.condition === "independent"
                ? "独立练习"
                : "作答方式未记录"}
          </p>
        )}
        {answers && answer?.guidedSubmission?.mode === "supplement" && (
          <>
            {guidedPriorAnswers(answers, answer.guidedSubmission).map(
              (prior, index) => (
                <p key={prior.answerId} style={{ whiteSpace: "pre-wrap" }}>
                  <strong>{index ? "此前补充" : "原答"}</strong>　{prior.text}
                </p>
              ),
            )}
            <strong>本次补充</strong>
          </>
        )}
        <p>
          <StudyText>
            {dontKnow
              ? "不会（已保存选择）"
              : answer?.text.trim()
                ? answer.text
                : "未作答"}
          </StudyText>
        </p>
      </section>
      <section className="report-section report-feedback">
        <h4>{dontKnow ? "本题状态" : "针对回答的点评"}</h4>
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
            {dontKnow
              ? "已记录为暂时不会。可以查看资料后再试。"
              : unanswered
                ? "未作答，本题没有提交批改。"
                : malformed
                  ? "反馈格式异常，成绩待核对。"
                  : gradingIncomplete
                    ? "该题批改未完成，原答案已保留。"
                    : "尚无有效批改反馈。"}
          </p>
        )}
      </section>
      {malformed ? (
        <section className="report-section report-raw-format">
          <h4>批改结果暂无法完整显示</h4>
          <div>
            <p>你的作答已保留，请返回作答页核对批改状态。</p>
            <StudioDisclosure
              summary={
                <>
                  <ControlIcon icon={Info} />
                  技术详情
                </>
              }
              className="report-tech-details"
            >
              {failureRaw?.formatRaw && (
                <>
                  <pre>{formatTechnicalDetail(failureRaw.formatRaw)}</pre>
                  {failureRaw.formatTruncated && <p>内容过长，已截断显示。</p>}
                </>
              )}
              {issues?.map((issue, index) => (
                <div key={index}>
                  <p>{issue.field}</p>
                  <pre>{formatTechnicalDetail(issue.raw)}</pre>
                  {issue.truncated && <p>内容过长，已截断显示。</p>}
                </div>
              ))}
            </StudioDisclosure>
          </div>
        </section>
      ) : null}
      {grade &&
        !guided &&
        (grade.report?.missingPoints ||
          grade.report?.missingPointsIncomplete) && (
          <section className="report-section report-missing">
            <h4>遗漏要点</h4>
            {grade.report?.missingPoints == null ? (
              <p className="report-unavailable">
                {grade.report?.missingPointsIncomplete
                  ? "部分遗漏要点格式无法读取。"
                  : "本次反馈未提供可用的遗漏要点。"}
              </p>
            ) : grade.report.missingPoints.length ? (
              <ul>
                {grade.report.missingPoints.map((point, i) => (
                  <li key={i}>
                    <StudyText>{point}</StudyText>
                  </li>
                ))}
              </ul>
            ) : (
              <p>本次批改明确记录：未发现遗漏要点。</p>
            )}
            {grade.report?.missingPointsIncomplete &&
            grade.report.missingPoints?.length ? (
              <p>部分遗漏要点格式无法读取，以上内容不一定完整。</p>
            ) : null}
          </section>
        )}
      {grade && (
        <section className="report-section report-points">
          <h4>
            {guided
              ? "当前小问题要点"
              : grade.report?.allPointsIncomplete
                ? "这道题可读取的要点"
                : "这道题的完整要点"}
          </h4>
          {grade.report?.allPoints?.length ? (
            <ul>
              {grade.report.allPoints.map((point, i) => (
                <li key={i}>
                  <StudyText>{point}</StudyText>
                </li>
              ))}
            </ul>
          ) : grade.keyPoints?.length ? (
            <>
              <p>
                {guided
                  ? "以下是本次小问题的要点："
                  : "以下为旧反馈保存的部分要点，完整性未确认："}
              </p>
              <ul>
                {grade.keyPoints.slice(0, 3).map((point, i) => (
                  <li key={i}>
                    <StudyText>{point}</StudyText>
                  </li>
                ))}
              </ul>
              {grade.keyPoints.length > 3 && (
                <details>
                  <DisclosureSummary>更多补充要点</DisclosureSummary>
                  {grade.keyPoints.slice(3).map((text, i) => (
                    <p key={i}>{text}</p>
                  ))}
                </details>
              )}
            </>
          ) : (
            <p className="report-unavailable">
              {grade.report?.allPointsIncomplete || grade.keyPointsIncomplete
                ? "部分要点格式无法读取。"
                : "本次反馈未提供可用的完整要点。"}
            </p>
          )}
          {(grade.report?.allPointsIncomplete &&
            grade.report.allPoints?.length) ||
          (grade.keyPointsIncomplete && grade.keyPoints?.length) ? (
            <p>部分要点格式无法读取，以上内容不一定完整。</p>
          ) : null}
        </section>
      )}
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
  backLabel = "返回练习记录",
  onDeleted,
  onResume,
  onFollowup,
  tasks,
  onScheduled,
  onTasks,
  onTask,
  onMaterial,
  onPractice,
  onToday,
  onReturnReviewSource,
  onNextReview,
  onLater,
}: {
  principal: TrustedPrincipal;
  csrfToken: string;
  sessionId: string;
  operationId?: string;
  answerId?: string;
  onMastery?: (materialVersionId: string) => void;
  tasks?: Task[];
  onScheduled?: () => void;
  onNextReview?: (basis: FollowupBasis) => void;
  onLater?: () => void;
  onTasks?: () => void;
  onTask?: (task: Task) => void;
  onBack: () => void;
  onReturnReviewSource?: { label: string; onReturn: () => void };
  backLabel?: string;
  onDeleted?: () => void;
  onResume?: (mode: "recall" | "drill") => void;
  onFollowup?: (basis: FollowupBasis) => void;
  onMaterial?: (materialVersionId: string) => void;
  onPractice?: (materialVersionId: string) => void;
  onToday?: (target: {
    date: string;
    sessionId: string;
    answerId: string;
  }) => void;
}) {
  const [sourcePage, setSourcePage] = useState<{
    sessionId: string;
    page: number;
  } | null>(null);
  const [reports, setReports] = useRetainedState<GradingReportCache>(
    GRADING_REPORT_CACHE_KEY,
    {},
  );
  const accountId = principal.kind === "account" ? principal.accountId : "";
  const nextRound = useActionPending();
  const archives = usePracticeArchive(accountId, csrfToken);
  const archive = archives.items.get(sessionId);
  const archiveReport = (reviews: Task[]) => {
    if (!report) return;
    void archives
      .start(
        sessionId,
        report.revision,
        {
          sessionId,
          revision: report.revision,
          state: report.state,
          mode: report.mode,
          createdAt: report.updatedAt,
          updatedAt: report.updatedAt,
        },
        undefined,
        report.materialVersionId,
        reviews,
        onScheduled,
      )
      .then(() => {
        if (
          reportMounted.current &&
          !archives.items.get(sessionId)?.reviewNotice &&
          archives.items.get(sessionId)?.phase === "complete"
        )
          (onDeleted ?? onBack)();
      });
  };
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
  // Validation reconstructs every question and grade. Reuse that projection
  // on local UI updates, still validating each new account/session snapshot.
  const currentReport = useMemo(() => {
    if (eligible && archive?.phase === "complete" && archive.session)
      return gradingReport(archive.session);
    if (
      eligible &&
      loaded?.sessionId === sessionId &&
      loaded.ownerId === accountId
    )
      return cachedGradingReport({ [sessionId]: loaded }, accountId, sessionId);
    return cached;
  }, [eligible, archive, loaded, sessionId, accountId, cached]);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [historical, setHistorical] = useState<{
    key: string;
    report: NonNullable<typeof cached>;
  } | null>(null);
  const [historicalRead, setHistoricalRead] = useState<{
    key: string;
    phase: "loading" | "not-found" | "failed" | "ready";
  } | null>(null);
  const [historicalRetry, setHistoricalRetry] = useState(0);
  const historicalKey = JSON.stringify([
    accountId,
    sessionId,
    operationId ?? "",
  ]);
  const historicalMode = Boolean(
    eligible &&
    !archive &&
    operationId &&
    currentReport &&
    currentReport.jobOperationId !== operationId &&
    historical?.key === historicalKey,
  );
  const report = historicalMode ? historical!.report : currentReport;
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [overviewQuestion, setOverviewQuestion] = useState<string | null>(null);
  const [manualPlans, setManualPlans] = useRetainedState<
    Record<string, boolean>
  >(`ui:review-manual:${sessionId}`, {});
  const [planRevision, refreshPlan] = useState(0);
  const reviewRevision = `${report?.revision}:${planRevision}:${retry}`;
  const viewKey = `ui:report:${sessionId}:${operationId ?? ""}:${answerId ?? ""}`;
  const [needsReviewOnly, setNeedsReviewOnly] = useRetainedState(
    viewKey + ":filter",
    false,
  );
  const [requestedPage, setRequestedPage] = useRetainedState<number | null>(
    viewKey + ":page",
    null,
  );
  const historicalRequestKey = JSON.stringify([
    historicalKey,
    csrfToken,
    eligible,
    state,
    currentReport?.revision,
    currentReport?.jobOperationId,
    archive?.phase,
  ]);
  const [previousHistoricalRequest, setPreviousHistoricalRequest] =
    useState(historicalRequestKey);
  if (previousHistoricalRequest !== historicalRequestKey) {
    setPreviousHistoricalRequest(historicalRequestKey);
    setHistorical(null);
    setHistoricalRead(null);
  }
  useEffect(() => {
    if (
      !eligible ||
      state !== "ready" ||
      !currentReport ||
      !operationId ||
      !uuid.safeParse(operationId).success ||
      currentReport.jobOperationId === operationId ||
      archive
    )
      return;
    const controller = new AbortController();
    void createLearningClient({
      accountId,
      csrfToken,
      signal: controller.signal,
    })
      .originalGrade(sessionId, operationId)
      .then((session) => {
        if (!controller.signal.aborted) {
          setHistorical(
            session
              ? { key: historicalKey, report: gradingReport(session) }
              : null,
          );
          setHistoricalRead({
            key: historicalKey,
            phase: session ? "ready" : "not-found",
          });
        }
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        setHistorical(null);
        setHistoricalRead({ key: historicalKey, phase: "failed" });
        if (
          failure instanceof LearningIdentityMismatchError ||
          (failure instanceof LearningClientError &&
            ["AUTH_REQUIRED", "FORBIDDEN", "SOURCE_UNAVAILABLE"].includes(
              failure.code,
            ))
        ) {
          removeResourceResults(accountId, sessionId);
          setLoaded(null);
          setReports((previous) =>
            Object.fromEntries(
              Object.entries(previous).filter(([id]) => id !== sessionId),
            ),
          );
          setState("failed");
          setError("这份报告暂不可访问，请核对登录账号和练习状态。");
        }
      });
    return () => controller.abort();
  }, [
    eligible,
    state,
    accountId,
    csrfToken,
    sessionId,
    operationId,
    currentReport?.revision,
    currentReport?.jobOperationId,
    archive?.phase,
    historicalKey,
    historicalRetry,
    setLoaded,
    setReports,
  ]);
  const heading = useRef<HTMLHeadingElement>(null);
  const masteryLink = useRef<HTMLButtonElement>(null);
  const [masteryEntry, rememberMasteryEntry] = useRetainedState<number | null>(
    `learning:mastery-return:${sessionId}:${operationId ?? ""}`,
    null,
  );
  // Only consume a marker inherited on entry, never the one we just set when
  // leaving. The router restores the scroll position independently.
  const masteryReturn = useRef(masteryEntry);
  const reportMounted = useRef(false);
  useEffect(() => {
    reportMounted.current = true;
    return () => {
      reportMounted.current = false;
    };
  }, []);
  const positionedAnswer = useRef("");
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [sessionId, operationId]);
  useEffect(() => {
    if (masteryReturn.current === null || !masteryLink.current) return;
    const entry = masteryReturn.current;
    masteryReturn.current = null;
    rememberMasteryEntry(null);
    if (
      window.history.state?.workbenchIndex === entry &&
      document.activeElement === heading.current
    )
      masteryLink.current.focus({ preventScroll: true });
  }, [state, report?.materialVersionId, rememberMasteryEntry]);
  useEffect(() => {
    if (!eligible) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Cover the bounded 75s authorization + 90s provider windows and readback.
    let deadline = Date.now() + 180000;
    let awaitingResult = false,
      reading = false;
    let uncertainDelay = 3000;
    const key = `learning:reports:session:${sessionId}`;
    const unsubscribe = registerResultQuery(
      accountId,
      key,
      async () => {
        // Definitive rejection is handled after this read settles; invalidating
        // here would supersede this same read and retry a denial.
        const completed = archives.completed();
        const current = await createLearningClient({
          accountId,
          csrfToken,
          signal: AbortSignal.timeout(30000),
        }).session(sessionId);
        if (!controller.signal.aborted)
          archives.acceptHistory([current], completed);
        return gradingReport(current);
      },
      (value) => {
        setLoaded(value);
        if (value.questions.some((q) => q.answers.some((a) => a.grade)))
          setReports((previous) => rememberGradingReport(previous, value));
      },
    );
    const read = () => {
      if (controller.signal.aborted || reading) return;
      reading = true;
      void refreshResultQuery<NonNullable<typeof cached>>(accountId, key)
        .then((value) => {
          if (controller.signal.aborted) return;
          if (!value) {
            schedule();
            return;
          }
          setState("ready");
          setError("");
          const next = reportProgress(value, operationId, true);
          awaitingResult =
            next.active ||
            (next.phase === "uncertain" && value.jobState === "unknown");
          if (next.active) schedule();
          else if (
            next.phase === "uncertain" &&
            value.jobState === "unknown" &&
            Date.now() < deadline
          ) {
            schedule(uncertainDelay);
            uncertainDelay = Math.min(30000, uncertainDelay * 2);
          }
        })
        .catch((failure) => {
          if (controller.signal.aborted) return;
          if (
            failure instanceof LearningIdentityMismatchError ||
            (failure instanceof LearningClientError &&
              [
                "AUTH_REQUIRED",
                "FORBIDDEN",
                "NOT_FOUND",
                "SOURCE_UNAVAILABLE",
              ].includes(failure.code))
          ) {
            awaitingResult = false;
            removeResourceResults(accountId, sessionId);
            if (archives.items.get(sessionId)?.phase === "complete")
              archives.forget(sessionId);
            setLoaded(null);
            setReports((previous) =>
              Object.fromEntries(
                Object.entries(previous).filter(([id]) => id !== sessionId),
              ),
            );
            setError("这份报告暂不可访问，请核对登录账号和练习状态。");
          } else setError("报告读取失败，请重试。已缓存内容可能不是最新版本。");
          setState("failed");
        })
        .finally(() => {
          reading = false;
        });
    };
    const schedule = (delay = 3000) => {
      if (controller.signal.aborted) return;
      if (Date.now() >= deadline) {
        setError("系统暂未取得反馈，答案已保存。下次打开记录时会自动更新。");
        setState("failed");
        return;
      }
      timer = setTimeout(() => {
        if (document.visibilityState === "visible") read();
        else if (Date.now() < deadline) schedule(delay);
      }, delay);
    };
    const resume = () => {
      if (!awaitingResult || reading || document.hidden || !navigator.onLine)
        return;
      clearTimeout(timer);
      deadline = Date.now() + 180000;
      uncertainDelay = 3000;
      read();
    };
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    read();
    return () => {
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
      controller.abort();
      clearTimeout(timer);
      unsubscribe();
    };
  }, [
    eligible,
    archives,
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
    passedAnswerIds: string[];
  } | null>(null);
  const [followupRetry, setFollowupRetry] = useState(0);
  const reportRevision = report?.revision;
  const reportMaterialVersionId = report?.materialVersionId;
  const followupAvailable = Boolean(onFollowup && report?.mode === "recall");
  useEffect(() => {
    if (!eligible || state !== "ready" || !reportRevision || !followupAvailable)
      return;
    const controller = new AbortController();
    void createLearningClient({
      accountId,
      csrfToken,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    })
      .followupRound(sessionId, reportMaterialVersionId)
      .then(
        ({ candidates, passedAnswerIds }) => {
          if (!controller.signal.aborted)
            setFollowupRead({
              revision: reportRevision,
              state: "ready",
              candidates,
              passedAnswerIds,
            });
        },
        () => {
          if (!controller.signal.aborted)
            setFollowupRead({
              revision: reportRevision,
              state: "failed",
              candidates: [],
              passedAnswerIds: [],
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
    reportMaterialVersionId,
    sessionId,
    followupAvailable,
    followupRetry,
  ]);
  const overview = report && displayOverview(report, operationId);
  const reported = reportProgress(report, operationId, state === "ready");
  const progress =
    (reported.phase === "complete" || reported.phase === "partial") &&
    overview?.rows.some(({ answer }) => answer?.grade?.formatIssues?.length)
      ? {
          ...reported,
          phase: "partial",
          title: "部分反馈格式异常",
          detail: "异常题目保留原答，暂不计入已批改题数。请展开题目核对详情。",
        }
      : reported;
  const currentAnswersGraded = Boolean(
    report?.questions.length &&
    report.questions.every((q) => hasConfirmedGrade(q.answers.at(-1))),
  );
  const processing =
    report?.jobState &&
    ["queued", "running", "validated"].includes(report.jobState);

  const failedFor = (answer: Answer | undefined) =>
    Boolean(
      answer?.grade?.formatIssues?.length ||
      (answer &&
        report?.failures?.some(
          (item) =>
            item.answerId === answer.answerId &&
            item.questionId === answer.questionId,
        )),
    );
  const visibleQuestions =
    report?.questions.flatMap((question, index) => {
      const selectedId =
        overviewQuestion === question.questionId ? undefined : answerId;
      const selectedAnswer = selectedId
        ? question.answers.find((a) => a.answerId === selectedId)
        : undefined;
      const answer = reportAnswer(report, question, operationId, selectedId);
      const confirmedCorrect =
        !failedFor(answer) && answer?.grade?.verdict === "correct";
      const guidedPassed =
        report.mode === "drill" &&
        report.jobState === "complete" &&
        report.jobDelivery === "returned" &&
        question.answers.at(-1)?.answerId === answer?.answerId;
      if (
        needsReviewOnly &&
        confirmedCorrect &&
        (guidedPassed || answer.grade?.report?.missingPoints?.length === 0) &&
        answer.answerId !== answerId
      )
        return [];
      return [{ question, index, answer, selectedAnswer, confirmedCorrect }];
    }) ?? [];
  const pageSize = 3;
  const targetIndex = visibleQuestions.findIndex((row) => row.selectedAnswer);
  const questionPage = Math.min(
    Math.max(1, Math.ceil(visibleQuestions.length / pageSize)),
    requestedPage ?? Math.floor(Math.max(0, targetIndex) / pageSize) + 1,
  );
  const pageStart = (questionPage - 1) * pageSize;
  const pageRows = visibleQuestions.slice(pageStart, pageStart + pageSize);
  function goToQuestion(position: number, planId?: string) {
    const index = visibleQuestions[position]?.index;
    if (index === undefined) return;
    setRequestedPage(Math.floor(position / pageSize) + 1);
    requestAnimationFrame(() => {
      const node =
        (planId && document.getElementById("plan-" + planId)) ||
        document.getElementById("report-question-" + index);
      node?.focus({ preventScroll: true });
      node?.scrollIntoView({ block: "start" });
    });
  }
  const responseCounts = overview && {
    dontKnow: overview.rows.filter(({ answer }) => answer?.kind === "dont_know")
      .length,
    unanswered: overview.rows.filter(
      ({ answer }) => answer?.kind !== "dont_know" && !answer?.text.trim(),
    ).length,
    incorrect: overview.rows.filter(
      ({ answer }) =>
        hasConfirmedGrade(answer) && answer?.grade?.verdict === "incorrect",
    ).length,
    failed: overview.rows.filter(({ answer }) => failedFor(answer)).length,
    pending: overview.rows.filter(
      ({ answer }) =>
        answer?.kind !== "dont_know" &&
        answer?.text.trim() &&
        !answer.grade &&
        !failedFor(answer),
    ).length,
  };
  const choiceOnly = Boolean(
    state === "ready" &&
    report &&
    (!report.jobState || (report.mode === "drill" && !operationId)) &&
    responseCounts?.dontKnow &&
    !overview?.graded &&
    !responseCounts.pending &&
    !responseCounts.failed,
  );
  const recorded = Boolean(
    state === "ready" &&
    report?.mode === "recall" &&
    !report.readOnly &&
    report.state === "active" &&
    responseCounts?.dontKnow &&
    !responseCounts.failed &&
    !responseCounts.pending &&
    !responseCounts.unanswered &&
    (progress.phase === "partial" || choiceOnly) &&
    (!operationId || report.jobOperationId === operationId) &&
    !report.formatUnmatched &&
    !report.failures?.length &&
    (!report.jobState || report.jobState === "complete") &&
    overview?.rows.every(
      ({ question, answer }) =>
        answer &&
        question.answers.at(-1)?.answerId === answer.answerId &&
        (answer.kind === "dont_know" || hasConfirmedGrade(answer)),
    ),
  );
  useFirstPracticeEvidence(accountId, "report", {
    sessionId,
    materialId: report?.materialVersionId ?? "",
    ready: state === "ready",
    phase: progress.phase,
    hasSubmission: Boolean(
      report?.jobState ||
      report?.questions.some((q) => q.answers.some((a) => a.grade)),
    ),
    nonTextOnly: Boolean(
      report?.questions.length &&
      report.questions.every((q) => {
        const latest = q.answers.at(-1);
        return !latest || latest.kind === "dont_know" || !latest.text.trim();
      }),
    ),
    allRecorded: recorded,
    latestGraded: currentAnswersGraded,
  });
  const canStartFollowup = (
    question: { prompt: string },
    answer: Answer | undefined,
  ) =>
    Boolean(
      onFollowup &&
      report &&
      state === "ready" &&
      report.mode !== "drill" &&
      report.mode !== "understanding" &&
      report.state === "active" &&
      !report.readOnly &&
      !processing &&
      (!operationId || report.jobOperationId === operationId) &&
      answer?.grade &&
      !failedFor(answer) &&
      answer.grade.verdict !== "correct" &&
      usableGuidedPrompt(answer.grade.nextPrompt, question.prompt) &&
      followupRead?.revision === report.revision &&
      followupRead.state === "ready" &&
      followupRead.candidates.some(
        (candidate) =>
          candidate.basis.sessionId === report.sessionId &&
          candidate.basis.answerId === answer.answerId,
      ),
    );
  const followup = overview?.rows.find(({ question, answer }) =>
    canStartFollowup(question, answer),
  );
  const guidedNeedsCorrection = Boolean(
    report?.mode === "drill" &&
    report.jobState === "complete" &&
    report.jobDelivery === "returned" &&
    (!operationId || report.jobOperationId === operationId) &&
    report.questions.length === 1 &&
    !failedFor(report.questions[0].answers.at(-1)) &&
    report.questions[0].answers.at(-1)?.grade &&
    report.questions[0].answers.at(-1)?.grade?.verdict !== "correct",
  );
  const canContinueCurrent = Boolean(
    onResume &&
    report &&
    report.state === "active" &&
    !report.readOnly &&
    !processing &&
    ((report.mode === "recall" && !currentAnswersGraded) ||
      guidedNeedsCorrection ||
      (report.mode === "drill" && !currentAnswersGraded)),
  );
  const canStartNextRound = Boolean(
    onPractice &&
    report?.materialVersionId &&
    report.state === "active" &&
    !report.readOnly &&
    !processing &&
    progress.phase === "complete" &&
    currentAnswersGraded,
  );

  return (
    <section
      className="grading-report-page"
      data-recorded={recorded || undefined}
      aria-label="批改报告"
      aria-busy={state === "loading"}
    >
      <header className="report-header">
        <button className="report-back" type="button" onClick={onBack}>
          <ControlIcon icon={ArrowLeft} />
          {backLabel}
        </button>
        {onReturnReviewSource && (
          <button type="button" onClick={onReturnReviewSource.onReturn}>
            <ControlIcon icon={ArrowLeft} />
            {onReturnReviewSource.label}
          </button>
        )}
        <h2 ref={heading} tabIndex={-1}>
          批改报告
        </h2>
        {pageRows.length > 0 && (
          <button
            className="report-jump"
            type="button"
            onClick={() => goToQuestion(pageStart)}
          >
            查看第 {pageRows[0].index + 1} 题 ↓
          </button>
        )}
        <StudioDisclosure
          className="studio-flow-provenance"
          summary={
            <>
              <ControlIcon icon={Info} />
              关于批改依据
            </>
          }
        >
          <p>
            每题都可回看提交的回答和批改结果。来源页指向出题资料，方便对照，反馈可能采用不同表述。
          </p>
          {report?.sourceKind === "ocr" && (
            <p>这组题目来自 AI 识别的页面文字。如有疑问，可打开原页对照。</p>
          )}
        </StudioDisclosure>
        {report &&
          !historicalMode &&
          (!operationId || report.jobOperationId === operationId) &&
          (report.state === "active" ||
            archive?.phase === "failed" ||
            archive?.phase === "conflict") &&
          archive?.phase !== "complete" &&
          (archive?.queue.hasPending || archive?.phase === "conflict" ? (
            <button
              type="button"
              disabled={archive.phase === "pending"}
              onClick={() => archiveReport([])}
            >
              核对移入结果
            </button>
          ) : (
            <PracticeArchiveAction
              disabled={archive?.phase === "pending" || state !== "ready"}
              sessionId={sessionId}
              principal={principal}
              tasks={tasks}
              materialVersionId={report.materialVersionId}
              readOnly={report.readOnly}
              onConfirm={archiveReport}
            />
          ))}
        {archive?.reviewNotice && <p role="alert">{archive.reviewNotice}</p>}
        {archive?.message && <p role="alert">{archive.message}</p>}
        {archive?.phase === "complete" && (
          <p role="status">此记录已移入回收站。</p>
        )}
        {eligible &&
          state === "ready" &&
          currentReport &&
          operationId &&
          uuid.safeParse(operationId).success &&
          currentReport.jobOperationId !== operationId &&
          !archive &&
          !historicalMode && (
            <div role="status" aria-live="polite">
              <p>
                {historicalRead?.key !== historicalKey ||
                historicalRead.phase === "loading"
                  ? "正在读取本次提交的历史报告…"
                  : historicalRead.phase === "not-found"
                    ? "未找到本次提交的历史报告，当前显示的是另一轮批改状态。"
                    : "历史报告暂时读取失败，当前显示的是另一轮批改状态。"}
              </p>
              {historicalRead?.key === historicalKey &&
                (historicalRead.phase === "not-found" ||
                  historicalRead.phase === "failed") && (
                  <button
                    type="button"
                    onClick={() => {
                      setHistoricalRead({
                        key: historicalKey,
                        phase: "loading",
                      });
                      setHistoricalRetry((n) => n + 1);
                    }}
                  >
                    <ControlIcon icon={RefreshCw} />
                    重试读取历史报告
                  </button>
                )}
            </div>
          )}
        {historicalMode && (
          <p role="status">
            这是本次提交的历史报告，仅供查看。
            {currentReport?.state === "archived"
              ? "当前练习已移入回收站。"
              : currentReport?.readOnly
                ? "当前资料资格待核对。"
                : "当前练习可能已有后续更新。"}
          </p>
        )}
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
            <div className="report-status-grid">
              <div className="report-status-main">
                <div className="report-status-heading">
                  <h3>
                    {state === "failed"
                      ? "批改状态读取中断"
                      : recorded && !choiceOnly
                        ? "本轮作答已记录"
                        : choiceOnly
                          ? "本轮选择已保存"
                          : progress.title}
                  </h3>
                  {progress.active && state !== "failed" && (
                    <span className="report-status-motion" aria-hidden="true" />
                  )}
                </div>
                {overview && (
                  <p className="report-summary-count">
                    {recorded
                      ? "已记录 " +
                        report!.questions.length +
                        "/" +
                        report!.questions.length +
                        " 题 · " +
                        (choiceOnly
                          ? "本轮没有提交 AI 批改"
                          : "已批改 " + overview.graded + " 题")
                      : choiceOnly
                        ? "本轮没有提交 AI 批改"
                        : `已批改 ${overview.graded} / ${report!.questions.length} 题`}
                    {recorded &&
                      overview.graded > 0 &&
                      " · 答对 " +
                        overview.rows.filter(
                          ({ answer }) => answer?.grade?.verdict === "correct",
                        ).length +
                        " 题"}
                    {recorded &&
                      overview.rows.some(
                        ({ answer }) => answer?.grade?.verdict === "partial",
                      ) &&
                      " · 有遗漏 " +
                        overview.rows.filter(
                          ({ answer }) => answer?.grade?.verdict === "partial",
                        ).length +
                        " 题"}
                    {report?.followupState &&
                      report.state === "active" &&
                      " · " + followupStateLabel(report.followupState)}
                    {responseCounts?.incorrect
                      ? " · 答错 " + responseCounts.incorrect + " 题"
                      : ""}
                    {responseCounts?.failed
                      ? ` · 批改未完成 ${responseCounts.failed} 题`
                      : ""}
                    {responseCounts?.dontKnow
                      ? ` · 不会 ${responseCounts.dontKnow} 题`
                      : ""}
                    {responseCounts?.unanswered
                      ? ` · 未作答 ${responseCounts.unanswered} 题`
                      : ""}
                    {responseCounts?.pending
                      ? ` · 待批改 ${responseCounts.pending} 题`
                      : ""}
                    {report!.state === "archived" ? " · 已移入回收站" : ""}
                  </p>
                )}
                {state === "ready" &&
                  report?.mode === "drill" &&
                  onResume &&
                  report.state === "active" &&
                  !report.readOnly &&
                  (progress.phase === "uncertain" ||
                    progress.phase === "failed" ||
                    progress.phase === "cancelled") && (
                    <button
                      type="button"
                      className="report-action-primary"
                      onClick={() => onResume("drill")}
                    >
                      <ControlIcon icon={ScanSearch} />
                      查看这道错题的检查进度
                    </button>
                  )}
                {!choiceOnly &&
                  !recorded &&
                  (state === "failed" || progress.phase !== "complete") && (
                    <p className="report-status-detail">
                      {state === "failed"
                        ? "当前无法确认最新进度，已保存的回答和反馈仍保留。"
                        : progress.detail}
                    </p>
                  )}
                {state === "loading" && (
                  <p className="report-status-detail">
                    {report
                      ? "已显示缓存报告，正在核对最新版本…"
                      : "正在读取已保存的报告…"}
                  </p>
                )}
                {state === "failed" && (
                  <StudioCallout
                    tone="warning"
                    className="report-read-error"
                    role="alert"
                  >
                    <p>{error}</p>
                    <button
                      type="button"
                      data-first-practice="report-read-retry"
                      onClick={() => {
                        setState("loading");
                        setRetry((n) => n + 1);
                      }}
                    >
                      <ControlIcon icon={RefreshCw} />
                      重试读取报告
                    </button>
                  </StudioCallout>
                )}
                {report &&
                  ["uncertain", "failed", "cancelled"].includes(
                    progress.phase,
                  ) && (
                    <div>
                      <details className="report-session-reference">
                        <summary>练习编号</summary>
                        <code>{sessionId}</code>
                      </details>
                      <div className="report-summary-actions">
                        {onResume &&
                          report.mode === "recall" &&
                          report.state === "active" &&
                          !report.readOnly && (
                            <button
                              type="button"
                              className="report-action-primary"
                              onClick={() => onResume("recall")}
                            >
                              <ControlIcon icon={Pencil} />
                              返回本轮作答
                            </button>
                          )}
                        {report.materialVersionId && onMaterial && (
                          <button
                            type="button"
                            className={
                              !onResume ||
                              report.mode !== "recall" ||
                              report.state !== "active" ||
                              report.readOnly
                                ? "report-action-primary"
                                : undefined
                            }
                            onClick={() =>
                              onMaterial(report.materialVersionId!)
                            }
                          >
                            <ControlIcon icon={FolderOpen} />
                            返回原资料
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                {(state === "ready" &&
                  report &&
                  ["complete", "incomplete", "partial"].includes(
                    progress.phase,
                  )) ||
                (!progress.active &&
                  state !== "failed" &&
                  progress.phase !== "complete") ||
                (progress.canRetry &&
                  onResume &&
                  report?.mode === "recall" &&
                  report.state === "active" &&
                  !report.readOnly) ? (
                  <div className="report-summary-actions">
                    {state === "ready" &&
                      report &&
                      ["complete", "incomplete", "partial"].includes(
                        progress.phase,
                      ) && (
                        <>
                          {canContinueCurrent && (
                            <button
                              className={
                                recorded
                                  ? "report-edit-answers"
                                  : "report-action-primary"
                              }
                              type="button"
                              onClick={() =>
                                onResume?.(
                                  report.mode === "drill" ? "drill" : "recall",
                                )
                              }
                            >
                              {report.followupState === "ended" ? (
                                "查看已结束的练习"
                              ) : report.followupState === "paused" ? (
                                "继续错题追问"
                              ) : guidedNeedsCorrection ? (
                                <>
                                  <ControlIcon icon={MessageCircleQuestion} />
                                  继续补答当前追问
                                </>
                              ) : (
                                <>
                                  <ControlIcon icon={Pencil} />
                                  {recorded ? "回看或修改作答" : "继续本轮作答"}
                                </>
                              )}
                            </button>
                          )}
                          {!canContinueCurrent && followup && onFollowup && (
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
                              <ControlIcon icon={BookOpen} />
                              练这道错题 · 第 {followup.index + 1} 题
                            </button>
                          )}
                          {canStartNextRound && (
                            <button
                              className={
                                followup && onFollowup
                                  ? undefined
                                  : "report-action-primary"
                              }
                              type="button"
                              disabled={nextRound.pending}
                              {...actionPendingProps(
                                nextRound.pendingKey === "next-round",
                              )}
                              onClick={() =>
                                void nextRound.run(async () => {
                                  onPractice!(report.materialVersionId!);
                                }, "next-round")
                              }
                            >
                              <ControlIcon icon={Play} />
                              <ActionPendingLabel
                                pending={nextRound.pendingKey === "next-round"}
                                pendingLabel="正在开始新一轮…"
                              >
                                开始新一轮练习
                              </ActionPendingLabel>
                            </button>
                          )}
                          {report.materialVersionId && onMaterial && (
                            <button
                              className={
                                !canContinueCurrent &&
                                !(followup && onFollowup) &&
                                !canStartNextRound
                                  ? "report-action-primary"
                                  : undefined
                              }
                              type="button"
                              onClick={() =>
                                onMaterial(report.materialVersionId!)
                              }
                            >
                              <ControlIcon icon={Eye} />
                              回看本轮资料
                            </button>
                          )}
                        </>
                      )}
                    {!progress.active &&
                      !choiceOnly &&
                      !recorded &&
                      state !== "failed" &&
                      progress.phase !== "complete" &&
                      progress.phase !== "uncertain" && (
                        <button
                          type="button"
                          onClick={() => {
                            setState("loading");
                            setRetry((n) => n + 1);
                          }}
                        >
                          <ControlIcon icon={ScanSearch} />
                          重新读取批改状态
                        </button>
                      )}
                    {progress.canRetry &&
                      onResume &&
                      report?.mode === "recall" &&
                      report.state === "active" &&
                      !report.readOnly && (
                        <button
                          type="button"
                          onClick={() => onResume("recall")}
                        >
                          <ControlIcon icon={RotateCcw} />
                          返回作答页核对后重试
                        </button>
                      )}
                    {state === "ready" &&
                      report &&
                      ["complete", "incomplete", "partial"].includes(
                        progress.phase,
                      ) &&
                      followupAvailable && (
                        <div className="report-followup-status">
                          {followupRead?.revision !== report.revision && (
                            <p role="status">
                              <InlinePending>
                                正在核对可用错题追问…
                              </InlinePending>
                            </p>
                          )}
                          {followupRead?.revision === report.revision &&
                            followupRead.state === "failed" && (
                              <div>
                                <p role="status">
                                  错题追问资格尚未确认，报告与其他操作仍可使用。
                                </p>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFollowupRead(null);
                                    setFollowupRetry((value) => value + 1);
                                  }}
                                >
                                  <ControlIcon icon={ScanSearch} />
                                  重新核对错题追问资格
                                </button>
                              </div>
                            )}
                        </div>
                      )}
                  </div>
                ) : null}
              </div>
              {!choiceOnly && overview && responseCounts && report && (
                <StudioMetricBar
                  className="studio-flow-results"
                  columns={3}
                  aria-label="本次作答概览"
                >
                  <StudioMetricCell
                    label="已批改"
                    value={overview.graded}
                    unit={`/ ${report.questions.length} 题`}
                    tone="primary"
                  />
                  <StudioMetricCell
                    label="答对"
                    value={
                      overview.rows.filter(
                        ({ answer }) =>
                          answer?.grade?.verdict === "correct" &&
                          !failedFor(answer),
                      ).length
                    }
                    unit="题"
                    tone="teal"
                  />
                  <StudioMetricCell
                    label="暂无反馈"
                    value={responseCounts.failed + responseCounts.pending}
                    unit="题"
                    tone={
                      responseCounts.failed || responseCounts.pending
                        ? "amber"
                        : "default"
                    }
                  />
                </StudioMetricBar>
              )}
            </div>
          </section>
          {report?.formatUnmatched && (
            <section className="report-question report-raw-format">
              <h3>批改结果暂无法完整显示</h3>
              <p>本次未计入成绩。你的作答已保留，可返回作答页重新批改。</p>
              <StudioDisclosure
                summary={
                  <>
                    <ControlIcon icon={Info} />
                    技术详情
                  </>
                }
                className="report-tech-details"
              >
                <pre>{formatTechnicalDetail(report.formatUnmatched.raw)}</pre>
                {report.formatUnmatched.truncated && (
                  <p>内容过长，已截断显示。</p>
                )}
              </StudioDisclosure>
            </section>
          )}
          {report ? (
            <>
              {answerId &&
                !report.questions.some((q) =>
                  q.answers.some((a) => a.answerId === answerId),
                ) && (
                  <p role="alert">
                    指定作答未在此报告中找到，以下保留本轮可读内容。
                  </p>
                )}
              {!report.questions.length && (
                <p role="status">这份记录中没有可展示的题目。</p>
              )}
              <div className="report-reading">
                {report.mode === "recall" &&
                  !report.readOnly &&
                  report.state === "active" &&
                  (!operationId || report.jobOperationId === operationId) && (
                    <ReviewOverview
                      key={
                        accountId +
                        ":" +
                        report.sessionId +
                        ":" +
                        report.revision
                      }
                      accountId={accountId}
                      materialVersionId={report.materialVersionId ?? ""}
                      questionIds={report.questions.map(
                        (question) => question.questionId,
                      )}
                      onNext={state === "ready" ? onNextReview : undefined}
                      onLater={onLater}
                      allAnswers={
                        state === "ready"
                          ? report.questions.flatMap((q) => {
                              const answer = reportAnswer(
                                report,
                                q,
                                operationId,
                                undefined,
                              );
                              return answer &&
                                q.answers.at(-1)?.answerId ===
                                  answer.answerId &&
                                (!processing || answer.kind === "dont_know") &&
                                !failedFor(answer) &&
                                !manualPlans[answer.answerId]
                                ? [answer]
                                : [];
                            })
                          : []
                      }
                      onScheduled={() => {
                        refreshPlan((v) => v + 1);
                        onScheduled?.();
                      }}
                      revision={reviewRevision}
                      sessionId={report.sessionId}
                      csrfToken={csrfToken}
                      tasks={tasks}
                      onTasks={onTasks}
                      rows={pageRows.map(({ question, index }) => {
                        const answer = reportAnswer(
                          report,
                          question,
                          operationId,
                          overviewQuestion === question.questionId
                            ? undefined
                            : answerId,
                        );
                        return { index, answer, failed: failedFor(answer) };
                      })}
                      onOpen={(index, id) => {
                        const position = visibleQuestions.findIndex(
                          (row) => row.index === index,
                        );
                        if (position >= 0) {
                          goToQuestion(position, id);
                          return;
                        }
                        setNeedsReviewOnly(false);
                        setRequestedPage(Math.floor(index / pageSize) + 1);
                        requestAnimationFrame(() => {
                          const target = document.getElementById(
                            "report-question-" + index,
                          );
                          target?.focus({ preventScroll: true });
                          target?.scrollIntoView({ block: "start" });
                        });
                      }}
                    />
                  )}
                <div className="report-reading-body">
                  <div
                    className="report-filter"
                    role="group"
                    aria-label="筛选题目"
                  >
                    <button
                      type="button"
                      aria-pressed={!needsReviewOnly}
                      onClick={() => {
                        setNeedsReviewOnly(false);
                        setRequestedPage(null);
                      }}
                    >
                      <ControlIcon icon={List} />
                      全部题目
                    </button>
                    <button
                      type="button"
                      aria-pressed={needsReviewOnly}
                      onClick={() => {
                        setNeedsReviewOnly(true);
                        setRequestedPage(null);
                      }}
                    >
                      <ControlIcon icon={ListFilter} />
                      需复习或未完成
                    </button>
                  </div>
                  {needsReviewOnly && report.questions.length > 0 && (
                    <p role="status">
                      {visibleQuestions.length
                        ? `当前显示 ${visibleQuestions.length} / ${report.questions.length} 题`
                        : "本轮没有需复习或未完成的题目。选择“全部题目”可回看原答。"}
                    </p>
                  )}
                  {visibleQuestions.length > 1 && (
                    <nav
                      className="studio-flow-map"
                      aria-label="按题号跳转"
                      id="report-index"
                      tabIndex={-1}
                    >
                      {visibleQuestions.length > 6 && (
                        <select
                          aria-label="跳至题目"
                          value=""
                          onChange={(event) => {
                            if (event.target.value)
                              goToQuestion(Number(event.target.value));
                          }}
                        >
                          <option value="">
                            跳题 · 共 {visibleQuestions.length} 题
                          </option>
                          {visibleQuestions.map(({ index }, position) => (
                            <option key={index} value={position}>
                              第 {index + 1} 题
                            </option>
                          ))}
                        </select>
                      )}
                      {(visibleQuestions.length > 6
                        ? pageRows
                        : visibleQuestions
                      ).map(({ question, index, confirmedCorrect, answer }) => (
                        <button
                          type="button"
                          key={question.questionId}
                          data-reviewed={confirmedCorrect}
                          aria-label={`第 ${index + 1} 题，${confirmedCorrect ? "回答正确" : answer?.kind === "dont_know" ? "已标记不会" : failedFor(answer) ? "暂无反馈" : hasConfirmedGrade(answer) ? "已批改" : answer?.text.trim() ? "未批改" : "未作答"}`}
                          onClick={() => {
                            goToQuestion(
                              visibleQuestions.findIndex(
                                (row) => row.index === index,
                              ),
                            );
                          }}
                        >
                          {index + 1}
                          {confirmedCorrect && (
                            <span aria-hidden="true">✓</span>
                          )}
                        </button>
                      ))}
                    </nav>
                  )}
                  {pageRows.map((row) => {
                    const {
                      question,
                      index,
                      answer,
                      selectedAnswer,
                      confirmedCorrect,
                    } = row;
                    // A newer draft has not been submitted for this report.
                    const attempts = question.answers
                      .filter(
                        (item, position) =>
                          item.grade ||
                          item === answer ||
                          (answer &&
                            position < question.answers.indexOf(answer)),
                      )
                      .sort(
                        (a, b) => Date.parse(a.savedAt) - Date.parse(b.savedAt),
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
                          if (
                            element &&
                            selectedAnswer &&
                            positionedAnswer.current !==
                              `${sessionId}:${selectedAnswer.answerId}`
                          ) {
                            positionedAnswer.current = `${sessionId}:${selectedAnswer.answerId}`;
                            // Returning from a task restores the report's saved
                            // position, including after a delayed report refresh.
                            if (!window.history.state?.workbenchTaskFocusId)
                              element.scrollIntoView({ block: "start" });
                          }
                        }}
                        data-selected-answer={selectedAnswer?.answerId}
                      >
                        <header className="studio-flow-margin">
                          <h3 className="report-question-heading">
                            第 {index + 1} 题
                            {selectedAnswer ? " · 所选作答" : ""}{" "}
                            <StatusPill
                              tone={
                                confirmedCorrect
                                  ? "success"
                                  : failedFor(answer) || !answer?.grade
                                    ? "warning"
                                    : "rubric"
                              }
                            >
                              {confirmedCorrect
                                ? "回答正确"
                                : answer?.kind === "dont_know"
                                  ? "已标记不会"
                                  : failedFor(answer)
                                    ? "暂无反馈"
                                    : answer?.grade
                                      ? "已批改"
                                      : answer
                                        ? "未批改"
                                        : "未作答"}
                            </StatusPill>
                          </h3>
                          {visibleQuestions.length > 1 && (
                            <button
                              type="button"
                              className="studio-flow-return"
                              onClick={() => {
                                const map =
                                  document.getElementById("report-index");
                                map?.focus({ preventScroll: true });
                                map?.scrollIntoView({ block: "center" });
                              }}
                            >
                              返回题号
                            </button>
                          )}
                        </header>
                        <div className="studio-flow-paper">
                          {attempts.length > 1 && (
                            <details className="report-history" open>
                              <DisclosureSummary>
                                作答与批改记录（{attempts.length}）
                              </DisclosureSummary>
                              {attempts.map((item, i) => (
                                <div
                                  className="report-earlier"
                                  key={item.answerId}
                                >
                                  <h4>
                                    {report.mode === "drill" &&
                                    isGuidedUnknownAnswer(item)
                                      ? "暂时不会 · 作答标记"
                                      : item.guidedSubmission?.mode ===
                                          "supplement"
                                        ? "补充原答"
                                        : item.guidedSubmission && i > 0
                                          ? "完整重答"
                                          : i === 0
                                            ? "首次作答"
                                            : item.grade
                                              ? "再次作答与复批"
                                              : "再次作答"}{" "}
                                    ·{" "}
                                    {new Date(item.savedAt).toLocaleString(
                                      "zh-CN",
                                      {
                                        timeZone: "Asia/Shanghai",
                                        hour12: false,
                                      },
                                    )}
                                  </h4>
                                  {item === answer ? (
                                    <p>下方展示本次详情</p>
                                  ) : (
                                    <GradingAnswerFeedback
                                      answer={item}
                                      answers={question.answers}
                                      guided={report.mode === "drill"}
                                    />
                                  )}
                                </div>
                              ))}
                            </details>
                          )}
                          {answer && (
                            <p className="report-meta report-answer-time">
                              作答时间：
                              {new Date(answer.savedAt).toLocaleString(
                                "zh-CN",
                                {
                                  timeZone: "Asia/Shanghai",
                                  hour12: false,
                                },
                              )}
                            </p>
                          )}
                          <section className="report-section report-prompt">
                            <h4>
                              {report.mode === "drill" ? "当前小问题" : "原题"}
                            </h4>
                            <p>
                              <StudyText>{question.prompt}</StudyText>
                            </p>
                            <p>
                              {question.sources?.length
                                ? `题目来源：${formatQuestionSourceList(question.sources)}`
                                : "题目来源位置未记录。"}
                            </p>
                            {report.materialVersionId &&
                              uniqueQuestionSources(question.sources ?? [])
                                .filter(
                                  (source) =>
                                    !source.unit || source.unit === "page",
                                )
                                .map((source) => (
                                  <button
                                    key={source.page}
                                    type="button"
                                    className="report-source-link"
                                    onClick={() =>
                                      setSourcePage({
                                        sessionId,
                                        page: source.page,
                                      })
                                    }
                                  >
                                    查看原资料第 {source.page} 页
                                  </button>
                                ))}
                            {answer?.kind === "dont_know" && (
                              <p>
                                “不会”已记录，无需等待批改。可以查看原资料后再练。
                              </p>
                            )}
                          </section>
                          {newer && (
                            <p className="report-unavailable">
                              {question.answers.at(-1)?.kind === "dont_know"
                                ? "当前最新选择为“不会”；以下保留此前提交的原答及其对应反馈。"
                                : "本题之后还有保存记录；以下展示所选回答及其对应反馈。"}
                            </p>
                          )}
                          <details
                            className="report-feedback-details"
                            open={
                              !confirmedCorrect ||
                              answer?.grade?.report?.missingPoints?.length !== 0
                            }
                          >
                            <DisclosureSummary>
                              {failedFor(answer)
                                ? "暂无反馈 · 查看原答与详情"
                                : confirmedCorrect &&
                                    answer?.grade?.report?.missingPoints
                                      ?.length === 0
                                  ? "本次答对 · 展开作答与解析"
                                  : "作答与反馈"}
                            </DisclosureSummary>
                            <GradingAnswerFeedback
                              answer={answer}
                              answers={question.answers}
                              guided={report.mode === "drill"}
                              gradingIncomplete={failedFor(answer)}
                              failureRaw={report.failures?.find(
                                (item) =>
                                  item.answerId === answer?.answerId &&
                                  item.questionId === answer?.questionId,
                              )}
                            />
                          </details>
                          {followupAvailable && onFollowup && answer && (
                            <div className="report-followup-slot">
                              {report.mode === "recall" &&
                              followupRead?.revision === report.revision &&
                              followupRead.passedAnswerIds.includes(
                                answer.answerId,
                              ) ? (
                                <strong>
                                  {attempts.find((item) => item.grade)
                                    ?.answerId === answer.answerId
                                    ? "首次未答对"
                                    : "原答未答对"}{" "}
                                  · 错题追问已通过（有提示）
                                </strong>
                              ) : canStartFollowup(question, answer) ? (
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
                                  <ControlIcon icon={MessageCircleQuestion} />
                                  练这道错题
                                </button>
                              ) : report.mode === "recall" &&
                                !failedFor(answer) &&
                                answer.grade &&
                                answer.grade.verdict !== "correct" &&
                                !usableGuidedPrompt(
                                  answer.grade.nextPrompt,
                                  question.prompt,
                                ) ? (
                                <span>
                                  这条反馈没有可用的小问题，原作答与反馈仍可回看。
                                </span>
                              ) : followupRead?.revision !== report.revision ? (
                                <span role="status">正在核对追问资格…</span>
                              ) : null}
                            </div>
                          )}
                          {answer &&
                            report.mode === "recall" &&
                            !report.readOnly &&
                            report.state === "active" &&
                            (!operationId ||
                              report.jobOperationId === operationId) && (
                              <ReviewSchedule
                                key={answer.answerId}
                                sessionId={report.sessionId}
                                materialVersionId={
                                  report.materialVersionId ?? ""
                                }
                                answer={answer}
                                unconfirmed={failedFor(answer)}
                                planRevision={reviewRevision}
                                onManualPlan={(manual) =>
                                  setManualPlans((current) => ({
                                    ...current,
                                    [answer.answerId]: manual,
                                  }))
                                }
                                csrfToken={csrfToken}
                                accountId={accountId}
                                tasks={tasks}
                                onScheduled={() => {
                                  refreshPlan((v) => v + 1);
                                  onScheduled?.();
                                }}
                                onTasks={onTasks}
                                onTask={onTask}
                                onToday={onToday}
                              />
                            )}
                        </div>
                      </article>
                    );
                  })}
                  {visibleQuestions.length > pageSize && (
                    <ListPagination
                      page={questionPage}
                      pageSize={pageSize}
                      total={visibleQuestions.length}
                      label="报告题目翻页"
                      onPage={(page) => goToQuestion((page - 1) * pageSize)}
                    />
                  )}
                </div>
              </div>
              {sourcePage?.sessionId === sessionId &&
                report.materialVersionId && (
                  <QuestionSourceViewer
                    page={sourcePage.page}
                    materialVersionId={report.materialVersionId}
                    ownerId={accountId}
                    onClose={() => setSourcePage(null)}
                  />
                )}
              <footer className="report-reference">
                {overview &&
                  (overview.missingUnknown > 0 ||
                    overview.rows.some(
                      ({ answer }) =>
                        answer?.grade &&
                        !answer.grade.report?.allPoints?.length,
                    )) && (
                    <p className="report-unavailable">
                      部分反馈未提供独立的遗漏或完整要点；这里只展示已保存内容，缺失不代表没有遗漏。
                    </p>
                  )}
                {overview && overview.gaps.length > 0 && (
                  <details
                    className="report-gaps"
                    open={overview.gaps.length <= 3}
                  >
                    <DisclosureSummary>查看本轮已记录的遗漏</DisclosureSummary>
                    <ul>
                      {overview.gaps.map((gap, i) => (
                        <li key={i}>
                          <a
                            href={`#report-question-${gap.index}`}
                            onClick={(event) => {
                              event.preventDefault();
                              setOverviewQuestion(gap.questionId);
                              setNeedsReviewOnly(false);
                              setRequestedPage(
                                Math.floor(gap.index / pageSize) + 1,
                              );
                              requestAnimationFrame(() => {
                                const target = document.getElementById(
                                  "report-question-" + gap.index,
                                );
                                target?.focus({ preventScroll: true });
                                target?.scrollIntoView({ block: "start" });
                              });
                            }}
                          >
                            第 {gap.index + 1} 题：
                            <StudyText>{gap.point}</StudyText> · 查看原答和反馈
                          </a>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <p className="report-meta">
                  共 {report.questions.length} 题 ·{" "}
                  {report.mode === "understanding"
                    ? "帮我理解（有讲解辅助）"
                    : report.mode === "drill"
                      ? "错题追问"
                      : "回忆练习"}{" "}
                  ·{" "}
                  {new Date(report.updatedAt).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                    hour12: false,
                  })}{" "}
                </p>
                {state === "ready" && report.materialVersionId && (
                  <nav
                    className="report-reference-actions"
                    aria-label="报告后的下一步"
                  >
                    {onMastery && (
                      <button
                        type="button"
                        ref={masteryLink}
                        onClick={() => {
                          const entry = window.history.state?.workbenchIndex;
                          if (Number.isSafeInteger(entry))
                            rememberMasteryEntry(entry);
                          onMastery(report.materialVersionId!);
                        }}
                      >
                        <ControlIcon icon={BarChart3} />
                        查看此资料的掌握情况
                      </button>
                    )}
                  </nav>
                )}
              </footer>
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
