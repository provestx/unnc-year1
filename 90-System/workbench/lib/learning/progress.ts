import { hasConfirmedGrade } from "./completion";
import type { LearningSession } from "./domain";

export type LearningProgress = {
  phase:
    | "submitting"
    | "queued"
    | "running"
    | "saving"
    | "complete"
    | "uncertain"
    | "not_sent"
    | "rejected"
    | "cancelled"
    | "partial";
  title: string;
  detail: string;
  needsReview?: boolean;
};

// These labels describe only a previously validated persisted session. An
// in-flight POST alone never proves that a job was queued or a model was sent.
export function learningProgress(
  session:
    | (Pick<LearningSession, "job"> &
        Partial<Pick<LearningSession, "answers" | "source">>)
    | null
    | undefined,
  {
    requestPending = false,
    operationId,
  }: { requestPending?: boolean; operationId?: string | null } = {},
): LearningProgress | null {
  const job = session?.job;
  if (operationId && job?.operationId !== operationId)
    return requestPending
      ? {
          phase: "submitting",
          title: "正在确认批改请求",
          detail: "正在等待服务端确认，请保留本页；本次批改的阶段尚未确认。",
        }
      : {
          phase: "uncertain",
          title: "批改请求结果待确认",
          detail:
            "尚未读到本次请求的确认状态。请查看上次批改状态，不会自动创建新一轮。",
        };
  if (
    requestPending &&
    !operationId &&
    (!job || ["complete", "failed", "cancelled"].includes(job.state))
  )
    return {
      phase: "submitting",
      title: "正在确认批改请求",
      detail: "正在等待服务端确认，请保留本页；本次批改的阶段尚未确认。",
    };
  if ((!job || job.state === "complete") && session?.answers) {
    const latest = new Map(
      session.answers.map((answer) => [answer.questionId, answer]),
    );
    const answers = [...latest.values()];
    const failed = job?.validatedGrade?.failures?.filter(
      (item) => latest.get(item.questionId)?.answerId === item.answerId,
    );
    const needsReview =
      answers.filter((answer) => answer.grade && !hasConfirmedGrade(answer))
        .length + (failed?.length ?? 0);
    if (needsReview) {
      const confirmed = answers.filter(hasConfirmedGrade).length;
      return {
        phase: "partial",
        needsReview: true,
        title: confirmed
          ? `${confirmed} 题反馈已确认，${needsReview} 题待核对`
          : "批改反馈待核对",
        detail: "原答已保存。异常反馈不计入已批改题数，不会自动重新批改。",
      };
    }
    if (!job || answers.some((answer) => answer.text.trim() && !answer.grade))
      return null;
    if (
      session.source?.questions.some(
        (q) => !hasConfirmedGrade(latest.get(q.questionId)),
      )
    ) {
      if (!answers.some(hasConfirmedGrade)) return null;
      return {
        phase: "partial",
        title: "已保存部分题目反馈",
        detail: "不会、未作答与待批改分别保留；未展示的反馈不表示答对。",
      };
    }
  }
  if (!job) return null;
  if (
    job.state === "complete" &&
    !session?.answers &&
    job.validatedGrade?.failures?.length
  ) {
    const valid = job.validatedGrade.items.filter((grade) =>
      hasConfirmedGrade({ grade }),
    ).length;
    return {
      phase: "partial",
      title: valid
        ? `${valid} 题反馈已保存，${job.validatedGrade.failures.length} 题批改未完成`
        : "本轮暂无有效批改反馈",
      detail:
        "已写答案仍保留，异常题没有被当作未作答或答错；系统不会自动重新批改。",
    };
  }
  if (
    job.state === "unknown" ||
    job.failureCode === "GRADE_UNCERTAIN" ||
    (job.state === "queued" && job.delivery === "possibly_sent") ||
    (job.state === "validated" &&
      (job.delivery !== "returned" || !job.validatedGrade))
  )
    return {
      phase: "uncertain",
      title: job.failureCode ? "本次批改未获得结果" : "批改结果待确认",
      detail:
        job.state === "unknown" || job.failureCode === "GRADE_UNCERTAIN"
          ? (job.failureCode ? "检查已中断。" : "") +
            "发送结果无法确认。原答已保存，可稍后从练习记录回来。是否占用额度待核对，查询不重发、不占新额度。"
          : job.failureCode
            ? "本次处理已中断，作答已保留。请打开批改状态，凭练习编号核对原调用；继续等待不会重新批改。"
            : "请查看上次批改状态。发送结果尚未确认时，不会自动重新发送。",
    };
  if (job.state === "queued")
    return {
      phase: "queued",
      title: "等待开始批改",
      detail: "批改请求已记录，尚未收到 AI 结果。",
    };
  if (job.state === "running")
    return {
      phase: "running",
      title: "正在等待 AI 结果",
      detail: "服务端已记录本次处理。请等待结果，或回到本轮记录核对状态。",
    };
  if (job.state === "validated")
    return {
      phase: "saving",
      title: "正在保存批改反馈",
      detail: "AI 结果已保留，反馈保存尚待确认。",
    };
  if (job.state === "complete")
    return {
      phase: "complete",
      title: "本轮反馈已保存",
      detail: "服务端已确认保存本轮反馈。",
    };
  if (job.state === "cancelled")
    return {
      phase: "cancelled",
      title: "本轮批改已取消",
      detail: "已确认保存的作答仍可回看。",
    };
  if (job.delivery === "not_sent")
    return {
      phase: "not_sent",
      title: "本次批改未发送",
      detail:
        job.failureCode === "USAGE_LIMIT"
          ? "批改额度不足，本次未发送。作答已保留，请稍后再检查。"
          : job.failureCode === "DAY_CHANGED"
            ? "批改日期已变化，本次未发送。作答已保留，请核对后再检查。"
            : "作答已保留，请核对状态和提示后再决定是否批改。",
    };
  if (job.delivery === "possibly_sent" || !job.delivery)
    return {
      phase: "uncertain",
      title: "批改结果待确认",
      detail: "当前还不能确认发送结果。请查看上次批改状态，不会自动重新发送。",
    };
  return {
    phase: "rejected",
    title: "本次批改没有可用反馈",
    detail:
      job.failureCode === "UNSAFE_OUTPUT"
        ? "模型返回的反馈格式无法读取或未通过校验，你的答案已保存。不会自动重新批改，请查看本轮状态和提示。"
        : "结果未通过检查，请核对本轮状态和提示。",
  };
}
