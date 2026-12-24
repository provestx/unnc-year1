"use client"

import * as React from "react"
import { ChevronDown, SlidersHorizontal } from "lucide-react"
import { cn } from "@/lib/utils"

export interface SegmentedOption<T extends string = string> {
  id: T
  label: React.ReactNode
  count?: number | string
  icon?: React.ReactNode
  disabled?: boolean
}

export interface SegmentedControlProps<T extends string = string>
  extends Omit<React.ComponentProps<"div">, "onChange"> {
  label: string
  options: readonly SegmentedOption<T>[]
  value: T
  onValueChange: (next: T) => void
  variant?: "underline" | "pill"
  fullWidthMobile?: boolean
}

export function SegmentedControl<T extends string = string>({
  label,
  options,
  value,
  onValueChange,
  variant = "underline",
  fullWidthMobile = true,
  className,
  ...props
}: SegmentedControlProps<T>) {
  return (
    <div
      data-slot="segmented-control"
      data-variant={variant}
      data-full-mobile={fullWidthMobile ? "true" : "false"}
      role="group"
      aria-label={label}
      className={cn("studio-segmented", className)}
      {...props}
    >
      {options.map((option) => {
        const active = option.id === value
        return (
          <button
            key={option.id}
            type="button"
            disabled={option.disabled}
            aria-pressed={active}
            className="studio-segmented-btn"
            onClick={() => {
              if (!option.disabled && !active) onValueChange(option.id)
            }}
          >
            {option.icon}
            <span>{option.label}</span>
            {option.count !== undefined ? (
              <span className="studio-segmented-count">{option.count}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

export interface StudioFilterBarProps extends React.ComponentProps<"div"> {
  search?: React.ReactNode
  filters?: React.ReactNode
  summary?: React.ReactNode
  actions?: React.ReactNode
  collapsibleMobile?: boolean
  mobileLabel?: string
  defaultExpandedMobile?: boolean
}

export function StudioFilterBar({
  search,
  filters,
  summary,
  actions,
  collapsibleMobile = true,
  mobileLabel = "筛选与搜索",
  defaultExpandedMobile = false,
  className,
  ...props
}: StudioFilterBarProps) {
  const [expanded, setExpanded] = React.useState(defaultExpandedMobile)
  const controlsId = React.useId()

  return (
    <div
      data-slot="studio-filter-bar"
      data-collapsible-mobile={collapsibleMobile ? "true" : "false"}
      data-expanded={expanded ? "true" : "false"}
      className={cn("studio-filter-bar", className)}
      {...props}
    >
      {collapsibleMobile ? (
        <button
          type="button"
          className="studio-filter-mobile-toggle"
          aria-expanded={expanded}
          aria-controls={controlsId}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="inline-flex items-center gap-2">
            <SlidersHorizontal className="size-4" aria-hidden="true" />
            <span>{mobileLabel}</span>
          </span>
          <ChevronDown
            className={cn(
              "size-4 transition-transform duration-150 motion-reduce:transition-none",
              expanded && "rotate-180"
            )}
            aria-hidden="true"
          />
        </button>
      ) : null}

      <div id={controlsId} className="studio-filter-row">
        {search ? <div className="studio-filter-search">{search}</div> : null}
        {filters ? (
          <div className="studio-filter-controls">{filters}</div>
        ) : null}
      </div>

      {summary || actions ? (
        <div className="studio-filter-meta">
          <div>{summary}</div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
    </div>
  )
}

export interface StudioDisclosureProps
  extends Omit<React.ComponentProps<"details">, "title"> {
  summary: React.ReactNode
  badge?: React.ReactNode
  variant?: "line" | "card" | "subtle"
}

export function StudioDisclosure({
  summary,
  badge,
  variant = "line",
  className,
  children,
  ...props
}: StudioDisclosureProps) {
  return (
    <details
      data-slot="studio-disclosure"
      data-variant={variant}
      className={cn("studio-disclosure", className)}
      {...props}
    >
      <summary>
        <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
          <span>{summary}</span>
          {badge}
        </span>
        <ChevronDown
          className="studio-disclosure-chevron size-4"
          aria-hidden="true"
        />
      </summary>
      <div className="studio-disclosure-body">{children}</div>
    </details>
  )
}

export interface StudioActionBarProps extends React.ComponentProps<"div"> {
  sticky?: "none" | "bottom" | "top"
  align?: "start" | "between" | "end"
}

export function StudioActionBar({
  sticky = "none",
  align = "between",
  className,
  ...props
}: StudioActionBarProps) {
  return (
    <div
      data-slot="studio-action-bar"
      data-sticky={sticky}
      data-align={align}
      className={cn("studio-action-bar", className)}
      {...props}
    />
  )
}
