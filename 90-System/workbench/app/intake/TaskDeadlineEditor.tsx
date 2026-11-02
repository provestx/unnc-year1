"use client";

import { useState } from "react";
import type { TaskDraft } from "../../lib/stage2-contracts";
import {
  deadlineFields,
  deadlineValue,
  deadlineEditValue,
  type DeadlineFields,
} from "../../lib/intake/deadline-input";

type Deadline = TaskDraft["deadline"];
const basisLabels: Record<Deadline["basis"], string> = {
  source: "资料中提供的截止时间",
  proposed: "自己设定的截止时间",
  none: "没有截止时间",
  needs_confirmation: "截止时间待确认",
};

export function TaskDeadlineEditor({
  deadline,
  original,
  onChange,
  compact = false,
  showValidation = false,
}: {
  deadline: Deadline;
  original?: Deadline;
  compact?: boolean;
  showValidation?: boolean;
  onChange: (deadline: Deadline) => void;
}) {
  const [fields, setFields] = useState(() => deadlineFields(deadline.value));
  const disabled =
    deadline.basis === "none" || deadline.basis === "needs_confirmation";
  const update = (patch: Partial<DeadlineFields>) => {
    const next = { ...fields, ...patch };
    setFields(next);
    onChange({ basis: "proposed", value: deadlineEditValue(next) });
  };
  const changed =
    original &&
    (deadline.basis !== original.basis || deadline.value !== original.value);
  return (
    <>
      <label>
        截止时间如何确定
        <select
          aria-label="截止时间如何确定"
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
            <option value="source">资料中提供的截止时间</option>
          )}
          <option value="proposed">自己设定的截止时间</option>
          <option value="none">没有截止时间</option>
          <option value="needs_confirmation">截止时间待确认</option>
        </select>
      </label>
      <label>
        截止日期
        <input
          type="date"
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
      <p className="intake-help intake-wide" role="status">
        {!disabled && `时间偏移：UTC${fields.offset}。`}
        {!disabled &&
          fields.time.length > 5 &&
          `当前完整时间：${fields.time}。`}
        {changed
          ? `依据已变更：${basisLabels[original.basis]} → ${basisLabels[deadline.basis]}。`
          : `当前依据：${basisLabels[deadline.basis]}。`}
        {deadline.basis === "proposed" &&
          (compact
            ? "按个人计划保存，原材料引用保留。"
            : "日期或时间经你修改，按个人计划保存；原材料引用保留。")}
        {deadline.basis === "proposed" &&
          !deadlineValue(fields) &&
          "请补全有效的日期与时间后保存。"}
      </p>
    </>
  );
}
