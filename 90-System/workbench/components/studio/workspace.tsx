"use client";
import {
  StudioMasthead,
  StudioSection,
  SegmentedControl,
} from "@/components/ui/studio";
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
    <StudioMasthead
      hidden={hidden}
      illustration="tower"
      className="studio-flow-header"
      headingAs="div"
      title={
        <div className={today ? "page-heading today-heading" : "page-heading"}>
          {context}
          {title}
        </div>
      }
      actions={actions}
    />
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
    <StudioSection
      className={"studio-flow-panel " + className}
      surface="sheet"
      titleId={id}
      title={title}
      meta={context}
      action={actions}
    >
      {children}
    </StudioSection>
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
    <SegmentedControl
      label={label}
      className={"studio-flow-choice " + className}
      variant="pill"
      value={value}
      onValueChange={onChange}
      options={options.map(
        ({ value: id, label, icon: Icon, count, detail }) => ({
          id,
          disabled,
          label: (
            <>
              {label}
              {detail && <small aria-hidden="true">{detail}</small>}
            </>
          ),
          count,
          icon: Icon ? <Icon size={17} aria-hidden="true" /> : undefined,
        }),
      )}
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
    />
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
