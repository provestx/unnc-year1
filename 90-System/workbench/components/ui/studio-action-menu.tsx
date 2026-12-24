"use client"

import * as React from "react"
import { MoreHorizontal } from "lucide-react"
import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu"

export interface StudioActionMenuItem {
  id: string
  label: React.ReactNode
  icon?: React.ReactNode
  tone?: "default" | "danger"
  disabled?: boolean
  title?: string
  separatorBefore?: boolean
  onSelect: () => void
}

export interface StudioActionMenuProps {
  items: readonly StudioActionMenuItem[]
  triggerLabel?: string
  triggerText?: React.ReactNode
  align?: "start" | "center" | "end"
  size?: "sm" | "md"
  className?: string
  contentClassName?: string
}

export function StudioActionMenu({
  items,
  triggerLabel = "更多操作",
  triggerText,
  align = "end",
  size = "md",
  className,
  contentClassName,
}: StudioActionMenuProps) {
  if (!items.length) return null

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-slot="studio-action-menu-trigger"
          data-size={size}
          aria-label={triggerLabel}
          title={triggerLabel}
          className={cn("studio-action-menu-trigger", className)}
        >
          {triggerText ? (
            <>
              <span>{triggerText}</span>
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </>
          ) : (
            <MoreHorizontal className="size-4" aria-hidden="true" />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className={cn("studio-action-menu-content", contentClassName)}
      >
        {items.map((item, index) => (
          <React.Fragment key={item.id}>
            {item.separatorBefore && index > 0 ? (
              <DropdownMenuSeparator />
            ) : null}
            <DropdownMenuItem
              variant={item.tone === "danger" ? "destructive" : "default"}
              disabled={item.disabled}
              title={item.title}
              onSelect={() => {
                if (!item.disabled) item.onSelect()
              }}
              className="studio-action-menu-item"
            >
              {item.icon}
              <span>{item.label}</span>
            </DropdownMenuItem>
          </React.Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
