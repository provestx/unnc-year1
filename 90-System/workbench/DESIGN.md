---
version: 2.0
name: UNNCStudy Nottingham Architectural Editorial
description: >-
  Anti-AI-slop editorial design contract for UNNCStudy across visitor entry,
  authentication pages, and the authenticated study workbench. Inspired by
  Swiss/British academic press, Linear, and iA Writer: warm architectural stone
  chrome, pure gallery white workspace, crisp 1px hairlines, deep charcoal ink,
  and restrained Heritage Archival Forest (#0F4C3A) accents. Zero pastel mesh
  gradients, zero glassmorphism blur, zero plastic drop shadows, zero eyebrow
  kicker clutter.
colors:
  background: "#FFFFFF"
  rail-stone: "#EFEFEA"
  visitor-stone: "#F5F5F2"
  on-background: "#111315"
  surface: "#FFFFFF"
  surface-container-low: "#F7F7F4"
  surface-container: "#F3F3EF"
  surface-container-high: "#E4E4DE"
  on-surface: "#111315"
  on-surface-variant: "#525860"
  on-surface-subtle: "#717780"
  outline: "#D4D4CC"
  outline-variant: "#E4E4DE"

  primary: "#111315"
  primary-hover: "#26292D"
  on-primary: "#FFFFFF"
  accent: "#0F4C3A"
  accent-hover: "#0A3629"
  accent-container: "#F4F7F5"
  accent-border: "#D3E1DA"

  warning: "#9A5B13"
  warning-container: "#FBF6EE"
  error: "#B92B27"
  error-container: "#FDF2F2"
typography:
  display-lg:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 48px
    fontWeight: "700"
    lineHeight: 1.14
    letterSpacing: -0.03em
  headline-md:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 24px
    fontWeight: "650"
    lineHeight: 1.25
    letterSpacing: -0.025em
  title-sm:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 15px
    fontWeight: "600"
    lineHeight: 1.4
  body-md:
    fontFamily: 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
    fontSize: 14.5px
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
  rail-width: 228px
  touch-min: 44px
rounded:
  sm: 5px
  DEFAULT: 6px
  md: 8px
  full: 9999px
---

# UNNCStudy — Nottingham Architectural Editorial

## 1. Design Philosophy (Zero AI Taste)

UNNCStudy is a daily academic study desk, not a marketing SaaS template. Every surface follows four strict rules:

1. **Structural Clarity Over Decoration**: Use `1px solid #E4E4DE` hairline rules and generous whitespace instead of stacked drop shadows, floating glass bubbles, or `3px` rainbow top stripes.
2. **Ink & Stone Restraint**: Primary actions use solid Deep Charcoal Ink (`#111315`), never blue-purple gradients. Heritage Archival Forest (`#0F4C3A`) is reserved strictly for active navigation accents, links, focus rings, and quiet AI feedback borders.
3. **Calm Desktop Chrome**: Desktop workbench uses a single flush Architectural Stone (`#EFEFEA`) left rail (`228px`) separated from the Pure Gallery Paper (`#FFFFFF`) canvas by a crisp `1px` vertical rule. No redundant desktop top bar.
4. **Zero Noise Copy**: Hide decorative `.eyebrow` kickers and pill clutter. Let the page title, document content, and primary action speak for themselves.

## 2. Accessibility & Responsive Guardrails

- **Contrast**: `#111315` on `#FFFFFF` (> 18:1), `#525860` on `#FFFFFF` (> 7:1), `#0F4C3A` on `#FFFFFF` (> 9.5:1).
- **Touch Targets**: All interactive controls meet `>= 44px` on touch devices (`<= 768px`).
- **Motion**: Zero `transition: all`. All transitions and typing animations honor `prefers-reduced-motion: reduce`.
- **Zero Overflow**: Tested at `1440×900` desktop and `390×844` mobile across all public and authenticated views.
