"use client";

import { useState } from "react";
import type { TaskDraft } from "../../lib/stage2-contracts";
import {
  deadlineFields,
  deadlineOffsets,
  deadlineValue,
  deadlineEditValue,
  type DeadlineFields,
} from "../../lib/intake/deadline-input";

type Deadline = TaskDraft["deadline"];
export function TaskDeadlineEditor({
  deadline,
  original,
  onChange,
  showValidation = false,
}: {
  deadline: Deadline;
  original?: Deadline;
  compact?: boolean;
  showValidation?: boolean;
  onChange: (deadline: Deadline) => void;
}) {
  const [fields, setFields] = useState(() => deadlineFields(deadline.value));
  const hasSeconds = Number(fields.time.slice(6)) > 0;
  const disabled =
    deadline.basis === "none" || deadline.basis === "needs_confirmation";
  const update = (patch: Partial<DeadlineFields>) => {
    const next = { ...fields, ...patch };
    setFields(next);
    onChange({ basis: "proposed", value: deadlineEditValue(next) });
  };
  return (
    <>
      <label>
        时间类型
        <select
          aria-label="时间类型"
          value={deadline.basis}
          onChange={(event) => {
            const basis = event.target.value as Deadline["basis"];
            if (basis === "source" && original?.basis === "source") {
              setFields(deadlineFields(original.value));
              onChange({ ...original });
            } else {
              onChange({
                basis,
                value: basis === "proposed" ? deadlineEditValue(fields) : null,
              });
            }
          }}
        >
          {original?.basis === "source" && (
            <option value="source">来自课件</option>
          )}
          <option value="proposed">自设截止</option>
          <option value="none">暂不设定</option>
          <option value="needs_confirmation">待确认</option>
        </select>
      </label>
      <label>
        截止日期 <small>{fields.offset==="+08:00"?"北京时间":`UTC${fields.offset}`}</small>
        <input
          aria-label="截止日期" type="date"
          className="intake-deadline-input"
          data-empty={disabled || !fields.date}
          aria-invalid={showValidation && !disabled && !fields.date}
          value={disabled ? "" : fields.date}
          disabled={disabled}
          onChange={(event) => update({ date: event.target.value })}
        />
        {showValidation && !disabled && !fields.date && (
          <span className="danger" role="alert">
            请选择截止日期
          </span>
        )}
      </label>
      <label>
        截止时间
        <input
          type="time"
          className="intake-deadline-input"
          data-empty={disabled || !fields.time}
          aria-invalid={showValidation && !disabled && !fields.time}
          step="60"
          value={disabled ? "" : fields.time.slice(0, 5)}
          disabled={disabled}
          onChange={(event) => update({ time: event.target.value })}
        />
        {showValidation && !disabled && !fields.time && (
          <span className="danger" role="alert">
            请选择截止时间
          </span>
        )}
      </label>
      {!disabled && (
        <details className="intake-deadline-zone intake-wide">
          <summary>更改时区</summary>
          <select
            aria-label="截止时区（UTC 偏移）"
            value={fields.offset}
            onChange={(event) => update({ offset: event.target.value })}
          >
            {[...new Set([...deadlineOffsets, fields.offset])].map((offset) => (
              <option key={offset} value={offset}>
                {offset === "+08:00" ? "北京时间" : `UTC${offset}`}
              </option>
            ))}
          </select>
        </details>
      )}
      {!disabled &&
        (deadline.basis === "proposed" ||
          fields.offset !== "+08:00" ||
          hasSeconds) && (
          <p className="intake-help intake-wide" role="status">
            {fields.offset !== "+08:00" && `时区为 UTC${fields.offset}。`}
            {hasSeconds && `截止时间为 ${fields.time}。`}
            {deadline.basis === "proposed" &&
              (deadlineValue(fields)
                ? "自设时间将按个人计划保存。"
                : "请补全有效的日期与时间后保存。")}
          </p>
        )}
    </>
  );
}
