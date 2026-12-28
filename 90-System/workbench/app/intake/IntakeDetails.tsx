import { deadlineFields } from "../../lib/intake/deadline-input";
import type {
  AiDraft,
  Classification,
  CourseIdentity,
  TaskDraft,
} from "../../lib/stage2-contracts";
import { DisclosureSummary } from "../../components/disclosure-summary";
export const typeLabels: Record<Classification["materialType"], string> = {
  "course-guide": "课程指南",
  lecture: "课件",
  seminar: "研讨课",
  tutorial: "辅导课",
  reading: "阅读资料",
  "my-notes": "我的笔记",
  transcript: "课堂转录",
  "coursework-brief": "作业要求",
  rubric: "评分标准",
  exam: "考试资料",
  "formula-sheet": "公式表",
  other: "其他",
};
export const taskKinds: Record<TaskDraft["kind"], string> = {
  assignment: "作业",
  quiz: "测验",
  exam: "考试",
  preparation: "准备",
  administrative: "行政事务",
  event: "活动",
  other: "其他",
};
export const terms: Record<NonNullable<Classification["term"]>, string> = {
  semester_1: "第一学期",
  semester_2: "第二学期",
  summer: "暑期",
  other: "其他学期",
};

export function IntakeTechnicalDetails({
  code,
  status,
  requestId,
}: {
  code: string;
  status?: number | null;
  requestId?: string | null;
}) {
  return (
    <details>
      <DisclosureSummary>查看技术详情</DisclosureSummary>
      <span className="intake-error-code">{code}</span>
      {status != null && <span> · HTTP {status}</span>}
      {requestId && (
        <small className="intake-error-request">错误编号：{requestId}</small>
      )}
    </details>
  );
}
function retainedDeadline(value: string) {
  const { date, time, offset } = deadlineFields(value);
  return [
    date || "日期待补充",
    time || "时间待补充",
    offset === "+08:00" ? "" : `UTC${offset}`,
  ]
    .filter(Boolean)
    .join(" ");
}
export function RetainedEdits({
  draft,
  courses,
}: {
  draft: AiDraft;
  courses: readonly CourseIdentity[];
}) {
  const c = draft.classification;
  const course = courses.find((item) => item.courseId === c.courseId);
  return (
    <details className="intake-notice">
      <DisclosureSummary>上次未确认的编辑（只读）</DisclosureSummary>
      <p>请核对后重新填写，以下内容不会自动应用。</p>
      <strong>{c.title || "未填写标题"}</strong>
      <p>
        {[
          course?.name ?? "课程待确认",
          typeLabels[c.materialType],
          c.academicYear,
          c.term && terms[c.term],
          c.officialWeek && `第 ${c.officialWeek} 周`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {draft.tasks.length > 0 && (
        <ul>
          {draft.tasks.map((t) => (
            <li key={t.draftTaskId}>
              {taskKinds[t.kind]} · {t.title || "未填写标题"} ·{" "}
              {t.deadline.value
                ? retainedDeadline(t.deadline.value)
                : t.deadline.basis === "needs_confirmation"
                  ? "截止时间待确认"
                  : "未设截止时间"}
              {t.body && (
                <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                  {t.body}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
