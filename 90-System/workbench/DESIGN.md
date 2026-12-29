---
version: 6.0
name: SaliStudy Warm Academic Studio (偏暖蓝学术工作室体系 · 第二代)
description: >-
  Complete Round-2 structural UI/UX design system and live page layout contract
  for SaliStudy. Enforces one unified warm paper & ink surface language
  (#FAF8F1 ivory canvas, #FDFDFB porcelain sheets, #F5F2E8 warm parchment,
  #EDF3FA warm ice, #193D5B warm academic blue, #9B4426 antique brass,
  #2D5C57 campus teal, #85571E deep ochre, #B83B32 warm crimson) with zero
  cold grey-green leaks, zero crooked outer thick borders on rounded corners,
  unified 8px studio controls, asymmetric Today study desk, top-command
  Courses bookshelf, unified Materials ledger, scannable Processing Queue with
  stage/callout/action-menu contracts, 2-column Practice launchpad, and
  above-the-fold Grading Report layout.
colors:
  background: "#FAF8F1"
  topbar-ivory: "#FAF8F1"
  surface-sheet: "#FDFDFB"
  surface-parchment: "#F5F2E8"
  surface-tint: "#F2EEE4"
  on-background: "#152F47"
  on-surface-soft: "#384457"
  on-surface-muted: "#536675"
  outline: "#DCD7CB"
  outline-strong: "#C6BFB0"
  outline-subtle: "#E9E4D8"
  scrim-warm: "rgba(21, 47, 71, 0.42)"

  primary-warm-blue: "#193D5B"
  primary-warm-blue-hover: "#14334D"
  primary-warm-blue-soft: "#EDF3FA"
  primary-warm-blue-border: "#C8D8EC"
  on-primary: "#FDFDFB"

  companion-brass: "#9B4426"
  companion-brass-soft: "#FBF4E9"
  accent-teal: "#2D5C57"
  accent-teal-soft: "#EEF5F3"
  warning-ochre: "#85571E"
  warning-ochre-soft: "#FCF6EB"
  error: "#B83B32"
  error-soft: "#FDF2F0"
layout:
  studio-max-width: "1200px"
  studio-wide-width: "1320px"
  reading-max-width: "780px"
  form-max-width: "680px"
  topbar-height-desktop: "58px"
  bottom-dock-height-mobile: "62px"
  breakpoints:
    mobile-dock: "<= 768px"
    tablet-compact: "769px - 980px"
    desktop-spread: ">= 981px"
---

# SaliStudy Design System v6.0 — Warm Academic Studio

## 1. 视觉原则与第二轮换代铁律

1. **三层暖纸表面（清零冷灰绿污染）**：
   - **Canvas（纸底）**：`#FAF8F1`（页面底色与轻量元信息）。
   - **Folio Sheet（主体纸卡）**：`#FDFDFB`，统一 `1px solid #DCD7CB`、`12px` 圆角、`--shadow-paper`。**禁止直接对大圆角容器使用 `border-top/left: 3px–4px solid`**（会产生圆角斜切毛刺）；全部色带强调统一用 `position: relative; overflow: hidden;` + `::before` 内嵌绝对定位色条（`3px–4px`）。
   - **Warm Tinted Band（暖色调子带）**：中性统计与目录抬头使用暖羊皮纸 `#F5F2E8`；聚焦、推荐开练与下一步高亮使用暖冰蓝 `#EDF3FA`；警示/部分异常使用暖琥珀 `#FCF6EB`；失败错误使用暖朱砂 `#FDF2F0`。全站禁止冷灰绿（`#eaf1ee` / `#e9efec` / `#edf2ef` / `#e0ede8` / `#f7faf8`）。
2. **按钮与控件圆角统一**：全站所有主/次操作按钮统一为 **`8px`（`var(--radius-md)`）锐利工作室圆角**；胶囊形态仅限语义状态芯片（`StatusPill`）与轻量进度条。
3. **校园特征与首屏降噪**：
   - `StudioMasthead` 在 `>= 640px` 通过低透明度 `::after` 恢复宁诺钟楼线稿水印（即使页头含操作按钮也保持清晰不冲突）；`<= 520px` 标题与右侧主动作强制保持同一行不折行。
   - 暂停态新手引导（`.first-practice-guide-idle`）收束为紧凑行内条，不抢占每页首屏主视觉。
   - 课程标本升级为 **6 组不撞色植物纹样与色墨**（`--specimen-0..5` + FNV-1a 哈希），覆盖常见多门课程无撞色。
4. **真实数据与对比度底线**：
   - 严禁虚构队列阶段、进度百分比或课程统计数字；所有状态与数字必须严格来自真实服务端状态。
   - 正文与辅助小字对比度均 `>= 4.5:1`，焦点框与关键控件边框 `>= 3:1`。

## 2. 样式级联架构

| 层级 | 文件 | 职责 |
|---|---|---|
| L1 真源变量 | `app/design-tokens.css` | 暖纸、暖墨、6 色标本、字阶、圆角、阴影、动效与兼容别名 |
| L2 基底与控件原语 | `app/globals.css`、`app/action-feedback.css`、`components/ui/studio-primitives.css` | Tailwind 基线、按压/等待几何稳定契约、全部 `.studio-*` 原语样式（含 `StudioActionMenu`、`FileTypeEmblem`、`QueueSummaryTabs`、`QueueCardShell`） |
| L3 外壳与导航 | `app/paper-workbench.css` | 桌面居中顶栏、移动端底栏与安全区 `--workbench-dock-space` |
| L4 共享控件与骨架 | `app/warm-study-atelier.css`、`components/content-loading.css` | 表单焦点、折叠、AI 反馈表面与统一内容形态骨架（`records` / `table` / `cards` / `queue`） |
| L5 页面空间编排 | `components/studio/workspace.css`、`app/academic-folio.css`、`app/folio-entries.css` 及各模块 CSS | 首页书桌双栏、课程顶部命令栏、资料台账、队列卡片、练习双栏起跑台、批改报告横分抬头 |

## 3. 组合 UI 原语契约（`@/components/ui/studio`）

### 3.1 页面容器与空间布局（`components/ui/studio-shell.tsx`）
- `StudioPage`（`variant?: "default" | "wide" | "reading" | "form"`, `dockSafe?`）
- `StudioMasthead`（`title`, `eyebrow?`, `subtitle?`, `actions?`, `illustration?: "tower" | "none"`, `headingAs?`）
- `StudioSplitLayout`（`ratio?: "calendar" | "desk" | "launchpad" | "catalog" | "equal"`, `asideDivider?`, `stickyAside?`, `mobileFlat?`, `primary`, `aside`）
- `StudioSection`（`surface?: "folio" | "sheet" | "tint"`, `accent?: "none" | "ink" | "rubric" | "teal"` — 强调条统一为内嵌 `::before`）

### 3.2 操作菜单与队列/列表视觉组件（`studio-action-menu.tsx`、`studio-queue.tsx`、`studio-ledger.tsx`）
- `StudioActionMenu`：`items: StudioActionMenuItem[]`（`id`, `label`, `icon?`, `tone?: "default" | "danger"`, `disabled?`, `separatorBefore?`, `onSelect`），封装 Radix `DropdownMenu`，用于队列卡片与数据密集列表的快捷/溢出菜单。
- `FileTypeEmblem`：`filename`, `size?: "sm" | "md"`，按扩展名（PDF / DOCX / PPTX / IMG / XLS）呈现统一暖色文档徽章，**桌面端与移动端一致保留**，已在资料目录、处理队列与练习速览书架复用。
- `QueueSummaryTabs`：`items: { id, label, count, tone }[]`, `value`, `onValueChange`，桌面单行紧凑分段统计栏，`<= 640px` 自动切换 2×2 等宽网格，彻底杜绝 320px 挤压换行。
- `QueueCardShell`：`tone?: "neutral" | "active" | "attention" | "danger" | "ready"`, `compact?`, `highlighted?`，内嵌 `3.5px` 左侧语义色条的队列任务卡片容器。
- `StudioLedger` / `StudioLedgerRow` / `StudioMetricBar` / `StudioMetricCell`：通用数据台账行与等宽数字指标条。

### 3.3 状态、控件、弹窗与学术原语
- `StatusPill`（支持 `dot` 指示点与 6 语义色）、`StudioCallout`（内嵌 `::before` 竖条，支持 `info | ai | success | warning | danger`）、`StudioEmptyState`
- `SegmentedControl`、`StudioFilterBar`、`StudioDisclosure`、`StudioActionBar`
- `StudioResponsiveSheet`、`StudioCompanionDrawer`
- `CourseFolioItem`（`toneIndex?: 0..5`，内嵌 `4px` 全高书脊，默认角标 `↗` 去除冗余尾栏）、`QuestionSheet`、`RuledTextarea`、`IndexCardDeck`
- `ContentLoading`（`components/content-loading.tsx`）：支持 `layout?: "records" | "table" | "cards" | "queue"`，与真实卡片尺寸对齐以降低加载切换抖动（CLS）。

## 4. 第二轮六大核心页面已落地的空间结构

| 页面 | 桌面端 (`>= 981px`) 实际布局 | 移动端 (`390px / 320px`) 实际布局 | 已接入的真实文件 |
|---|---|---|---|
| **今天** | 删除顶部 3 个冗余跳锚框；改用 `StudioSplitLayout(ratio="desk", stickyAside)`：左 `1.48fr` 暖羊皮纸日历书页（底线三标签 `任务/复习/练习记录`）+ 右 `0.88fr` 吸顶聚焦书桌（**自习书签首屏可见** + 紧凑课程书架） | 单行页头（标题左 + 紧凑 `上传` 右不掉行）；依次呈现日历书页、自习书签、课程书架 | `app/account/AccountToday.tsx`, `app/today-workspace.css`, `components/studio/workspace.css` |
| **课程** | 废除左侧大留白双栏；顶部全宽命令条（标题 + `+ 新建课程` 主按钮 + `处理队列 / 掌握情况 / 管理课程`）+ 下方全宽多列 6 色精装书脊卡片网格 | 紧凑 2×2 命令键 + 全宽搜索框，**320px 首屏直接可见课程卡** | `app/courses-view.tsx`, `components/course-picker.tsx`, `components/course-sprig.tsx` |
| **资料** | 暖羊皮纸目录抬头（去除冷灰绿横幅）+ 紧凑筛选/批量折叠 + 瓷白资料台账（`FileTypeEmblem` + `查看资料` + `练习本资料` `8px` 主按钮） | 保持与桌面端一致的 `FileTypeEmblem` 徽章，底部全宽 `练习本资料` 清晰易点 | `app/stage2-workspace.tsx`, `app/material-directory.css`, `components/studio/workspace.css` |
| **处理队列** | 顶部 `QueueSummaryTabs` 单行统计条 + 工具动作同行；卡片使用 `QueueCardShell` + `FileTypeEmblem` + 真实阶段 `QueueProgressStrip` + `StudioCallout` 错误提示 + `⋯` `StudioActionMenu` 快捷菜单 | `QueueSummaryTabs` 自动 2×2 防 320px 挤压；卡片保留文档徽章，动作区采用「主动作通栏 + 次动作双列」防多按钮撑爆视口 | `app/intake/ProcessingQueue.tsx`, `app/intake/processing-queue.css`, `components/ui/studio-queue.tsx` |
| **回忆练习** | 全宽 `practice-launchpad` 双栏：左栏模式切换 + 4 步轨 + 暖冰蓝「推荐立即开练」焦点卡 + 双列课程/课件选择器；右栏「可练课件速览」书架（真实已读课件 + `FileTypeEmblem`） | 拆除“框套框”，主配置区直接平铺纸面，减少双重内边距损耗 | `app/stage2-workspace.tsx`, `app/practice-workspace.css`, `components/studio/workspace.css` |
| **批改报告** | 紧凑编辑部双线抬头 + 左右分栏总览卡（左：语义色带状态、说明与**单行操作组**；右：暖羊皮纸 3 列 KPI），**1280px 首屏直达「第 1 题」** | 标题与操作紧凑收纳，总览卡自上而下排布，无冷灰绿色块 | `app/learning/GradingReportPage.tsx`, `app/learning/grading-report.css`, `components/studio/workspace.css` |
| **任务与记录** | 统一暖冰蓝「接下来」焦点卡（内嵌左侧色带）、内嵌顶条记录卡片、共享 `ContentLoading`（`records` / `cards` / `queue` / `table`）视觉骨架 | 保持 44px 触控底线与 16px 输入字号 | `app/page.tsx`, `app/learning/learning-records.css`, `components/content-loading.tsx` |

## 5. 保留的工程守卫与回归不变量

- `app/practice-workspace.css` 保留 `.learning-start-practice { position: sticky; }`；`app/course-workspace.css` 保留 `.course-history-actions { flex: 0 0 auto; }`（对齐 `tests/ui-bloat-layout.mjs`）。
- 保留全部 `data-first-practice`、`data-guide-*`、`data-task-open`、`data-preferred-practice-source`、`data-study-file`、`data-course-id`、`aria-*`、键盘焦点管理与 `ActionPendingLabel` 宽度稳定机制。
- 保留全部原服务端接口、队列真实状态机、待办主动选择、复习来源与排期语义、以及 `FirstUseGuide` 聚光灯无偏移约束。
