import type { CourseIdentity } from "../stage2-contracts";

const termLabels: Record<CourseIdentity["term"], string> = {
  semester_1: "第一学期",
  semester_2: "第二学期",
  summer: "暑期",
  other: "学期未指定",
};
export function coursePeriod(
  course: Pick<CourseIdentity, "academicYear" | "term">,
): string {
  return `${course.academicYear} · ${termLabels[course.term]}`;
}
