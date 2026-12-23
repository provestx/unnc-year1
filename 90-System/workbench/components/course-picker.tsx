"use client";
import { courseTone, CourseSprig } from "@/components/course-sprig";
import { DisclosureSummary } from "./disclosure-summary";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, BookOpen, Check } from "lucide-react";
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
      if (element.open && !element.contains(event.target as Node))
        element.open = false;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.isComposing || !element.open || event.key !== "Escape") return;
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
  const matches = courses.filter((course) =>
    [course.name, course.code, course.semester]
      .join(" ")
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const cards = (
    <>
      {courses.length > 0 && (
        <input
          className="folio-search"
          type="search"
          placeholder="搜索课程、代码或学期"
          aria-label="搜索课程、代码或学期"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {courses.length > 0 && !matches.length && (
        <p role="status">没有匹配的课程。</p>
      )}
      <div
        className="course-grid course-picker-grid"
        role="group"
        aria-label="选择课程"
      >
        {matches.map((course) => {
          const active = course.id === selectedId;
          const code = course.code?.trim();
          const semesterLabel = formatSemesterLabel(course.semester);
          const tone = courseTone(course.id);
          return (
            <button
              type="button"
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
            >
              <CourseSprig tone={tone} />
              <span className="course-folio-body">
                <span className="course-picker-card-top">
                  {code &&
                    code.toLowerCase() !== course.name.trim().toLowerCase() && (
                      <span className="course-picker-code">{code}</span>
                    )}
                  {active && (
                    <span className="course-picker-selected">
                      <Check size={14} aria-hidden="true" />
                      当前课程
                    </span>
                  )}
                </span>
                <span
                  className="course-picker-card-title"
                  role="heading"
                  aria-level={2}
                >
                  {course.name}
                </span>
                {semesterLabel && (
                  <span className="course-picker-semester">
                    {semesterLabel}
                  </span>
                )}
                <span className="course-picker-action">
                  {active ? "正在浏览" : "翻开课程资料"}
                  <ArrowUpRight size={16} aria-hidden="true" />
                </span>
              </span>
            </button>
          );
        })}
      </div>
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
