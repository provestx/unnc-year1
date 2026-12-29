import { FileTypeEmblem } from "@/components/ui/studio";
import type { OwnedMaterial } from "../../lib/materials/display";
import type { CourseIdentity } from "../../lib/stage2-contracts";
import {
  practiceMaterialLabel,
  groupPracticeMaterialsByCourse,
} from "../../lib/materials/practice-source";
export function MaterialDirectoryLabel({
  item,
  count,
}: {
  item: OwnedMaterial;
  count?: number;
}) {
  return (
    <>
      <FileTypeEmblem
        filename={item.filename}
        className="material-file-symbol"
      />
      <span className="material-file-description">
        <strong>{item.displayName ?? item.filename}</strong>
        <small>
          {item.displayName && item.displayName !== item.filename && (
            <span>{item.filename} · </span>
          )}
          {count ? `${count} 题 · ` : ""}已保存到课程 · 北京时间{" "}
          <time dateTime={item.committedAt}>
            {new Date(item.committedAt).toLocaleDateString("zh-CN", {
              timeZone: "Asia/Shanghai",
              month: "numeric",
              day: "numeric",
            })}
          </time>
        </small>
      </span>
      <span className="material-library-open">资料详情</span>
    </>
  );
}

export function PracticeMaterialOptions({
  items,
  mode,
  courses,
  groupByCourse,
  count,
}: {
  items: readonly OwnedMaterial[];
  mode: "recall" | "drill";
  courses: readonly CourseIdentity[];
  groupByCourse: boolean;
  count?: (id: string) => number | undefined;
}) {
  const label = (item: OwnedMaterial) => {
    const n = count?.(item.materialVersionId);
    if (mode !== "drill") return practiceMaterialLabel(item);
    return (
      practiceMaterialLabel(item) +
      " · " +
      (n === undefined
        ? "错题待核对"
        : n === 0
          ? "暂无可追问的错题"
          : n + " 道错题可练")
    );
  };
  const option = (item: OwnedMaterial) => (
    <option
      key={item.materialVersionId}
      value={item.materialVersionId}
      disabled={count?.(item.materialVersionId) === 0}
    >
      {label(item)}
    </option>
  );
  if (!groupByCourse) return items.map(option);
  return groupPracticeMaterialsByCourse(items, courses, mode).map((group) => (
    <optgroup key={group.courseId || "ungrouped"} label={group.name}>
      {group.items.map(option)}
    </optgroup>
  ));
}
