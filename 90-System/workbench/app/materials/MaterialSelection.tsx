"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import { ControlIcon } from "../../components/control-icon";
import "./material-selection.css";

// Selection belongs to the filtered result, never to the cached library or URL.
export function useMaterialSelection(
  scope: string,
  ids: string[],
  temporaryHidden: ReadonlySet<string> = new Set(),
) {
  const [selection, setSelection] = useState({ scope, ids: [] as string[] });
  const visible = new Set(ids);
  const selected =
    selection.scope === scope
      ? selection.ids.filter((id) => visible.has(id))
      : [];
  // An optimistic row is absent only visually. Preserve its selection until
  // its result is known; actual removals and a new explicit selection still clear it.
  const retained = selection.ids.filter(
    (id) => visible.has(id) || temporaryHidden.has(id),
  );
  if (selection.scope !== scope) {
    setSelection({ scope, ids: [] });
  } else if (retained.length !== selection.ids.length)
    setSelection({ scope, ids: retained });
  return {
    selected,
    toggle(id: string) {
      setSelection((current) => ({
        scope,
        ids: selected.includes(id)
          ? current.ids.filter((value) => value !== id)
          : [...selected, id],
      }));
    },
    selectAll() {
      setSelection({ scope, ids: selected.length === ids.length ? [] : ids });
    },
    remove(id: string) {
      setSelection((current) => ({
        ...current,
        ids: current.ids.filter((value) => value !== id),
      }));
    },
    clear() {
      setSelection({ scope, ids: [] });
    },
  };
}

export function MaterialSelectionBar({
  total,
  selected,
  disabled,
  onAll,
  onClear,
  children,
}: {
  total: number;
  selected: number;
  disabled: boolean;
  onAll: () => void;
  onClear: () => void;
  children: ReactNode;
}) {
  const checkbox = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (checkbox.current)
      checkbox.current.indeterminate = selected > 0 && selected < total;
  }, [selected, total]);
  if (total === 0) return null;
  return (
    <div
      className="material-selection-bar"
      role="group"
      aria-label="当前筛选范围批量操作"
    >
      <label className="material-selection-check">
        <input
          ref={checkbox}
          type="checkbox"
          checked={total > 0 && selected === total}
          disabled={disabled || total === 0}
          onChange={onAll}
        />
        全选已加载的 {total} 份资料
      </label>
      <span aria-live="polite">已选 {selected} 份</span>
      <button
        type="button"
        disabled={disabled || selected === 0}
        onClick={onClear}
      >
        <ControlIcon icon={X} />
        取消选择
      </button>
      {children}
      <small>翻页保留选择，切换课程或筛选范围会清空选择。</small>
    </div>
  );
}

export function MaterialSelectionCheckbox({
  name,
  checked,
  disabled,
  onChange,
}: {
  name: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <label className="material-selection-check material-row-check">
      <input
        type="checkbox"
        aria-label={`选择${name}`}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </label>
  );
}
