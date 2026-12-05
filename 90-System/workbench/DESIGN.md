---
version: alpha
name: UNNCStudy Academic Atelier
description: >-
  Unified visual identity and UI contract for UNNCStudy across visitor entry,
  authentication pages, study workbench, and AI-powered understanding & grading
  surfaces. Combines crisp architectural slate surfaces, Nottingham Cobalt
  hierarchy, and calm luminous AI accents.
colors:
  background: "#F8FAFC"
  on-background: "#0F172A"
  surface: "#FFFFFF"
  surface-container-low: "#F1F5F9"
  surface-container: "#E2E8F0"
  surface-container-high: "#CBD5E1"
  on-surface: "#0F172A"
  on-surface-variant: "#475569"
  outline: "#94A3B8"
  outline-variant: "#E2E8F0"

  primary: "#1E3A8A"
  primary-hover: "#172554"
  on-primary: "#FFFFFF"
  primary-container: "#EFF6FF"
  on-primary-container: "#1E3A8A"

  interactive: "#2563EB"
  secondary: "#059669"
  on-secondary: "#FFFFFF"
  secondary-container: "#ECFDF5"
  on-secondary-container: "#065F46"

  warning: "#D97706"
  warning-container: "#FFFBEB"
  on-warning-container: "#92400E"

  error: "#E11D48"
  on-error: "#FFFFFF"
  error-container: "#FFF1F2"
  on-error-container: "#9F1239"

  ai-glow-start: "#2563EB"
  ai-glow-mid: "#4F46E5"
  ai-glow-end: "#0EA5E9"
typography:
  display-lg:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 44px
    fontWeight: "700"
    lineHeight: 1.15
    letterSpacing: -0.03em
  headline-md:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 22px
    fontWeight: "650"
    lineHeight: 1.3
    letterSpacing: -0.02em
  title-sm:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 16px
    fontWeight: "600"
    lineHeight: 1.4
  body-md:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 15px
    fontWeight: "400"
    lineHeight: 1.65
  label-sm:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 13px
    fontWeight: "500"
    lineHeight: 1.35
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  card-padding: 20px
  touch-min: 44px
rounded:
  sm: 6px
  DEFAULT: 8px
  md: 12px
  lg: 16px
  full: 9999px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.DEFAULT}"
    height: 40px
    padding: 0 16px
  button-secondary:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.DEFAULT}"
    height: 40px
    padding: 0 16px
  button-destructive:
    backgroundColor: "{colors.error-container}"
    textColor: "{colors.on-error-container}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.DEFAULT}"
    height: 40px
    padding: 0 16px
  card-surface:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.md}"
    padding: "{spacing.card-padding}"
  input-field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.DEFAULT}"
    height: 44px
    padding: 0 14px
---

## Overview

UNNCStudy uses an **Atmospheric Light Glass** academic workspace design system inspired by Google's Atmospheric Glass and AI-Era Visual Identity. Every surface—public landing (`/`), server-rendered authentication (`/auth/*`), floating frosted sidebar, sticky frosted top workspace bar, and wide-screen Bento cards—floats over a soft sky-cobalt-indigo ambient mesh canvas (`#F4F7FD`), combining translucent frosted depth (`backdrop-filter: blur(22px) saturate(175%)`), crisp specular top borders, Nottingham Cobalt (`#1E3A8A` → `#2563EB`) primary hierarchy, and calm luminous AI accents.

## Colors

- **Unified Across All Surfaces**: Public landing (`/`), server-rendered auth (`/auth/*`), and client workspace share the exact same Cool Academic Slate (`#F8FAFC`) canvas, crisp white (`#FFFFFF`) card surface, Ink (`#0F172A`) text, and Nottingham Cobalt (`#1E3A8A`) primary accent.
- **Semantic Discipline**: `secondary` (`#059669`) marks mastery/completion, `warning` (`#D97706`) marks pending attention, and `error` (`#E11D48`) is reserved strictly for actual errors, overdue deadlines, and destructive confirmations—never for terminal/expired non-error states.
- **Calm AI Energy**: Translucent frost (`backdrop-filter: blur(16px)`) and restrained luminous borders/gradients signal active AI understanding, grading, and reasoning states without distracting from academic text or KaTeX math.

## Typography

- Single versatile sans-serif stack (`--font-study-sans`) with `font-variant-numeric: tabular-nums` for dates, quotas, scores, and counts.
- Strict 3-step body scale (`headline-md`, `body-md`, `label-sm`) with bold display scale reserved for public Hero and primary page titles.
- Sentence-case Chinese/English UI labels; zero decorative eyebrow kickers above section titles and zero `< 13px` cramped controls above the fold.

## Layout

- **Single Container Hierarchy**: Workspace shell scales fluidly up to `1400px` with responsive padding; reading blocks constrain prose line length (`68ch`) on text elements rather than shrinking outer cards or question prompt containers.
- **Responsive Resilience**: Labels adjacent to controls use `white-space: nowrap; flex-shrink: 0` or clean vertical stacking on narrow screens (`390px`) so Chinese labels never break into vertical single-character columns.
- **Full-Viewport Overlays**: Immersive panels (such as Material Understanding) anchor cleanly to `inset: 0` / `100dvh` with sticky top chrome so underlying lists never bleed at the bottom edge.

## Elevation & Depth

- Tonal surface separation (`#F8FAFC` canvas vs `#FFFFFF` cards + `1px solid #E2E8F0`) carries everyday structure; soft ambient shadows (`--shadow-card`, `--shadow-floating`) elevate interactive cards, modals, and drawers.

## Shapes

- Consistent radii: `8px` controls/inputs, `12px` cards, `16px` modals and AI panels, `9999px` status pills.

## Motion & Micro-interaction

- Explicit property transitions (`150ms–220ms cubic-bezier(0.22, 1, 0.36, 1)`); never `transition: all`.
- Honor `@media (prefers-reduced-motion: reduce)` across all hover lifts, spinners, and AI ambient indicators.

## Voice & Content Strategy

- Clear, student-facing Chinese copy aligned with actual product flows and neutral AI service wording (`AI 服务` / active provider).
- Never expose raw internal JSON schemas, UUID payloads, or misleading failure alerts for normal terminal states (expired retention, reclaimed staging, correct answers needing no review).

## Components

- **Buttons & Icons**: At most one primary CTA per card/section; icon + text buttons always include explicit gap (`gap: 6px–8px`); secondary actions step down to `outline` or `ghost`.
- **Sidebar & Navigation**: Active highlight always maps accurately to the current section (e.g., grading reports highlight `练习记录`); footer controls share identical horizontal padding and icon alignment.
- **Accessibility & Touch Targets**: Minimum `44px`–`48px` hit targets, visible `2px` focus rings, accessible page `<title>` per route (`页面名 · UNNCStudy`).

## Do's and Don'ts

- **Do** validate every layout on both `1440×900` desktop and `390×844` mobile viewports.
- **Do** fold raw model diagnostic outputs behind a collapsible technical disclosure rather than dumping escaped JSON inline.
- **Don't** fire retry-quote requests on terminal `RECLAIMED` items or show permanent red failure alerts on expired trash items.
- **Don't** duplicate course codes (`CCRT · CCRT`), duplicate primary CTAs, or repeat identical quota disclaimers consecutively.
