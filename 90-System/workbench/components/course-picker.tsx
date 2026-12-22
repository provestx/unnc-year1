"use client";
import { DisclosureSummary } from "./disclosure-summary";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpen, Search } from "lucide-react";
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
  onSelect,
}: {
  courses: readonly CourseOption[];
  selectedId?: string;
  onSelect: (id: string) => boolean;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const element = disclosure.current;
    if (!element) return;
    const closeIfOutside = (event: MouseEvent) => {
      if (element.open && !event.composedPath().includes(element))
        element.open = false;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (!element.open || event.key !== "Escape") return;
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
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const semesters = [
    ...new Set(
      courses.map((c) => formatSemesterLabel(c.semester)).filter(Boolean),
    ),
  ];
  const semester = semesters.includes(term) ? term : "";
  const keyword = query.trim().toLowerCase();
  const results = courses.filter(
    (c) =>
      (!semester || formatSemesterLabel(c.semester) === semester) &&
      [c.name, c.code].some((value) => value?.toLowerCase().includes(keyword)),
  );
  const cards = (
    <div className="course-directory">
      {courses.length > 0 && (
        <div className="directory-search">
          <label>
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索课程"
              placeholder="搜索课程名称或代码"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {semesters.length > 0 && (
            <select
              aria-label="学期筛选"
              value={semester}
              onChange={(e) => setTerm(e.target.value)}
            >
              <option value="">全部学期</option>
              {semesters.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          )}
          <span role="status">{results.length} 门课程</span>
        </div>
      )}
      {results.length ? (
        <div className="course-picker-grid" role="group" aria-label="选择课程">
          <div className="directory-head" aria-hidden="true">
            <span>课程名称</span>
            <span>课程代码</span>
            <span>学期</span>
            <span>资料</span>
          </div>
          {results.map((course) => (
            <button
              key={course.id}
              type="button"
              data-course-id={course.id}
              className="course-card course-picker-card"
              aria-pressed={course.id === selectedId}
              onClick={() => {
                if (
                  (course.id === selectedId || onSelect(course.id)) &&
                  disclosure.current
                )
                  disclosure.current.open = false;
              }}
            >
              <span
                className="course-picker-card-title"
                role="heading"
                aria-level={2}
              >
                {course.name}
              </span>
              <span className="course-picker-code">
                {course.code?.trim() || "—"}
              </span>
              <span>{formatSemesterLabel(course.semester) || "未设学期"}</span>
              <span className="course-picker-action">
                {course.id === selectedId ? "当前课程" : "查看资料"}
                <ArrowRight size={15} aria-hidden="true" />
              </span>
            </button>
          ))}
        </div>
      ) : courses.length > 0 ? (
        <div className="directory-empty">
          没有符合条件的课程。
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setTerm("");
            }}
          >
            清除筛选
          </button>
        </div>
      ) : null}
    </div>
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
