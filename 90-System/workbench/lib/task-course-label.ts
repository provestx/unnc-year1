import type { Course, Task } from "./workbench-types";

const internalId =
  /^(?:site_|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|[0-9a-f]{32}$)/i;

// Display only: identifiers in saved tasks, routes and mutations stay intact.
export function taskCourseLabel(
  task: Pick<Task, "courseIds" | "courses" | "course">,
  courses: readonly Pick<Course, "id" | "name" | "code">[],
): string {
  const values = [
    ...(task.courseIds ?? []),
    ...(task.courses ?? []),
    task.course,
  ]
    .filter((value): value is string => !!value?.trim())
    .map((value) => value.trim());
  const labels: string[] = [];
  for (const value of values) {
    const matches = courses.filter((course) =>
      [course.id, course.code, course.name].some(
        (candidate) =>
          candidate?.toLocaleLowerCase() === value.toLocaleLowerCase(),
      ),
    );
    const label =
      matches.length === 1
        ? matches[0].name || matches[0].code
        : !internalId.test(value) && matches.length === 0
          ? value
          : "";
    if (label && !internalId.test(label) && !labels.includes(label))
      labels.push(label);
  }
  return (
    labels.join(" / ") || (values.length ? "课程名称待确认" : "未关联课程")
  );
}

export function taskPublicId(task: Pick<Task, "id">): string | null {
  return task.id && /^T-\d+$/i.test(task.id) ? task.id : null;
}
