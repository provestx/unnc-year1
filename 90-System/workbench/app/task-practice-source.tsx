"use client";
import type { TaskDetailResponse } from "@/lib/task-detail-types";
import { locationDefaults, locationHref } from "@/lib/workbench-state.mjs";

// A title is only a hint to show the missing-link explanation. It never selects
// a material, question, or session; those require owner-scoped stored links.
export function TaskPracticeSource({
  title,
  source,
  hasReview = false,
  onMaterial,
  renderRemove,
}: {
  title: string;
  source: TaskDetailResponse["source"];
  hasReview?: boolean;
  renderRemove?: (id: string, name: string) => React.ReactNode;
  onMaterial?: (materialVersionId: string, courseId: string) => void;
}) {
  const materials = source.materials ?? [];
  const hintedPractice = /^\s*practice\s*[:：]/i.test(title);
  if (source.state === "unavailable")
    return <p role="status">关联资料暂时无法读取，请稍后重试。</p>;
  if (!materials.length)
    return hintedPractice && !hasReview ? (
      <p>
        此任务尚未关联可确认的练习或课件。请查看任务正文，或在
        <a
          href={locationHref({ ...locationDefaults, view: "courses" })}
          target="_blank"
          rel="noopener noreferrer"
        >
          资料目录中查找
        </a>
        对应题目。
      </p>
    ) : null;
  return (
    <div>
      {source.materialsLimited && (
        <p role="status">
          此处每类最多读取前 20 条关联记录，可能还有更多资料未显示。
        </p>
      )}
      {materials.map((material) => (
        <div
          className="task-source-item"
          key={
            (material.origin ?? "extracted") + ":" + material.materialVersionId
          }
        >
          {material.origin === "selected" && <small>手动关联</small>}
          {material.unavailable ? (
            <span>{material.filename} · 来源不可用</span>
          ) : (
            <>
              {material.originalId ? (
                <a
                  href={
                    "/api/local/v2/materials/original?originalId=" +
                    encodeURIComponent(material.originalId) +
                    (/\.pdf$/i.test(material.filename) && material.pages.length
                      ? "#page=" + material.pages[0]
                      : "")
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  打开原资料：{material.filename}
                </a>
              ) : null}{" "}
              {material.courseId && (
                <a
                  href={locationHref({
                    ...locationDefaults,
                    view: "courses",
                    course: material.courseId,
                    mid: material.materialVersionId,
                    ctab: "materials",
                  })}
                  onClick={
                    onMaterial
                      ? (event) => {
                          if (
                            !event.metaKey &&
                            !event.ctrlKey &&
                            !event.shiftKey &&
                            !event.altKey
                          ) {
                            event.preventDefault();
                            onMaterial(
                              material.materialVersionId,
                              material.courseId!,
                            );
                          }
                        }
                      : undefined
                  }
                >
                  {material.originalId ? "在课程中查看" : material.filename}
                </a>
              )}
              {material.pages.length > 0 && (
                <small>
                  出处：
                  {material.pages
                    .map((page) =>
                      /\.pdf$/i.test(material.filename)
                        ? `第 ${page} 页`
                        : /\.pptx?$/i.test(material.filename)
                          ? `第 ${page} 张幻灯片`
                          : `位置 ${page}`,
                    )
                    .join("、")}
                </small>
              )}
            </>
          )}
          {material.origin === "selected" &&
            renderRemove?.(material.materialVersionId, material.filename)}
        </div>
      ))}
    </div>
  );
}
