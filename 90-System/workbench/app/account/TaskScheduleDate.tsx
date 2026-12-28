"use client";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

// Native date controls emit a valid change for each keyboard-edited segment,
// even when the user has not yet finished changing the month, day or year.
export function TaskScheduleDate({
  label,
  initialDate = "",
  disabled,
  onEdit,
  onSave,
}: {
  label: string;
  initialDate?: string;
  disabled: boolean;
  onEdit?: () => void;
  onSave: (date: string) => void;
}) {
  const id = useId();
  const keyboard = useRef(false);
  const [date, setDate] = useState(initialDate);
  const [manual, setManual] = useState(false);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="date"
        required
        disabled={disabled}
        value={date}
        aria-describedby={id + "-hint"}
        onPointerDown={() => {
          keyboard.current = false;
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && manual) {
            event.preventDefault();
            event.stopPropagation();
            if (event.currentTarget.reportValidity())
              onSave(event.currentTarget.value);
          } else if (
            ["F4", " "].includes(event.key) ||
            (event.altKey && event.key === "ArrowDown")
          ) {
            keyboard.current = false;
          } else if (
            /^[0-9]$/.test(event.key) ||
            [
              "ArrowUp",
              "ArrowDown",
              "PageUp",
              "PageDown",
              "Delete",
              "Backspace",
              "Home",
              "End",
            ].includes(event.key)
          ) {
            keyboard.current = true;
          }
        }}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setDate(next);
          setManual(keyboard.current);
          if (keyboard.current) onEdit?.();
          else if (next && event.currentTarget.validity.valid) onSave(next);
        }}
      />
      <small id={id + "-hint"}>
        北京时间 ·{" "}
        {manual
          ? "输入完成后按 Enter 或选择保存日期。"
          : "在日历中选中日期后自动保存。"}
      </small>
      {manual && (
        <Button
          type="button"
          disabled={!date || disabled}
          onClick={() => onSave(date)}
        >
          保存日期
        </Button>
      )}
    </>
  );
}
