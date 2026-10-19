import type {
  AiDraft,
  CourseIdentity,
  IntakeReviewReason,
} from "../stage2-contracts";

export const intakeReviewMessages: Record<IntakeReviewReason, string> = {
  CONFIDENCE_MEDIUM: "分类把握为中等，按当前归档规则需要你核对。",
  CONFIDENCE_LOW: "分类把握较低，需要你核对资料分类。",
  MODEL_NOTES: "识别结果附有提示，需要核对下方保留的原始提示。",
  SOURCE_EVIDENCE: "缺少可核对的分类依据，需要人工确认资料来源。",
  COURSE_SUGGESTION: "识别提出了另一课程建议，需要你核对归属。",
  COURSE_CONFLICT: "识别课程与上传时所选课程不一致。",
  YEAR_CONFLICT: "识别学年与上传时所选课程不一致。",
  TERM_CONFLICT: "识别学期与上传时所选课程不一致。",
  TASK_SELECTION: "识别到待办，需由你选择并确认，系统不会自动新增。",
};

// Reasons describe the automatic gate, including the bounded metadata-only case.
// Free-text model notes stay intact and are never classified by their wording.
export function intakeReviewReasons(
  draft: AiDraft,
  selected?: Pick<CourseIdentity, "courseId"> &
    Partial<Pick<CourseIdentity, "academicYear" | "term">>,
): IntakeReviewReason[] {
  const reasons: IntakeReviewReason[] = [];
  const c = draft.classification;
  const metadataOnly =
    c.confidence === "medium" &&
    c.confidenceReason === "missing_course_metadata" &&
    selected !== undefined &&
    c.courseId === selected.courseId &&
    (c.academicYear === null || c.term === null);
  if (c.confidence === "medium" && !metadataOnly)
    reasons.push("CONFIDENCE_MEDIUM");
  if (c.courseSuggestion) reasons.push("COURSE_SUGGESTION");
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
