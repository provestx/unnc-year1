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
}: {
  deadline: Deadline;
  original?: Deadline;
  compact?: boolean;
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
          value={disabled ? "" : fields.date}
          disabled={disabled}
          onChange={(event) => update({ date: event.target.value })}
        />
        {(disabled || !fields.date) && (
          <small className="intake-deadline-state">
            {disabled ? "当前不填写" : "尚未选择日期"}
          </small>
        )}
      </label>
      <label>
        截止时间
        <input
          type="time"
          className="intake-deadline-input"
          data-empty={disabled || !fields.time}
          step="60"
          value={disabled ? "" : fields.time.slice(0, 5)}
          disabled={disabled}
          onChange={(event) => update({ time: event.target.value })}
        />
        {(disabled || !fields.time) && (
          <small className="intake-deadline-state">
            {disabled ? "当前不填写" : "尚未选择时间"}
          </small>
        )}
      </label>
      <details className="intake-review-info intake-wide intake-deadline-zone">
        <summary>时区：UTC{fields.offset}</summary>
        <label>
          截止时区（UTC 偏移）
          <select
            aria-label="截止时区（UTC 偏移）"
            value={fields.offset}
            disabled={disabled}
            onChange={(event) => update({ offset: event.target.value })}
          >
            {!deadlineOffsets.includes(fields.offset) && (
              <option value={fields.offset}>UTC{fields.offset}</option>
            )}
            {[
              "+08:00",
              ...deadlineOffsets.filter((offset) => offset !== "+08:00"),
            ].map((offset) => (
              <option key={offset} value={offset}>
                UTC{offset}
              </option>
            ))}
          </select>
        </label>

        <p className="intake-help">如有夏令时，请选择截止当天的偏移。</p>
      </details>
      <p className="intake-help intake-wide" role="status">
        {changed
          ? `依据已变更：${basisLabels[original.basis]} → ${basisLabels[deadline.basis]}。`
          : `当前依据：${basisLabels[deadline.basis]}。`}
        {deadline.basis === "proposed" &&
          (compact
            ? "按个人计划保存，原材料引用保留。"
            : "日期、时间或时区经你修改，按个人计划保存；原材料引用保留。")}
        {deadline.basis === "proposed" &&
          !deadlineValue(fields) &&
          "请补全有效的日期与时间后保存。"}
        {!disabled && !compact && "如有夏令时，请选择截止当天的偏移。"}
      </p>
    </>
  );
}
