import type { GradingReport } from "./report";
const failures: Record<string, string> = {
  USAGE_LIMIT: "批改额度不足，本次未发送。",
  DAY_CHANGED: "批改日期已变化，本次未发送。",
  ATTEMPT_REPLAY: "此前调用状态待核对，不能自动重发。",
  SOURCE_UNAVAILABLE: "原资料或题目资格已变化，无法继续本次批改。",
  UNSAFE_OUTPUT:
    "模型返回的反馈格式无法读取或未通过校验，你的答案已保存；本次没有有效批改结果。",
  MODEL_DISABLED: "AI 批改暂未启用。",
  INVALID_INPUT: "保存的回答未通过批改检查，请返回核对。",
  FORBIDDEN: "本次批改的账号权限已变化。",
  UNAVAILABLE: "本次批改未能完成。",
  GRADE_UNCERTAIN: "模型调用结果尚未确认。",
};
export function reportProgress(
  report: GradingReport | null,
  operationId?: string,
  confirmed = false,
) {
  const status = (
    phase: string,
    title: string,
    detail: string,
    active = false,
    canRetry = false,
  ) => ({ phase, title, detail, active, canRetry });
  if (
    confirmed &&
    report &&
    operationId &&
    report.jobOperationId &&
    report.jobOperationId !== operationId
  )
    return status(
      "unconfirmed",
      "当前练习显示的是另一轮批改",
      "此链接对应的提交状态仍需核对；下方已有记录尚未确认属于本次提交。",
    );
  if (!report || (operationId && report.jobOperationId !== operationId))
    return confirmed
      ? status(
          "unconfirmed",
          "本次提交状态待核对",
          "尚未读到对应这次提交的批改状态，请重新读取或返回练习核对。",
        )
      : status(
          "checking",
          "正在核对本次提交",
          "正在读取已保存的回答与批改状态。",
          true,
        );
  const state = report.jobState;
  if (state === "complete" && report.failures?.length) {
    const graded = report.questions.filter((q) =>
      q.answers.some((a) => a.grade),
    ).length;
    return status(
      "partial",
      graded ? "部分批改反馈已保存" : "本轮暂无有效批改反馈",
      `${report.failures.length} 题批改未完成，原答案保留；其他有效反馈正常显示。不会自动重新批改。`,
    );
  }
  if (
    !state &&
    report.questions.every((q) => {
      const latest = q.answers.at(-1);
      return !latest || latest.kind === "dont_know" || !latest.text.trim();
    })
  )
    return status(
      "incomplete",
      report.questions.some((q) => q.answers.at(-1)?.kind === "dont_know")
        ? "本轮选择已保存"
        : "本轮尚未作答",
      "不会与未作答分别显示，本轮没有提交文字批改。",
    );
  if (state === "queued")
    return status(
      "queued",
      "等待开始批改",
      "提交已保存，正在等待后台开始批改。可以离开，稍后回到此页查看。",
      true,
    );
  if (state === "running")
    return status(
      "running",
      "正在批改",
      "后台正在检查你的回答，完成后会直接显示在此页。",
      true,
    );
  if (state === "validated")
    return status(
      "saving",
      "正在保存批改结果",
      "已收到反馈，正在核对并保存逐题报告。",
      true,
    );
  if (
    state === "unknown" ||
    report.failureCode === "GRADE_UNCERTAIN" ||
    report.jobDelivery === "possibly_sent"
  )
    return report.mode === "drill"
      ? status(
          "uncertain",
          "检查结果待确认",
          "原答已保存，可以稍后回来。发送与额度待核对，查询不重发、不占新额度。",
        )
      : status(
          "uncertain",
          report.failureCode ? "本次批改未获得结果" : "批改结果待确认",
          report.failureCode
            ? (failures[report.failureCode] ?? "本次处理已中断。") +
                " 暂无可用报告，作答已保留。发送及费用待核对，请凭下方练习编号联系管理员；可先练习其他资料，勿重复提交。"
            : "本次调用是否完成尚未确认；刷新只核对原结果，不会重新启动 AI 或重复提交。",
        );
  if (
    state === "failed" &&
    report.mode === "drill" &&
    report.jobDelivery !== "returned"
  )
    return status(
      "uncertain",
      "请核对这次检查",
      "已保留原答，请在错题追问中查询原请求和用量。",
    );
  if (state === "failed")
    return status(
      "failed",
      "本次批改未完成",
      (failures[report.failureCode ?? ""] ?? "没有可确认的成功结果。") +
        (report.jobDelivery === "not_sent"
          ? " 回答已保留，可返回练习核对后重试。"
          : " 本次可能已产生调用费用，不会自动重新批改。"),
      false,
      report.jobDelivery === "not_sent",
    );
  if (state === "cancelled")
    return status(
      "cancelled",
      "本次批改已停止",
      "已保存的回答仍保留。请核对原状态，不能据此推定未发送或已退额。",
    );
  const all = report.questions.flatMap((q) => q.answers);
  const complete =
    state === "complete" && report.jobAnswerIds
      ? report.jobAnswerIds.every((id) =>
          all.some((a) => a.answerId === id && a.grade),
        )
      : report.questions.every((q) => q.answers.at(-1)?.grade);
  if (complete && report.questions.some((q) => !q.answers.at(-1)?.grade))
    return status(
      "partial",
      "已保存部分题目反馈",
      "其余题按不会、未作答或待批改分别显示，没有自动提交。",
    );
  if (complete)
    return status(
      "complete",
      "批改已完成",
      "原题、提交时的回答与已保存的反馈如下。",
    );
  return status(
    "incomplete",
    state === "complete" ? "反馈内容仍待核对" : "尚无完整批改结果",
    "仅展示已经保存的内容；缺少反馈不代表答对。请重新读取或返回练习核对。",
  );
}
