import * as React from "react"
import { cn } from "@/lib/utils"

export interface StudioLedgerProps extends React.ComponentProps<"ul"> {
  divided?: boolean
  dense?: boolean
}

export function StudioLedger({
  divided = true,
  dense = false,
  className,
  ...props
}: StudioLedgerProps) {
  return (
    <ul
      data-slot="studio-ledger"
      data-divided={divided ? "true" : "false"}
      data-dense={dense ? "true" : "false"}
      className={cn("studio-ledger", className)}
      {...props}
    />
  )
}

export interface StudioLedgerRowProps
  extends Omit<React.ComponentProps<"li">, "title"> {
  leading?: React.ReactNode
  title: React.ReactNode
  badge?: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  interactive?: boolean
  active?: boolean
  tone?: "default" | "accent" | "muted"
}

export function StudioLedgerRow({
  leading,
  title,
  badge,
  meta,
  actions,
  interactive = false,
  active = false,
  tone = "default",
  className,
  children,
  ...props
}: StudioLedgerRowProps) {
  return (
    <li
      data-slot="studio-ledger-row"
      data-interactive={interactive ? "true" : "false"}
      data-active={active ? "true" : "false"}
      data-tone={tone}
      className={cn("studio-ledger-row", className)}
      {...props}
    >
      {leading ? <div className="studio-ledger-leading">{leading}</div> : null}
      <div className="studio-ledger-body">
        <div className="studio-ledger-headline">
          <div className="studio-ledger-title">{title}</div>
          {badge}
        </div>
        {meta ? <div className="studio-ledger-meta">{meta}</div> : null}
        {children}
      </div>
      {actions ? <div className="studio-ledger-actions">{actions}</div> : null}
    </li>
  )
}

export interface StudioMetricBarProps extends React.ComponentProps<"div"> {
  columns?: 2 | 3 | 4 | 5
}

export function StudioMetricBar({
  columns = 3,
  className,
  style,
  ...props
}: StudioMetricBarProps) {
  return (
    <div
      data-slot="studio-metric-bar"
      className={cn("studio-metric-bar", className)}
      style={{ "--metric-cols": columns, ...style } as React.CSSProperties}
      {...props}
    />
  )
}

export interface StudioMetricCellProps extends React.ComponentProps<"div"> {
  label: React.ReactNode
  value: React.ReactNode
  unit?: React.ReactNode
  icon?: React.ReactNode
  hint?: React.ReactNode
  tone?: "default" | "primary" | "teal" | "amber" | "danger"
}

export function StudioMetricCell({
  label,
  value,
  unit,
  icon,
  hint,
  tone = "default",
  className,
  ...props
}: StudioMetricCellProps) {
  return (
    <div
      data-slot="studio-metric-cell"
      data-tone={tone}
      className={cn("studio-metric-cell", className)}
      {...props}
    >
      <span className="studio-metric-label">
        {icon}
        <span>{label}</span>
      </span>
      <strong className="studio-metric-value">
        {value}
        {unit ? <span className="studio-metric-unit">{unit}</span> : null}
      </strong>
      {hint ? <p className="studio-metric-hint">{hint}</p> : null}
    </div>
  )
}
