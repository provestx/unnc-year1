"use client"

import * as React from "react"
import { FileImage, FileSpreadsheet, FileText, Presentation } from "lucide-react"
import { cn } from "@/lib/utils"

export interface FileTypeEmblemProps extends React.ComponentProps<"span"> {
  filename: string
  size?: "sm" | "md"
}

function classifyFileExtension(filename: string) {
  const raw = filename.includes(".")
    ? filename.split(".").pop()!.toUpperCase().slice(0, 4)
    : "FILE"
  const lower = raw.toLowerCase()
  if (lower === "pdf") return { label: "PDF", tone: "rubric" as const, Icon: FileText }
  if (["doc", "docx", "rtf"].includes(lower))
    return { label: raw, tone: "primary" as const, Icon: FileText }
  if (["ppt", "pptx", "key"].includes(lower))
    return { label: raw, tone: "amber" as const, Icon: Presentation }
  if (["png", "jpg", "jpeg", "webp", "gif", "heic"].includes(lower))
    return { label: raw, tone: "teal" as const, Icon: FileImage }
  if (["xls", "xlsx", "csv"].includes(lower))
    return { label: raw, tone: "teal" as const, Icon: FileSpreadsheet }
  return { label: raw, tone: "neutral" as const, Icon: FileText }
}

export function FileTypeEmblem({
  filename,
  size = "md",
  className,
  ...props
}: FileTypeEmblemProps) {
  const { label, tone, Icon } = classifyFileExtension(filename)
  return (
    <span
      data-slot="file-type-emblem"
      data-tone={tone}
      data-size={size}
      aria-hidden="true"
      className={cn("studio-file-emblem", className)}
      {...props}
    >
      <Icon className="studio-file-emblem-icon" size={size === "sm" ? 13 : 15} />
      <span className="studio-file-emblem-ext">{label}</span>
    </span>
  )
}

export interface QueueSummaryTabItem {
  id: string
  label: string
  count: number
  tone?: "default" | "primary" | "teal" | "amber" | "danger"
}

export interface QueueSummaryTabsProps
  extends Omit<React.ComponentProps<"div">, "onChange"> {
  items: readonly QueueSummaryTabItem[]
  value: string
  onValueChange: (id: string) => void
  label?: string
}

export function QueueSummaryTabs({
  items,
  value,
  onValueChange,
  label = "已读取的资料状态",
  className,
  ...props
}: QueueSummaryTabsProps) {
  return (
    <div
      data-slot="queue-summary-tabs"
      role="group"
      aria-label={label}
      className={cn("studio-queue-summary", className)}
      {...props}
    >
      {items.map((item) => {
        const active = item.id === value
        return (
          <button
            key={item.id}
            type="button"
            data-tone={item.tone ?? "default"}
            data-active={active ? "true" : "false"}
            aria-label={`${item.label} ${item.count}`}
            aria-pressed={active}
            className="studio-queue-summary-tab"
            onClick={() => onValueChange(item.id)}
          >
            <span className="studio-queue-summary-label">{item.label}</span>
            <strong className="studio-queue-summary-count">{item.count}</strong>
          </button>
        )
      })}
    </div>
  )
}

export type QueueCardTone = "neutral" | "active" | "attention" | "danger" | "ready"

export interface QueueCardShellProps extends React.ComponentProps<"li"> {
  tone?: QueueCardTone
  compact?: boolean
  highlighted?: boolean
}

export function QueueCardShell({
  tone = "neutral",
  compact = false,
  highlighted = false,
  className,
  ...props
}: QueueCardShellProps) {
  return (
    <li
      data-slot="queue-card-shell"
      data-queue-tone={tone}
      data-compact={compact ? "true" : "false"}
      data-highlighted={highlighted ? "true" : "false"}
      className={cn("studio-queue-card", className)}
      {...props}
    />
  )
}
