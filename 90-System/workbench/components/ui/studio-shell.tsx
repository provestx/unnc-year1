import * as React from "react"
import { cn } from "@/lib/utils"

export interface StudioPageProps extends React.ComponentProps<"div"> {
  /** Spatial width container: default (1200px), wide (1320px), reading (780px), form (680px). */
  variant?: "default" | "wide" | "reading" | "form"
  /** Reserves `--workbench-dock-space` clearance on mobile viewports. */
  dockSafe?: boolean
}

export function StudioPage({
  variant = "default",
  dockSafe = true,
  className,
  ...props
}: StudioPageProps) {
  return (
    <div
      data-slot="studio-page"
      data-variant={variant}
      data-dock-safe={dockSafe ? "true" : "false"}
      className={cn("studio-page", className)}
      {...props}
    />
  )
}

export interface StudioMastheadProps
  extends Omit<React.ComponentProps<"header">, "title"> {
  title: React.ReactNode
  eyebrow?: React.ReactNode
  subtitle?: React.ReactNode
  actions?: React.ReactNode
  /** Displays the Ningbo campus clock-tower architectural line-art watermark. */
  illustration?: "tower" | "none"
  headingAs?: "h1" | "h2" | "div"
  titleId?: string
}

export function StudioMasthead({
  title,
  eyebrow,
  subtitle,
  actions,
  illustration = "none",
  headingAs = "h1",
  titleId,
  className,
  ...props
}: StudioMastheadProps) {
  const Heading = headingAs
  return (
    <header
      data-slot="studio-masthead"
      data-illustration={illustration}
      className={cn("studio-masthead", className)}
      {...props}
    >
      <div className="studio-masthead-copy">
        {eyebrow ? <p className="studio-masthead-eyebrow">{eyebrow}</p> : null}
        <Heading id={titleId} className="studio-masthead-title">
          {title}
        </Heading>
        {subtitle ? (
          <p className="studio-masthead-subtitle">{subtitle}</p>
        ) : null}
      </div>
      {actions ? <div className="studio-masthead-actions">{actions}</div> : null}
    </header>
  )
}

export interface StudioSplitLayoutProps extends React.ComponentProps<"div"> {
  /** Desktop 2-column proportion; collapses to 1 column below 981px. */
  ratio?: "calendar" | "desk" | "launchpad" | "catalog" | "equal"
  asideDivider?: boolean
  stickyAside?: boolean
  mobileFlat?: boolean
  primary: React.ReactNode
  aside: React.ReactNode
}

export function StudioSplitLayout({
  ratio = "desk",
  asideDivider = true,
  stickyAside = false,
  mobileFlat = false,
  primary,
  aside,
  className,
  ...props
}: StudioSplitLayoutProps) {
  return (
    <div
      data-slot="studio-split"
      data-ratio={ratio}
      data-aside-divider={asideDivider ? "true" : "false"}
      data-sticky-aside={stickyAside ? "true" : "false"}
      data-mobile-flat={mobileFlat ? "true" : "false"}
      className={cn("studio-split", className)}
      {...props}
    >
      <div className="studio-split-primary">{primary}</div>
      <div className="studio-split-aside">{aside}</div>
    </div>
  )
}

export interface StudioSectionProps
  extends Omit<React.ComponentProps<"section">, "title"> {
  title?: React.ReactNode
  meta?: React.ReactNode
  action?: React.ReactNode
  surface?: "folio" | "sheet" | "tint"
  accent?: "none" | "ink" | "rubric" | "teal"
  headingAs?: "h2" | "h3"
  titleId?: string
}

export function StudioSection({
  title,
  meta,
  action,
  surface = "folio",
  accent = "none",
  headingAs = "h2",
  titleId,
  className,
  children,
  ...props
}: StudioSectionProps) {
  const Heading = headingAs
  return (
    <section
      data-slot="studio-section"
      data-surface={surface}
      data-accent={accent}
      aria-labelledby={titleId}
      className={cn("studio-section", className)}
      {...props}
    >
      {title || meta || action ? (
        <div className="studio-section-header">
          <div className="studio-section-title-group">
            {title ? (
              <Heading id={titleId} className="studio-section-title">
                {title}
              </Heading>
            ) : null}
            {meta ? <span className="studio-section-meta">{meta}</span> : null}
          </div>
          {action ? <div className="studio-section-action">{action}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  )
}
