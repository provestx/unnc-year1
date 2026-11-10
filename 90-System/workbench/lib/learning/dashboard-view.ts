import type {
  MasteryDashboard,
  MasteryTaskCell,
  MasteryTaskKey,
} from "./dashboard";

export const masteryTaskLabels: Record<MasteryTaskKey, string> = {
  understand: "帮我理解",
  check: "检测",
  followup: "精细追问",
  review: "复习/复测",
  recall: "回忆练习",
  questions: "补题",
};

export const masteryStatusLabels: Record<MasteryTaskCell["status"], string> = {
  overdue: "已到期",
  today: "今天",
  future: "未来",
  done: "已完成",
  idle: "未开始",
};

export function masteryReadMessage(status: number, code = "") {
  if (status === 401 || (status === 403 && code === "FORBIDDEN"))
    return "没有权限读取课程掌握情况。";
  return "课程掌握情况读取失败，请重试。";
}

export function formatAccuracy(value: number | null) {
  return value == null ? "—" : `${value}%`;
}

export function cellStatusLabel(cell: MasteryTaskCell) {
  if (cell.key === "check" && cell.status === "idle" && cell.attemptCount > 0)
    return "未完成";
  return masteryStatusLabels[cell.status];
}

export function cellSummary(cell: MasteryTaskCell) {
  if (cell.key === "questions") {
    if (cell.status === "done") return "题已齐";
    if (cell.questionCount === 0) return "待补题";
    return "未开始";
  }
  if (cell.key === "check") {
    if (cell.questionCount == null)
      return cell.attemptCount === 0 ? "未开始" : `${cell.attemptCount}题已测`;
    return `${Math.min(cell.attemptCount, cell.questionCount)}/${cell.questionCount}题`;
  }
  if (cell.attemptCount === 0 && !cell.nextDate) return "未开始";
  const bits = [`${cell.attemptCount}次`];
  if (cell.questionCount != null) bits.push(`${cell.questionCount}题`);
  if (cell.accuracy != null) bits.push(`${cell.accuracy}%`);
  if (cell.nextDate) bits.push(cell.nextDate.slice(5));
  return bits.join(" · ");
}

export function emptyDashboardNextStep(dashboard: MasteryDashboard | null) {
  if (!dashboard || dashboard.materials.length === 0)
    return "先添加课程资料，再回来看各项任务。";
  return "从到期或未开始的单元格进入对应任务。";
}
