import { validDate } from "./tasks.mjs";

export const siteTaskFields = [
  "title",
  "due",
  "start",
  "courseIds",
  "completed",
  "type",
  "optional",
  "archived",
  "notes",
];
const relationKey = (value) =>
  typeof value === "string"
    ? value
        .replaceAll("-", "")
        .toLowerCase()
        .match(/[a-f0-9]{32}/)?.[0] || ""
    : "";
const retainedRelation = (value) =>
  typeof value === "string" &&
  /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(
    value,
  );

// Website relations use the course's own ID. An unmapped historical relation
// may be retained unchanged, but cannot attach a task to an unknown course.
export function siteCourseIds(task, courses) {
  const known = new Set(courses.map((course) => course.id)),
    ids = Array.isArray(task.courseIds)
      ? task.courseIds
      : Array.isArray(task.courses)
        ? task.courses
        : task.course
          ? [task.course]
          : [];
  return [
    ...new Set(
      ids.map((id) => {
        if (known.has(id)) return id;
        const relation = relationKey(id),
          matches = relation
            ? courses.filter(
                (course) => relationKey(course.notion) === relation,
              )
            : [];
        return matches.length === 1 ? matches[0].id : id;
      }),
    ),
  ].sort();
}

/** @param {{courseIds?: string[], courses?: string[], course?: string | null} | null} [existing] */
export function sitePatchValues(
  patch,
  courses,
  create = false,
  existing = null,
) {
  if (
    !patch ||
    typeof patch !== "object" ||
    Array.isArray(patch) ||
    Object.keys(patch).some((key) => !siteTaskFields.includes(key))
  )
    throw new Error("任务字段无效");
  const result = {},
    known = new Set(courses.map((course) => course.id)),
    retained = new Set(existing ? siteCourseIds(existing, courses) : []);
  for (const [key, value] of Object.entries(patch)) {
    if (key === "title") {
      if (typeof value !== "string" || !value.trim() || value.length > 200)
        throw new Error("请填写任务名称（最多200字）");
      result[key] = value.trim();
    } else if (key === "due" || key === "start") result[key] = validDate(value);
    else if (key === "notes") {
      if (typeof value !== "string" || value.length > 4000)
        throw new Error("备注最多4000字");
      result[key] = value;
    } else if (key === "archived") {
      if (create || typeof value !== "boolean")
        throw new Error("任务移除状态无效");
      result[key] = value;
    } else if (key === "completed" || key === "optional") {
      if (typeof value !== "boolean") throw new Error("状态无效");
      result[key] = value;
    } else if (key === "type") {
      if (!["作业", "考试", "事务", "活动"].includes(value))
        throw new Error("类型无效");
      result[key] = value;
    } else if (key === "courseIds") {
      if (
        !Array.isArray(value) ||
        value.length > 8 ||
        value.some(
          (id) =>
            typeof id !== "string" ||
            (!known.has(id) && (!retained.has(id) || !retainedRelation(id))),
        )
      )
        throw new Error("请选择此空间已有的课程");
      // Legacy relation IDs are accepted only as the same retained mapping.
      const unknown = value.filter((id) => !known.has(id)).sort(),
        previousUnknown = [...retained].filter((id) => !known.has(id)).sort();
      if (
        unknown.length &&
        JSON.stringify([...new Set(unknown)]) !==
          JSON.stringify(previousUnknown)
      )
        throw new Error("旧课程关联只能原样保留，请选择已有课程重新关联");
      result[key] = [...new Set(value)].sort();
    }
  }
  if (create && (!result.title || !("due" in result)))
    throw new Error("新任务须填写名称与截止；确无截止请选择无");
  if (!Object.keys(result).length) throw new Error("没有任务改动");
  return result;
}
