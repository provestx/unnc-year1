export const title = "精细追问与批改会话";

export const state = (v) => ({
  会话: sessionLabel(v),
  界面: uiLabel(v),
  额度: v.charged === 0 ? (v.reserved ? "已预占未结算" : "未扣额度") : "已扣一次",
});

export const group = (v) => {
  if (v.leaked) return "泄露";
  if (v.ui === "conflict" && v.conflictId === "missing") return "冲突无会话";
  if (v.job === "unknown" || v.crashed) return "可能卡住";
  if (v.job === "complete" || v.ui === "complete") return "完成";
  if (v.charged === 1) return "已计费";
  if (v.job === "queued" || v.job === "running" || v.job === "validated")
    return "批改中";
  if (v.ui === "pending" || v.ui === "busy") return "待确认";
  return "作答";
};

export const colors = {
  作答: "blue",
  待确认: "yellow",
  批改中: "orange",
  已计费: "teal",
  完成: "purple",
  可能卡住: "pink",
  冲突无会话: "tan",
  泄露: "pink",
};

export const step = (action, from, to) => {
  const labels = {
    ClientOpenFollowup: "开始追问",
    ServerAcceptOpen: "打开新追问会话",
    ServerConflictOpen: "409 并带上本人会话",
    ServerConflictOpenMissingId: "409 但没有会话 id",
    ClientLoadConflictSession: "打开待确认的追问记录",
    ClientSaveAnswer: "保存作答",
    ClientSubmitGrade: "提交并检查",
    OtherTabSubmitGrade: "另一标签页再次提交 [已有进行中批改]",
    ServerAcceptGrade: "登记批改（未扣额度）",
    ServerGradeReceiptLost: "回执丢失，保留同一操作",
    ServerGradeAbortBeforeCommit: "发送中止，保留同一操作",
    ServerGradeUncertain: "批改结果不确定",
    ClientFollowupCheckStatus: "查看上次批改状态（只读）",
    ClientRecallCheckStatus: "查看上次批改状态（原题会再 POST）",
    ServerGetSession: "读到本人会话",
    ServerGetSessionUnsent: "尚未读到这次检查",
    ServerGetIdleSession: "读到作答中的会话",
    ClientRefresh: "刷新记录",
    ClientHideTab: "切走标签页",
    ClientShowTab: "回到标签页",
    ServerClaim: "开始发送模型",
    ServerReserve: "预占额度",
    ServerCharge: "授权发送并扣额度",
    ServerRefundUnsent: "确认未发送并退额",
    ServerValidate: "保存模型返回",
    ServerComplete: "批改完成",
    ServerUnknown: "发送结果未知",
    ServerCrashAfterClaim: "worker 中断且不能 recover",
    ClientCancel: "取消本轮批改",
    OtherAccountRead: "他人读取（应为 404）",
    Done: null,
  };
  return labels[action] ?? null;
};

function sessionLabel(v) {
  if (v.session === "none") return "无会话";
  if (v.job === "complete") return "已完成";
  if (v.job === "unknown") return "结果未知";
  if (v.job === "queued") return "已排队";
  if (v.job === "running") return "发送中";
  if (v.job === "validated") return "待写入反馈";
  if (v.job === "failed") return "未发送失败";
  if (v.job === "cancelled") return "已取消";
  if (v.answered) return "已作答";
  if (v.guided === "answering" || v.guided === "needs_correction")
    return "追问作答中";
  return "已打开";
}

function uiLabel(v) {
  if (!v.visible) return "标签页不可见";
  if (v.ui === "conflict")
    return v.conflictId === "own" ? "冲突（有会话 id）" : "冲突（无会话 id）";
  if (v.ui === "pending") return "待确认批改";
  if (v.ui === "busy") return "正在请求";
  if (v.ui === "complete") return "看到完成";
  if (v.ui === "drafting") return "正在作答";
  return "空闲";
}
