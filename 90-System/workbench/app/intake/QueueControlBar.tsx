"use client";
import { useId, useState, type RefObject } from "react";
import {
  ChevronsDownUp,
  ChevronsUpDown,
  FilterX,
  SlidersHorizontal,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { CourseIdentity } from "../../lib/stage2-contracts";

export type QueueSortMode = "uploaded_desc" | "updated_desc" | "name_asc";

export function QueueControlBar({
  hidden,
  searchQuery,
  onSearchChange,
  searchInputRef,
  courseFilter,
  onCourseFilterChange,
  courseOptions,
  sortMode,
  onSortModeChange,
  hasActiveFilters,
  onResetFilters,
  totalCount,
  visibleCount,
  pendingUpload,
  hasRunningItems,
  runningCount,
  showGroupToggle,
  allGroupsExpanded,
  onToggleAllGroups,
}: {
  hidden?: boolean;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  courseFilter: string;
  onCourseFilterChange: (value: string) => void;
  courseOptions: ReadonlyArray<Pick<CourseIdentity, "courseId" | "name">>;
  sortMode: QueueSortMode;
  onSortModeChange: (value: QueueSortMode) => void;
  hasActiveFilters: boolean;
  onResetFilters: () => void;
  totalCount: number;
  visibleCount: number;
  pendingUpload?: boolean;
  hasRunningItems: boolean;
  runningCount: number;
  showGroupToggle: boolean;
  allGroupsExpanded: boolean;
  onToggleAllGroups: () => void;
}) {
  const searchId = useId();
  const [expanded, setExpanded] = useState(false);
  const advanced = courseFilter !== "all";
  const courseId = useId();
  const sortId = useId();

  return (
    <div hidden={hidden} className="processing-filter-strip">
      <span className="processing-sr-only" role="status" aria-atomic="true">
        已读取 {totalCount} 份，显示 {visibleCount} 份，处理中 {runningCount}{" "}
        份。
      </span>
      <div className="processing-toolbar-filters" data-expanded={expanded}>
        <div className="processing-search-field">
          <label htmlFor={searchId} className="processing-sr-only">
            搜索文件名或课程
          </label>
          <Search
            size={14}
            className="processing-search-icon"
            aria-hidden="true"
          />
          <input
            id={searchId}
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Escape" &&
                !event.nativeEvent.isComposing &&
                searchQuery
              ) {
                event.preventDefault();
                onSearchChange("");
              }
            }}
            placeholder="搜索文件名或课程…"
            autoComplete="off"
          />
          {searchQuery && (
            <button
              type="button"
              className="processing-search-clear"
              aria-label="清空搜索"
              onClick={() => {
                onSearchChange("");
                searchInputRef.current?.focus();
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>

        <button
          type="button"
          className="queue-filter-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          {expanded
            ? "收起"
            : advanced
              ? "已筛选"
              : sortMode !== "uploaded_desc"
                ? "已排序"
                : "筛选"}
        </button>
        {courseOptions.length > 1 && (
          <label htmlFor={courseId} className="processing-select-field">
            <span className="processing-sr-only">课程</span>
            <select
              id={courseId}
              aria-label="课程"
              value={courseFilter}
              onChange={(event) => onCourseFilterChange(event.target.value)}
            >
              <option value="all">全部课程</option>
              {courseOptions.map((course) => (
                <option key={course.courseId} value={course.courseId}>
                  {course.name}
                </option>
              ))}
            </select>
          </label>
        )}

        <label htmlFor={sortId} className="processing-select-field">
          <span className="processing-sr-only">排序方式</span>
          <select
            id={sortId}
            aria-label="排序方式"
            value={sortMode}
            onChange={(event) =>
              onSortModeChange(event.target.value as QueueSortMode)
            }
          >
            <option value="uploaded_desc">按上传时间</option>
            <option value="updated_desc">按最近更新</option>
            <option value="name_asc">按文件名</option>
          </select>
        </label>

        {hasActiveFilters && (
          <button
            type="button"
            className="processing-reset-link"
            title={`当前显示 ${visibleCount} / ${totalCount} 份`}
            onClick={onResetFilters}
          >
            <FilterX size={13} aria-hidden="true" />
            重置筛选 ({visibleCount}/{totalCount})
          </button>
        )}

        {pendingUpload && !hasRunningItems && (
          <span className="processing-sync-active">正在同步队列</span>
        )}
        {hasRunningItems && (
          <span className="processing-sync-active">
            <RefreshCw size={12} className="spin" aria-hidden="true" />
            {`${runningCount} 份处理中 · 自动同步`}
          </span>
        )}

        {showGroupToggle && (
          <button
            type="button"
            className="processing-groups-toggle"
            onClick={onToggleAllGroups}
          >
            {allGroupsExpanded ? (
              <>
                <ChevronsDownUp size={13} aria-hidden="true" />
                收起分组
              </>
            ) : (
              <>
                <ChevronsUpDown size={13} aria-hidden="true" />
                展开分组
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}
