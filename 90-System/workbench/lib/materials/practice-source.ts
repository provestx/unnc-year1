import type { CourseIdentity } from "../stage2-contracts";
import type { OwnedMaterial } from "./display";
import { materialsForCourse } from "./display";

export type PracticeSourceReady =
  "questions" | "page_text" | "empty_questions" | "none";
export type PracticeSelectMode = "recall" | "drill";

export function practiceSourceReady(
  hasQuestions: boolean,
  hasPageText: boolean,
  questionAttemptFinished = false,
): PracticeSourceReady {
  if (hasQuestions) return "questions";
  if (questionAttemptFinished) return "empty_questions";
  if (hasPageText) return "page_text";
  return "none";
}

export function practiceSourceScore(
  ready: PracticeSourceReady | undefined,
  mode: PracticeSelectMode,
) {
  if (ready === "questions") return 2;
  if (ready === "page_text" || ready === "empty_questions")
    return mode === "drill" ? 0 : 1;
  if (ready === "none") return -1;
  return 0;
}

export function rankPracticeMaterials(
  items: readonly OwnedMaterial[],
  mode: PracticeSelectMode,
): OwnedMaterial[] {
  return [...items].sort((left, right) => {
    const delta =
      practiceSourceScore(right.sourceReady, mode) -
      practiceSourceScore(left.sourceReady, mode);
    if (delta) return delta;
    return right.committedAt.localeCompare(left.committedAt);
  });
}

export function boundPracticeMaterialId(
  requestedMaterialVersionId?: string | null,
  retainedOtherMaterialVersionId?: string | null,
) {
  if (!requestedMaterialVersionId) return undefined;
  if (
    retainedOtherMaterialVersionId &&
    retainedOtherMaterialVersionId !== requestedMaterialVersionId
  )
    return requestedMaterialVersionId;
  return requestedMaterialVersionId;
}

export function resolvePracticeWorkspaceSource(input: {
  presentation: string;
  practiceMode: PracticeSelectMode;
  practiceSessionId?: string;
  practiceMaterialVersionId?: string;
  selectedMaterialVersionId?: string | null;
  receiptMaterialVersionId?: string | null;
  verifiedSessionMaterialId?: string;
}) {
  if (input.presentation !== "practice" || input.practiceMode !== "recall")
    return undefined;
  const requested = boundPracticeMaterialId(
    input.practiceMaterialVersionId,
    input.selectedMaterialVersionId ?? input.receiptMaterialVersionId,
  );
  if (requested) return requested;
  if (input.practiceMaterialVersionId) return undefined;
  if (!input.practiceSessionId) return undefined;
  return input.verifiedSessionMaterialId;
}

export function preferredPracticeMaterial(
  items: readonly OwnedMaterial[],
  mode: PracticeSelectMode,
): OwnedMaterial | null {
  const ranked = rankPracticeMaterials(items, mode);
  const top = ranked[0];
  if (!top) return null;
  if (mode === "drill") return top.sourceReady === "questions" ? top : null;
  if (
    top.sourceReady !== "questions" &&
    top.sourceReady !== "page_text" &&
    top.sourceReady !== "empty_questions"
  )
    return null;
  return top;
}

export function practiceLaunchState(
  item: OwnedMaterial,
  learningEnabled: boolean,
) {
  if (!item.courseId)
    return { ready: false as const, reason: "课程归属尚未确认" };
  if (!learningEnabled)
    return { ready: false as const, reason: "当前练习入口不可用" };
  if (item.sourceReady && item.sourceReady !== "questions")
    return {
      ready: false as const,
      reason:
        item.sourceReady === "empty_questions"
          ? "这份资料还没有练习题"
          : item.sourceReady === "page_text"
            ? "先生成练习题后再练"
            : "没有可提取文字，需补识别",
    };
  return { ready: true as const, reason: "已选定此资料" };
}

export function practiceMaterialLabel(
  item: OwnedMaterial,
  courseName?: string,
) {
  const name = item.displayName ?? item.filename;
  const tagged =
    item.sourceReady === "none"
      ? `${name}（没有可提取文字，需补识别）`
      : item.sourceReady === "page_text"
        ? `${name}（有正文，待生成练习题）`
        : item.sourceReady === "empty_questions"
          ? `${name}（已识别，无可用练习题）`
          : name;
  return courseName ? `${courseName} · ${tagged}` : tagged;
}

export function practiceMaterialsByCourse(
  items: readonly OwnedMaterial[],
  courses: readonly CourseIdentity[],
  courseId: string,
): OwnedMaterial[] {
  return courseId === "all" ? [...items] : materialsForCourse(items, courseId);
}

export function courseNameForMaterial(
  item: OwnedMaterial,
  courses: readonly CourseIdentity[],
) {
  return courses.find((course) => course.courseId === item.courseId)?.name;
}

export function groupPracticeMaterialsByCourse(
  items: readonly OwnedMaterial[],
  courses: readonly CourseIdentity[],
  mode: PracticeSelectMode,
) {
  const groups = new Map<string, OwnedMaterial[]>();
  for (const item of items) {
    const courseId = item.courseId ?? "";
    const current = groups.get(courseId);
    if (current) current.push(item);
    else groups.set(courseId, [item]);
  }
  return [...groups.entries()]
    .map(([courseId, groupItems]) => ({
      courseId,
      name:
        courses.find((course) => course.courseId === courseId)?.name ??
        "未分课程",
      items: rankPracticeMaterials(groupItems, mode),
    }))
    .sort((left, right) => {
      const delta =
        practiceSourceScore(right.items[0]?.sourceReady, mode) -
        practiceSourceScore(left.items[0]?.sourceReady, mode);
      if (delta) return delta;
      return (right.items[0]?.committedAt ?? "").localeCompare(
        left.items[0]?.committedAt ?? "",
      );
    });
}
