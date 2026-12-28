"use client";
import { PracticeAnswerHistory } from "./PracticeAnswerHistory";
import {
  ChevronUp,
  ClipboardCheck,
  Eye,
  Pencil,
  RefreshCw,
  ScanSearch,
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
import { PracticeArchiveAction } from "./PracticeArchiveAction";
import { RestorePracticeSource } from "./RestorePracticeSource";
import type { Task } from "../../lib/workbench-types";
import type { TrustedPrincipal } from "../../lib/stage2-contracts";
import { canUseMaterialLifecycle } from "../../lib/materials/lifecycle-client";
import type { LearningHistory } from "../../lib/learning/client";
import {
  archiveBlockedByGrade,
  learningArchiveBlockedMessage,
  type LearningSession,
} from "../../lib/learning/domain";
import type { FollowupBasis } from "../../lib/learning/followup-context";
import {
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

export function SavedPracticeDialog({
  onPrepareReview,
  principal,
  csrfToken,
  tasks,
  onMaterial,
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
  tasks?: Task[];
  principal?: TrustedPrincipal;
  csrfToken?: string;
  onMaterial?: (id: string) => void;
  onDelete: (reviews: Task[]) => void;
  onRestore: () => void;
  onRetry: () => void;
  onFollowup?: (basis: FollowupBasis) => void;
  onViewReport?: () => void;
  entryButton: React.RefObject<HTMLButtonElement | null>;
}) {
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
            ? "错题追问"
            : entry.mode === "recall"
              ? "回忆作答"
              : "作答记录"}{" "}
          ·{" "}
          {archived
            ? readOnly
              ? "已移入回收站，请先恢复关联资料"
              : session?.retentionUntil
                ? "已移入回收站，可在 " +
                  new Date(session.retentionUntil).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                  }) +
                  " 前恢复"
                : "已移入回收站，可在保留期内恢复"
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
                  安排明日复习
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
                <PracticeArchiveAction
                  disabled={locked || archiveBlocked}
                  readOnly={readOnly}
                  principal={principal}
                  tasks={tasks}
                  sessionId={entry.sessionId}
                  materialVersionId={session.source.selection.materialVersionId}
                  onConfirm={onDelete}
                />
              )}
            </div>
            {archived &&
              readOnly &&
              principal?.kind === "account" &&
              csrfToken &&
              canUseMaterialLifecycle(principal) && (
                <RestorePracticeSource
                  accountId={principal.accountId}
                  csrfToken={csrfToken}
                  disabled={locked}
                  materialVersionId={session.source.selection.materialVersionId}
                  onMaterial={onMaterial}
                  onRestore={onRestore}
                />
              )}
            {feedback && (
              <PracticeAnswerHistory
                session={session}
                locked={locked || archived}
                onFollowup={onFollowup}
              />
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
