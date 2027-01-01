"use client";

import { useCallback, useId, useState } from "react";
import { canUseIntake } from "../lib/intake/client";
import { CourseCreator } from "./intake/CourseCreator";
import type { CoursesView } from "./courses-view";

type Props = Parameters<typeof CoursesView>[0];

// This path must not import the full catalog, task editor or file readers.
// Keep the original course mutation, draft protection and workspace portal.
export function CourseRecovery({
  principal,
  csrfToken,
  privateCourses = [],
  location,
  navigate,
  onCourseCreated,
  onChanged,
  onMaterialSlot,
  onProtectionChange,
  retry,
}: Props & { retry: () => void }) {
  const id = useId();
  const [dirty, setDirty] = useState(false);
  const draft = useCallback(
    (content: string) => {
      setDirty(Boolean(content));
      onProtectionChange?.(Boolean(content), content ? [{ id, content }] : []);
    },
    [id, onProtectionChange],
  );
  const selected = privateCourses.find((c) => c.courseId === location.course);
  const open = (course: string) =>
    navigate({
      course,
      ctab: "materials",
      file: "",
      mid: "",
      page: 1,
      fpage: 1,
      tdetail: "",
    });
  const writable =
    principal?.kind === "account" &&
    csrfToken &&
    canUseIntake(principal, "own:uploads:write");
  return (
    <section className="course-recovery" aria-label="简版课程目录">
      <div className="course-recovery-status">
        <span role="status">完整目录未能加载，已切换到简版。</span>
        <button type="button" disabled={dirty} onClick={retry}>
          重新加载完整目录
        </button>
      </div>
      {privateCourses.length > 0 && (
        <label>
          选择课程
          <select
            disabled={dirty}
            value={selected?.courseId ?? ""}
            onChange={(e) => open(e.target.value)}
          >
            <option value="">课程列表</option>
            {privateCourses.map((c) => (
              <option key={c.courseId} value={c.courseId}>
                {c.name} {c.code}
              </option>
            ))}
          </select>
        </label>
      )}
      {selected && location.ctab === "materials" ? (
        <div ref={onMaterialSlot} className="course-materials-slot" />
      ) : selected ? (
        <button type="button" onClick={() => open(selected.courseId)}>
          打开课程资料
        </button>
      ) : location.course ? (
        <div>
          <p role="status">暂未找到所选课程，请核对课程列表。</p>
          <button type="button" onClick={() => open("")}>
            返回课程列表
          </button>
        </div>
      ) : writable ? (
        <CourseCreator
          key={principal.accountId}
          accountId={principal.accountId}
          csrfToken={csrfToken}
          onDraftChange={draft}
          onCreated={(course) => {
            draft("");
            onCourseCreated?.();
            onChanged?.();
            open(course.courseId);
          }}
        />
      ) : null}
      <p className="muted">
        如果你正在使用微信且资料仍无法打开，请先保存草稿，再从右上角菜单选择“在浏览器打开”。
      </p>
    </section>
  );
}
