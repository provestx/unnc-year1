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
  source: "材料中的截止",
  proposed: "我的计划",
  none: "无截止",
  needs_confirmation: "尚待确认",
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
        截止性质
        <select
          aria-label="截止性质"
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
            <option value="source">材料中的截止</option>
          )}
          <option value="proposed">我的计划</option>
          <option value="none">无截止</option>
          <option value="needs_confirmation">尚待确认</option>
        </select>
      </label>
      <label>
        截止日期
        <input
          type="date"
          value={fields.date}
          disabled={disabled}
          onChange={(event) => update({ date: event.target.value })}
        />
      </label>
      <label>
        截止时间
        <input
          type="time"
          step="0.001"
          value={fields.time}
          disabled={disabled}
          onChange={(event) => update({ time: event.target.value })}
        />
      </label>
      {compact ? (
        <details className="intake-review-info intake-wide intake-deadline-zone">
          <summary>
            时区：UTC{fields.offset}
            {fields.offset === "+08:00" ? "（北京时间）" : ""}
          </summary>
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
              {deadlineOffsets.map((offset) => (
                <option key={offset} value={offset}>
                  UTC{offset}
                  {offset === "+08:00" ? "（北京时间）" : ""}
                </option>
              ))}
            </select>
          </label>

          <p className="intake-help">
            固定 UTC 偏移；有夏令时的地区请选择截止当天适用的偏移。
          </p>
        </details>
      ) : (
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
            {deadlineOffsets.map((offset) => (
              <option key={offset} value={offset}>
                UTC{offset}
                {offset === "+08:00" ? "（北京时间）" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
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
        {!disabled &&
          !compact &&
          "时区使用固定 UTC 偏移；有夏令时的地区请选择截止当天适用的偏移。"}
      </p>
    </>
  );
}
