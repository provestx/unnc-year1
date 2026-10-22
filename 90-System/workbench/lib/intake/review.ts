import type {
  AiDraft,
  CourseIdentity,
  IntakeReviewReason,
} from "../stage2-contracts";

export const intakeReviewMessages: Record<IntakeReviewReason, string> = {
  CONFIDENCE_MEDIUM: "请核对资料分类。",
  CONFIDENCE_LOW: "分类把握较低，请核对。",
  MODEL_NOTES: "请核对下方识别提示。",
  SOURCE_EVIDENCE: "分类依据不足，请确认资料来源。",
  COURSE_CONFLICT: "识别课程与上传时所选课程不一致。",
  YEAR_CONFLICT: "识别学年与上传时所选课程不一致。",
  TERM_CONFLICT: "识别学期与上传时所选课程不一致。",
  TASK_SELECTION: "请选择要保存的待办。",
};

// Reasons describe the existing gate; they do not grant automatic approval.
// Free-text model notes stay intact and are never classified by their wording.
export function intakeReviewReasons(
  draft: AiDraft,
  selected?: Pick<CourseIdentity, "courseId"> &
    Partial<Pick<CourseIdentity, "academicYear" | "term">>,
): IntakeReviewReason[] {
  const reasons: IntakeReviewReason[] = [];
  const c = draft.classification;
  if (c.confidence === "medium") reasons.push("CONFIDENCE_MEDIUM");
  if (c.confidence === "low") reasons.push("CONFIDENCE_LOW");
  if (draft.warnings.length) reasons.push("MODEL_NOTES");
  if (!c.evidence.length) reasons.push("SOURCE_EVIDENCE");
  if (selected) {
    if (c.courseId !== null && c.courseId !== selected.courseId)
      reasons.push("COURSE_CONFLICT");
    if (
      selected.academicYear &&
      c.academicYear !== null &&
      c.academicYear !== selected.academicYear
    )
      reasons.push("YEAR_CONFLICT");
    if (selected.term && c.term !== null && c.term !== selected.term)
      reasons.push("TERM_CONFLICT");
  }
  if (draft.tasks.length) reasons.push("TASK_SELECTION");
  return reasons;
}
