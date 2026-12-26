"use client";
import { CourseFolioItem } from "@/components/ui/studio";
import { matchesWords, searchWords } from "../lib/catalog-search";
import { courseTone, CourseSprig } from "@/components/course-sprig";
import { DisclosureSummary } from "./disclosure-summary";

import { ListPagination } from "../app/list-pagination";
import { useRetainedState } from "../hooks/use-retained-state";
import { useEffect, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import "./course-picker.css";

type CourseOption = {
  id: string;
  name: string;
  code?: string;
  semester?: string;
};

function formatSemesterLabel(semester?: string): string {
  const value = semester?.trim();
  if (!value) return "";
  if (/^\d+$/.test(value)) return `第 ${value} 学期`;
  return value;
}

export function CoursePicker({
  courses,
  selectedId,
  catalog,
  onSelect,
}: {
  courses: readonly CourseOption[];
  selectedId?: string;
  catalog?: {
    id: string;
    open: boolean;
    query: string;
    setQuery: (value: string) => void;
    close: () => void;
  };
  onSelect: (id: string) => boolean;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const element = disclosure.current;
    if (!element) return;
    const closeIfOutside = (event: MouseEvent) => {
      if (element.open && !element.contains(event.target as Node))
        element.open = false;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        !element.open ||
        event.key !== "Escape" ||
        !element.contains(event.target as Node)
      )
        return;
      element.open = false;
      element.querySelector("summary")?.focus();
    };
    document.addEventListener("click", closeIfOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("click", closeIfOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);
  const selected = courses.find((course) => course.id === selectedId);
  // Keep the switcher's transient filter separate from the catalog the
  // learner returns to. A narrowed catalog must not hide switch targets.
  const [switchQuery, setSwitchQuery] = useState("");
  const query = catalog?.query ?? switchQuery;
  const setQuery = catalog?.setQuery ?? setSwitchQuery;
  const [cursor, setCursor] = useRetainedState(
    catalog ? "ui:catalog:page" : "ui:catalog:switch-page",
    { query: "", page: 1 },
  );
  const search = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const words = searchWords(query);
  const matches = courses.filter((course) =>
    matchesWords(
      words,
      course.name,
      course.code,
      course.semester,
      formatSemesterLabel(course.semester),
    ),
  );
  const size = 6;
  const page =
    cursor.query === query
      ? Math.min(cursor.page, Math.max(1, Math.ceil(matches.length / size)))
      : 1;
  const cards = (
    <>
      {courses.length > 0 && (
        <input
          className="folio-search"
          id={catalog?.id}
          data-expanded={catalog?.open}
          type="search"
          placeholder="搜索课程、代码或学期"
          aria-label="搜索课程、代码或学期"
          ref={search}
          value={query}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229 ||
              event.altKey ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey
            )
              return;
            const first = grid.current?.querySelector("button");
            if (
              event.key === "Enter" &&
              !event.repeat &&
              matches.length === 1
            ) {
              event.preventDefault();
              first?.click();
            } else if (event.key === "ArrowDown" && first) {
              event.preventDefault();
              first.focus();
            } else if (event.key === "Escape" && (query || catalog?.open)) {
              event.preventDefault();
              if (query) setQuery("");
              else catalog?.close();
            }
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setCursor({ query: event.target.value, page: 1 });
          }}
        />
      )}
      {courses.length > 0 && !matches.length && (
        <div>
          <p role="status">没有匹配的课程。</p>
          <button
            type="button"
            className="course-picker-action"
            onClick={() => {
              setQuery("");
              search.current?.focus();
            }}
          >
            清除课程搜索
          </button>
        </div>
      )}
      <div
        ref={grid}
        className="course-grid course-picker-grid"
        role="group"
        aria-label="选择课程"
      >
        {matches.slice((page - 1) * size, page * size).map((course) => {
          const active = course.id === selectedId;
          const code = course.code?.trim();
          const semesterLabel = formatSemesterLabel(course.semester);
          const tone = courseTone(course.id);
          return (
            <CourseFolioItem
              selected={active}
              compact={!!selected}
              toneIndex={([0, 1, 2, 3, 4, 5] as const)[tone % 6]}
              title={
                <span
                  className="course-picker-card-title"
                  role="heading"
                  aria-level={2}
                >
                  {course.name}
                </span>
              }
              code={
                code &&
                code.toLowerCase() !== course.name.trim().toLowerCase() ? (
                  <span className="course-picker-code">{code}</span>
                ) : null
              }
              semester={
                semesterLabel && (
                  <span className="course-picker-semester">
                    {semesterLabel}
                  </span>
                )
              }
              actionLabel={
                active ? (
                  <span className="course-picker-action">正在浏览</span>
                ) : undefined
              }
              sprig={<CourseSprig tone={tone} />}
              key={course.id}
              data-course-id={course.id}
              data-spine-tone={tone}
              className="course-card course-picker-card"
              aria-pressed={active}
              onClick={() => {
                if ((active || onSelect(course.id)) && disclosure.current) {
                  disclosure.current.open = false;
                  disclosure.current.querySelector("summary")?.focus();
                  setQuery("");
                }
              }}
            />
          );
        })}
      </div>
      {matches.length > size && (
        <ListPagination
          label="课程翻页"
          page={page}
          pageSize={size}
          total={matches.length}
          onPage={(page) => {
            setCursor({ query, page });
            requestAnimationFrame(() => {
              const first = grid.current?.querySelector("button");
              first?.focus({ preventScroll: true });
              first?.scrollIntoView({ block: "center" });
            });
          }}
        />
      )}
    </>
  );
  return selected ? (
    <details
      ref={disclosure}
      className="course-picker course-picker-disclosure"
    >
      <DisclosureSummary aria-label={`切换课程：${selected.name}`}>
        <BookOpen size={18} aria-hidden="true" />
        <strong>{selected.name}</strong>
        <span>切换课程</span>
      </DisclosureSummary>
      {cards}
    </details>
  ) : (
    <div className="course-picker">{cards}</div>
  );
}
