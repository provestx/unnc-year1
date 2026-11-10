"use client";
import { DisclosureSummary } from "./disclosure-summary";

import { useEffect, useRef } from "react";
import { ArrowUpRight, BookOpen, Check } from "lucide-react";
import "./course-picker.css";

type CourseOption = {
  id: string;
  name: string;
  code?: string;
  semester?: string;
};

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
  const cards = (
    <div
      className="course-grid course-picker-grid"
      role="group"
      aria-label="选择课程"
    >
      {courses.map((course) => {
        const active = course.id === selectedId;
        const code = course.code?.trim();
        return (
          <button
            type="button"
            key={course.id}
            data-course-id={course.id}
            className="course-card course-picker-card"
            aria-pressed={active}
            onClick={() => {
              if ((active || onSelect(course.id)) && disclosure.current)
                disclosure.current.open = false;
            }}
          >
            <span className="course-picker-card-top">
              <span className="course-picker-icon" aria-hidden="true">
                <BookOpen size={21} strokeWidth={1.7} />
              </span>
              {active && (
                <span className="course-picker-selected">
                  <Check size={14} aria-hidden="true" />
                  已选择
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
            {code &&
              code.toLowerCase() !== course.name.trim().toLowerCase() && (
                <span className="course-picker-code">课程代码 {code}</span>
              )}
            {course.semester && <span>{course.semester}</span>}
            <span className="course-picker-action">
              {active ? "当前课程" : "进入课程"}
              <ArrowUpRight size={17} aria-hidden="true" />
            </span>
          </button>
        );
      })}
    </div>
  );
  return selected ? (
    <details
      ref={disclosure}
      className="course-picker course-picker-disclosure"
      open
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
