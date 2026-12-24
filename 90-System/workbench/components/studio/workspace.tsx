"use client";
import { useId, type ReactNode } from "react";
import { ArrowDown, type LucideIcon } from "lucide-react";

type Content = { title: ReactNode; context?: ReactNode; actions?: ReactNode };

export function WorkspaceHeader({
  title,
  context,
  actions,
  hidden,
  today,
}: Content & { hidden: boolean; today: boolean }) {
  return (
    <header className="folio-mast studio-flow-header">
      <div
        hidden={hidden}
        className={`page-heading${today ? " today-heading" : ""}`}
      >
        <div className="studio-flow-title">
          {context}
          {title}
        </div>
        {actions}
      </div>
    </header>
  );
}

export function StudyPanel({
  title,
  context,
  actions,
  children,
  className = "",
}: Content & { children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section className={"studio-flow-panel " + className} aria-labelledby={id}>
      <header className="studio-flow-panel-head">
        <div>
          <h2 id={id}>{title}</h2>
          {context && <p>{context}</p>}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

type Option<T> = {
  value: T;
  label: string;
  icon?: LucideIcon;
  count?: number;
  detail?: string;
};
export function ChoiceBar<T extends string>({
  label,
  options,
  value,
  onChange,
  className = "",
  disabled = false,
}: {
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={"studio-flow-choice " + className}
      onKeyDown={(event) => {
        if (
          event.nativeEvent.isComposing ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          event.shiftKey
        )
          return;
        const buttons = Array.from(
          event.currentTarget.querySelectorAll("button:enabled"),
        );
        const i = buttons.indexOf(event.target as HTMLButtonElement);
        if (i < 0) return;
        const moves: Record<string, number> = {
          ArrowRight: i + 1,
          ArrowLeft: i - 1,
          Home: 0,
          End: buttons.length - 1,
        };
        const next = moves[event.key];
        if (next === undefined) return;
        event.preventDefault();
        (
          buttons[(next + buttons.length) % buttons.length] as HTMLButtonElement
        ).focus();
      }}
    >
      {options.map(
        ({ value: id, label: caption, icon: Icon, count, detail }) => (
          <button
            key={id}
            type="button"
            disabled={disabled}
            aria-pressed={id === value}
            data-active={id === value}
            aria-label={detail ? caption : undefined}
            onClick={() => {
              if (value !== id) onChange(id);
            }}
          >
            {Icon && <Icon size={17} aria-hidden="true" />}
            <span>
              {caption}
              {detail && <small>{detail}</small>}
            </span>
            {count !== undefined && <b>{count}</b>}
          </button>
        ),
      )}
    </div>
  );
}

export function StepRail({
  steps,
  current,
}: {
  steps: string[];
  current: number;
}) {
  return (
    <ol aria-label="学习阶段" className="studio-flow-steps">
      {steps.map((step, index) => (
        <li
          key={step}
          aria-current={current === index ? "step" : undefined}
          data-past={index < current}
        >
          <span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
          {step}
        </li>
      ))}
    </ol>
  );
}

export function SectionJump({
  items,
  label,
}: {
  label: string;
  items: { id: string; label: string; icon: LucideIcon; detail?: string }[];
}) {
  return (
    <nav className="studio-flow-jump" aria-label={label}>
      {items.map(({ id, label, icon: Icon, detail }) => (
        <button
          type="button"
          key={id}
          onClick={() => {
            const node = document.getElementById(id);
            if (!node) return;
            node.focus({ preventScroll: true });
            node.scrollIntoView({ block: "start" });
          }}
        >
          <Icon size={18} aria-hidden="true" />
          <span>
            {label}
            {detail && <small>{detail}</small>}
          </span>
          <ArrowDown size={15} aria-hidden="true" />
        </button>
      ))}
    </nav>
  );
}
