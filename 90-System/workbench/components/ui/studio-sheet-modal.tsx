"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"

export interface StudioResponsiveSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  size?: "sm" | "md" | "lg" | "reader"
  mobilePresentation?: "bottom-sheet" | "dialog"
  closeButtonLabel?: string
  footer?: React.ReactNode
  className?: string
  bodyClassName?: string
  children: React.ReactNode
}

/**
 * Centered Warm Ivory modal on desktop; docks cleanly to the bottom edge with
 * safe-area padding & internal scroll body on mobile (<= 767px).
 */
export function StudioResponsiveSheet({
  open,
  onOpenChange,
  title,
  description,
  size = "md",
  mobilePresentation = "bottom-sheet",
  closeButtonLabel = "关闭",
  footer,
  className,
  bodyClassName,
  children,
}: StudioResponsiveSheetProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-size={size}
        data-mobile={mobilePresentation}
        {...(description ? {} : { "aria-describedby": undefined })}
        closeButtonLabel={closeButtonLabel}
        className={cn("studio-responsive-sheet", className)}
      >
        <DialogHeader className="studio-sheet-header">
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        <div className={cn("studio-sheet-body", bodyClassName)}>{children}</div>
        {footer ? (
          <DialogFooter className="studio-sheet-footer">{footer}</DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export interface StudioCompanionDrawerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  headerActions?: React.ReactNode
  onCloseAutoFocus?: React.ComponentProps<typeof SheetContent>["onCloseAutoFocus"]
  width?: "standard" | "wide"
  closeButtonLabel?: string
  className?: string
  children: React.ReactNode
}

/**
 * Opaque warm-porcelain side companion drawer (starts below desktop studio bar;
 * becomes a full-width mobile bottom sheet on <= 767px). Zero glass blur.
 */
export function StudioCompanionDrawer({
  open,
  onOpenChange,
  title,
  description,
  headerActions,
  width = "standard",
  onCloseAutoFocus,
  closeButtonLabel = "关闭详情面板",
  className,
  children,
}: StudioCompanionDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        onCloseAutoFocus={onCloseAutoFocus}
        data-width={width}
        {...(description ? {} : { "aria-describedby": undefined })}
        closeButtonLabel={closeButtonLabel}
        className={cn("studio-companion-drawer", className)}
      >
        <SheetHeader className="studio-companion-header">
          <div className="min-w-0 flex-1">
            <SheetTitle className="font-serif text-lg font-bold text-foreground">
              {title}
            </SheetTitle>
            {description ? (
              <SheetDescription className="mt-1 text-xs leading-relaxed">
                {description}
              </SheetDescription>
            ) : null}
          </div>
          {headerActions ? (
            <div className="flex shrink-0 items-center gap-2">
              {headerActions}
            </div>
          ) : null}
        </SheetHeader>
        <div className="studio-companion-body">{children}</div>
      </SheetContent>
    </Sheet>
  )
}
