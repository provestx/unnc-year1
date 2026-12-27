"use client";
import { StudyText } from "../../components/StudyText";
import {
  BookOpen,
  ChevronUp,
  ClipboardCheck,
  Eye,
  Pencil,
  RefreshCw,
  ScanSearch,
  Trash2,
  Undo2,
} from "lucide-react";
import { ControlIcon } from "../../components/control-icon";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "../../components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
  AlertDialogFooter,
} from "../../components/ui/alert-dialog";
import type { LearningHistory } from "../../lib/learning/client";
import {
  usableGuidedPrompt,
  archiveBlockedByGrade,
  learningArchiveBlockedMessage,
  type LearningSession,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import {
  recordedDontKnow,
  followupStateLabel,
  learningAnswerCounts,
  learningHistoryStatus,
  pendingGradeLabel,
} from "../../lib/learning/history-status";

export const privatePracticeBlocked = () =>
  typeof document !== "undefined" &&
  [
    "data-workbench-revalidating",
    "data-workbench-session-hidden",
    "data-workbench-maintenance",
  ].some((name) => document.documentElement.hasAttribute(name));

export function PreviousAnswers({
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

export function SavedPracticeDialog({
  onPrepareReview,
  entry,
  session,
  busy,
  writing,
  pending,
  error,
  recovery,
  onClose,
  onContinue,
  onDelete,
  onRestore,
  onRetry,
  onFollowup,
  onViewReport,
  entryButton,
}: {
  entry: LearningHistory[number];
  session: LearningSession | null;
  busy: boolean;
  writing: boolean;
  pending: boolean;
  error: string;
  recovery: React.ReactNode;
  onClose: () => void;
  onPrepareReview?: () => boolean;
  onContinue: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onRetry: () => void;
  onFollowup?: (basis: FollowupBasis) => void;
  onViewReport?: () => void;
  entryButton: React.RefObject<HTMLButtonElement | null>;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [feedback, setFeedback] = useState(true);
  const locked = busy || pending;
  const archiveBlocked =
    archiveBlockedByGrade(session?.job) ||
    error === learningArchiveBlockedMessage;
  const archived = (session?.state ?? entry.state) === "archived";
  const readOnly = session
    ? Boolean(session.readOnly)
    : entry.summary?.readOnly === true;
  const counts = session && learningAnswerCounts(session);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !writing && !pending) {
          setConfirmDelete(false);
          onClose();
        }
      }}
    >
      <DialogContent
        className="saved-practice-dialog"
        closeButtonLabel="关闭练习卡片"
        showCloseButton={!writing && !pending}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (
            !privatePracticeBlocked() &&
            document.visibilityState === "visible" &&
            entryButton.current?.isConnected
          )
            entryButton.current.focus({ preventScroll: true });
        }}
      >
        <DialogTitle
          tabIndex={
            (entry.summary?.materialTitle?.length ?? 0) > 80 ? 0 : undefined
          }
          title={entry.summary?.materialTitle ?? undefined}
        >
          {entry.summary?.materialTitle ?? "已保存的练习"}
        </DialogTitle>
        <DialogDescription>
          {entry.mode === "drill"
            ? "练错题"
            : entry.mode === "recall"
              ? "回忆作答"
              : "作答记录"}{" "}
          ·{" "}
          {archived
            ? readOnly
              ? "已删除，当前资料不可用，暂不能恢复"
              : session?.retentionUntil
                ? "已删除，可在 " +
                  new Date(session.retentionUntil).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  }) +
                  " 前恢复"
                : "已删除，可在保留期内恢复"
            : followupStateLabel(
                session?.followupState ?? entry.summary?.followupState,
              ) || "已保存"}
        </DialogDescription>
        {entry.summary && !session && (
          <p>
            已写 {entry.summary.answeredQuestions}/
            {entry.summary.totalQuestions} 题
            {entry.summary.dontKnowQuestions
              ? ` · 不会 ${entry.summary.dontKnowQuestions} 题`
              : ""}
          </p>
        )}
        {busy && <p role="status">正在读取或核对练习，请稍候。</p>}
        {error && <p role="alert">{error}</p>}
        {recovery}
        {!session && !busy && !pending && (
          <button type="button" onClick={onRetry}>
            <ControlIcon icon={RefreshCw} />
            重试读取练习
          </button>
        )}
        {session && counts && (
          <>
            <p>
              已写 {counts.answeredQuestions} 题 · 不会{" "}
              {counts.dontKnowQuestions} 题 · 未作答{" "}
              {counts.totalQuestions -
                counts.answeredQuestions -
                counts.dontKnowQuestions}{" "}
              题{` · 已批改 ${counts.gradedQuestions} 题`}
              {counts.incorrectQuestions > 0 &&
                " · 答错 " + counts.incorrectQuestions + " 题"}
              {counts.answeredQuestions > counts.gradedQuestions &&
                ` · ${pendingGradeLabel(learningHistoryStatus(session))} ${counts.answeredQuestions - counts.gradedQuestions} 题`}
            </p>
            {(session.job?.state === "unknown" ||
              session.job?.failureCode === "GRADE_UNCERTAIN" ||
              session.job?.delivery === "possibly_sent") && (
              <p role="status">
                已保存原答。发送状态和额度待核对，请勿重复提交。
              </p>
            )}
            {!archived && archiveBlocked && (
              <>
                <p role="status">{learningArchiveBlockedMessage}</p>
                <button type="button" disabled={locked} onClick={onRetry}>
                  <ControlIcon icon={RefreshCw} />
                  刷新当前练习
                </button>
              </>
            )}
            {session.readOnly && (
              <p role="status">对应课件已移除，练习转为只读浏览。</p>
            )}
            <div className="saved-practice-actions">
              {onPrepareReview && !archived && !session.readOnly && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    if (!privatePracticeBlocked() && onPrepareReview())
                      onClose();
                  }}
                >
                  给明天留一道题
                </button>
              )}
              {onViewReport && (
                <button
                  type="button"
                  className={
                    archived || session.readOnly
                      ? "saved-practice-primary"
                      : undefined
                  }
                  onClick={onViewReport}
                >
                  {session.job?.state === "complete" ||
                  session.answers.some((answer) => answer.grade) ? (
                    <>
                      <ControlIcon icon={ClipboardCheck} />
                      查看批改报告
                    </>
                  ) : session.job ? (
                    <>
                      <ControlIcon icon={ScanSearch} />
                      查看批改状态
                    </>
                  ) : (
                    <>
                      <ControlIcon icon={Eye} />
                      查看本轮结果
                    </>
                  )}
                </button>
              )}
              {!archived && (
                <button
                  type="button"
                  className={
                    !session.readOnly ? "saved-practice-primary" : undefined
                  }
                  disabled={locked || session.readOnly}
                  onClick={onContinue}
                >
                  <ControlIcon icon={Pencil} />
                  {session.followupState === "ended"
                    ? "查看已结束的练习"
                    : "继续答题"}
                </button>
              )}
              <button
                type="button"
                disabled={locked}
                onClick={() => setFeedback((value) => !value)}
              >
                <ControlIcon icon={feedback ? ChevronUp : Eye} />
                {feedback ? "收起反馈" : "查看反馈"}
              </button>
              {archived ? (
                <button
                  type="button"
                  disabled={locked || session.readOnly}
                  onClick={onRestore}
                >
                  <ControlIcon icon={Undo2} />
                  恢复练习
                </button>
              ) : (
                <button
                  type="button"
                  disabled={locked || archiveBlocked}
                  onClick={() => setConfirmDelete(true)}
                >
                  <ControlIcon icon={Trash2} />
                  删除该练习
                </button>
              )}
            </div>
            {feedback && (
              <section
                className="learning-answer-history"
                aria-label="练习反馈"
              >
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
                      <p>反馈格式异常，成绩待核对。原答已保留。</p>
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
                              disabled={
                                locked || Boolean(session.readOnly) || archived
                              }
                              onClick={() =>
                                onFollowup({
                                  sessionId: session.sessionId,
                                  answerId: saved.answerId,
                                })
                              }
                            >
                              <ControlIcon icon={BookOpen} />
                              练这道错题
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
            )}
          </>
        )}
      </DialogContent>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent className="saved-practice-delete">
          <AlertDialogTitle>删除这份练习？</AlertDialogTitle>
          <AlertDialogDescription>
            {readOnly
              ? "练习会移出常用列表，原资料仍保留。当前资料不可用，暂不能恢复。"
              : "练习会移出常用列表，保留 30 天可恢复；原资料仍保留。"}
            已发送或结果待确认的批改不会自动重发或退额。已安排的复习可能暂时从日历隐藏，仍需在任务中心改期或取消。
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>保留练习</AlertDialogCancel>
            <AlertDialogAction
              disabled={locked || archiveBlocked}
              onClick={onDelete}
            >
              确认删除练习
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
