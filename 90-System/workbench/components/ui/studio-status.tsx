import * as React from "react"
import { cn } from "@/lib/utils"

export type StatusTone =
  | "neutral"
  | "primary"
  | "rubric"
  | "success"
  | "warning"
  | "danger"

export interface StatusPillProps extends React.ComponentProps<"span"> {
  tone?: StatusTone
  size?: "sm" | "md"
  dot?: boolean
}

export function StatusPill({
  tone = "neutral",
  size = "sm",
  dot = false,
  className,
  children,
  ...props
}: StatusPillProps) {
  return (
    <span
      data-slot="status-pill"
      data-tone={tone}
      data-size={size}
      className={cn("studio-status-pill", className)}
      {...props}
    >
      {dot ? <span className="studio-status-pill-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}

export interface StudioCalloutProps
  extends Omit<React.ComponentProps<"div">, "title"> {
  tone?: "info" | "ai" | "success" | "warning" | "danger"
  title?: React.ReactNode
  actions?: React.ReactNode
}

export function StudioCallout({
  tone = "info",
  title,
  actions,
  className,
  children,
  role,
  ...props
}: StudioCalloutProps) {
  const resolvedRole =
    role ?? (tone === "danger" ? "alert" : tone === "warning" ? "status" : undefined)
  return (
    <div
      data-slot="studio-callout"
      data-tone={tone}
      role={resolvedRole}
      className={cn("studio-callout", className)}
      {...props}
    >
      {title ? <p className="studio-callout-title">{title}</p> : null}
      {children ? <div className="studio-callout-body">{children}</div> : null}
      {actions ? <div className="studio-callout-actions">{actions}</div> : null}
    </div>
  )
}

export interface StudioEmptyStateProps
  extends Omit<React.ComponentProps<"div">, "title"> {
  /** Enforces distinct copy & actions for first-time, filter-empty, all-done, or unavailable views. */
  kind?: "first-time" | "no-match" | "all-done" | "unavailable"
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  secondaryAction?: React.ReactNode
}

export function StudioEmptyState({
  kind = "first-time",
  icon,
  title,
  description,
  action,
  secondaryAction,
  className,
  ...props
}: StudioEmptyStateProps) {
  return (
    <div
      data-slot="studio-empty-state"
      data-kind={kind}
      className={cn("studio-empty-state", className)}
      {...props}
    >
      {icon ? (
        <span className="studio-empty-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <h3 className="studio-empty-title">{title}</h3>
      {description ? <p className="studio-empty-desc">{description}</p> : null}
      {action || secondaryAction ? (
        <div className="studio-empty-actions">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  )
}
