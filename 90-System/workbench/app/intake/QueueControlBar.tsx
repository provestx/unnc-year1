"use client";
import { useId, type ReactNode, type RefObject } from "react";
import { ArrowUpDown, FilterX, RefreshCw, Search, X } from "lucide-react";
import type { CourseIdentity } from "../../lib/stage2-contracts";

export type QueueSortMode = "uploaded_desc" | "updated_desc" | "name_asc";

export function QueueControlBar({
  filter,
  onFilterChange,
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
  actions,
  hasRunningItems,
  runningCount,
  lastSyncedAt,
}: {
  filter: string;
  onFilterChange: (value: string) => void;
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
  actions: ReactNode;
  hasRunningItems: boolean;
  runningCount: number;
  lastSyncedAt: string | null;
}) {
  const searchId = useId();
  const statusId = useId();
  const courseId = useId();
  const sortId = useId();

  return (
    <div className="processing-deck">
      <div className="processing-toolbar">
        <div className="processing-toolbar-filters">
          <div className="processing-search-field">
            <label htmlFor={searchId} className="processing-sr-only">
              搜索文件名或课程
            </label>
            <Search
              size={15}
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
                if (event.key === "Escape" && searchQuery) {
                  event.preventDefault();
                  onSearchChange("");
                }
              }}
              placeholder="搜索文件名或课程… (按 / 聚焦)"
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
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>

          <label htmlFor={statusId} className="processing-select-field">
            <span>查看状态</span>
            <select
              id={statusId}
              value={filter}
              onChange={(event) => onFilterChange(event.target.value)}
            >
              <option value="all">全部资料</option>
              <option value="active">排队与处理中</option>
              <option value="attention">需要处理</option>
              <option value="archived">已归档</option>
              <option value="deleted">已移入回收站</option>
              <option value="cancelled">已取消处理</option>
            </select>
          </label>

          {courseOptions.length > 1 && (
            <label htmlFor={courseId} className="processing-select-field">
              <span>课程</span>
              <select
                id={courseId}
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
            <ArrowUpDown size={14} aria-hidden="true" />
            <span className="processing-sr-only">排序方式</span>
            <select
              id={sortId}
              value={sortMode}
              onChange={(event) =>
                onSortModeChange(event.target.value as QueueSortMode)
              }
            >
              <option value="uploaded_desc">按上传时间</option>
              <option value="updated_desc">按最近更新</option>
              <option value="name_asc">按文件名 A–Z</option>
            </select>
          </label>
        </div>

        <div className="processing-toolbar-actions">{actions}</div>
      </div>

      {(hasRunningItems || lastSyncedAt || hasActiveFilters) && (
        <div className="processing-status-bar">
          <div className="processing-sync-meta">
            {hasRunningItems && (
              <span className="processing-sync-active">
                <RefreshCw size={12} className="spin" aria-hidden="true" />
                {`后台处理中（${runningCount} 份），每 6 秒自动同步`}
              </span>
            )}
            {lastSyncedAt && (
              <span className="processing-sync-time">
                {`上次同步 ${lastSyncedAt}`}
              </span>
            )}
          </div>
          {hasActiveFilters && (
            <div className="processing-filter-status">
              <span>{`已筛选：显示 ${visibleCount} / ${totalCount} 份`}</span>
              <button
                type="button"
                className="processing-reset-link"
                onClick={onResetFilters}
              >
                <FilterX size={13} aria-hidden="true" />
                重置筛选
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
