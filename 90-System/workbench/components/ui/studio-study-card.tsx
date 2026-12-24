"use client"

import * as React from "react"
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"

export interface CourseFolioItemProps
  extends Omit<React.ComponentProps<"button">, "title"> {
  title: React.ReactNode
  code?: React.ReactNode
  semester?: React.ReactNode
  toneIndex?: 0 | 1 | 2 | 3 | 4 | 5
  sprig?: React.ReactNode
  selected?: boolean
  compact?: boolean
  actionLabel?: React.ReactNode
}

export function CourseFolioItem({
  title,
  code,
  semester,
  toneIndex = 3,
  sprig,
  selected = false,
  compact = false,
  actionLabel,
  className,
  ...props
}: CourseFolioItemProps) {
  return (
    <button
      type="button"
      data-slot="course-folio-item"
      data-tone={toneIndex}
      data-compact={compact ? "true" : "false"}
      aria-pressed={selected || undefined}
      className={cn("studio-course-folio", className)}
      {...props}
    >
      <span className="studio-course-folio-sprig" aria-hidden="true">
        {sprig}
      </span>
      <span className="studio-course-folio-body min-w-0">
        {code ? <span className="studio-course-folio-code">{code}</span> : null}
        <span className="studio-course-folio-title">{title}</span>
        {semester ? (
          <span className="studio-course-folio-meta">{semester}</span>
        ) : null}
      </span>
      <span className="studio-course-folio-action">
        {actionLabel ? <span>{actionLabel}</span> : null}
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </span>
    </button>
  )
}

export interface QuestionSheetProps extends React.ComponentProps<"article"> {
  indexLabel: React.ReactNode
  prompt: React.ReactNode
  sourceBadge?: React.ReactNode
  statusBadge?: React.ReactNode
  footer?: React.ReactNode
}

export function QuestionSheet({
  indexLabel,
  prompt,
  sourceBadge,
  statusBadge,
  footer,
  className,
  children,
  ...props
}: QuestionSheetProps) {
  return (
    <article
      data-slot="question-sheet"
      className={cn("studio-question-sheet", className)}
      {...props}
    >
      <div className="studio-question-prompt-card">
        <div className="studio-question-meta">
          <span>{indexLabel}</span>
          {statusBadge}
        </div>
        <div className="studio-question-body">{prompt}</div>
        {sourceBadge ? <div className="mt-3">{sourceBadge}</div> : null}
      </div>
      {children}
      {footer}
    </article>
  )
}

export function RuledTextarea({
  className,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="ruled-textarea"
      className={cn("studio-ruled-textarea", className)}
      {...props}
    />
  )
}

export interface IndexCardDeckProps extends React.ComponentProps<"div"> {
  label: string
  counter: React.ReactNode
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  onFirst?: () => void
  onLast?: () => void
  meta?: React.ReactNode
}

export function IndexCardDeck({
  label,
  counter,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onFirst,
  onLast,
  meta,
  className,
  children,
  onKeyDown,
  ...props
}: IndexCardDeckProps) {
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    if (
      event.defaultPrevented || event.nativeEvent.isComposing ||
      event.target !== event.currentTarget ||
      event.altKey || event.metaKey || event.ctrlKey || event.shiftKey
    ) return
    if (event.key === "ArrowLeft" && hasPrev) {
      event.preventDefault()
      onPrev()
    } else if (event.key === "ArrowRight" && hasNext) {
      event.preventDefault()
      onNext()
    } else if (event.key === "Home" && onFirst) {
      event.preventDefault()
      onFirst()
    } else if (event.key === "End" && onLast) {
      event.preventDefault()
      onLast()
    }
  }

  return (
    <div
      data-slot="index-card-deck"
      role="region"
      aria-label={label}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className={cn("studio-index-deck", className)}
      {...props}
    >
      <div className="studio-index-deck-bar">
        <span>{label}</span>
        <output className="studio-index-deck-counter">{counter}</output>
        <button
          type="button"
          className="studio-index-deck-nav"
          aria-label="上一张"
          disabled={!hasPrev}
          onClick={onPrev}
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="studio-index-deck-nav"
          aria-label="下一张"
          disabled={!hasNext}
          onClick={onNext}
        >
          <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div>{children}</div>
      {meta ? <div className="studio-index-deck-meta">{meta}</div> : null}
    </div>
  )
}
