---
version: 5.0
name: UNNCStudy Warm Academic Studio (偏暖蓝学术工作室体系)
description: >-
  Structural UI/UX design system and composable component contract for UNNCStudy
  across the authenticated study workbench, Open-Book Today Planner Spread,
  course & material folio, focused examination desk, and public Hub. Single
  :root token source of truth pairing Warm Ivory Paper (#FAF8F1) and Porcelain
  Sheets (#FDFDFB) with Warm Academic Blue (#193D5B), Antique Brass (#9B4426),
  Campus Teal (#2D5C57), Deep Ochre (#85571E), and Warm Crimson (#B83B32).
  Zero glassmorphism blur, zero cold clinical white, zero stacked era overrides.
colors:
  background: "#FAF8F1"
  topbar-ivory: "#FAF8F1"
  surface-sheet: "#FDFDFB"
  surface-tint: "#F1EEE4"
  on-background: "#152F47"
  on-surface-soft: "#384457"
  on-surface-muted: "#536675"
  outline: "#D9D6CC"
  outline-strong: "#C4BFB2"
  outline-subtle: "#E7E3D8"
  scrim-warm: "rgba(21, 47, 71, 0.42)"

  primary-warm-blue: "#193D5B"
  primary-warm-blue-hover: "#1B3C63"
  primary-warm-blue-soft: "#EDF3FA"
  primary-warm-blue-border: "#C8D8EC"
  on-primary: "#FDFDFB"

  companion-brass: "#9B4426"
  companion-brass-soft: "#FBF4E9"
  accent-teal: "#2D5C57"
  accent-teal-soft: "#EDF5F4"
  warning-ochre: "#85571E"
  warning-ochre-soft: "#FBF4E9"
  error: "#B83B32"
  error-soft: "#FDF2F1"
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

# UNNCStudy Design System v5.0 — Warm Academic Studio

## 1. 视觉方向与单一真源原则

1. **偏暖蓝学术纸墨（Single Source of Truth）**：所有语义变量统一定义于 `app/design-tokens.css` 的 `:root`，并直接驱动 `app/globals.css`、`components/ui/studio-primitives.css`、认证工作台、`/hub` 公开层及全部挂载在 `<body>` 下的 Radix Portal（弹窗、抽屉、下拉、浮层、通知）。禁止在局部组件里重新发明冷灰/Tailwind 蓝/森林绿硬编码色值，禁止使用毛玻璃模糊（`backdrop-filter`）与 AI 模板渐变。
2. **对比度底线（实测于 `#FAF8F1` 象牙纸）**：
   - 正文 `#152F47`（12.92∶1）、主色 `#193D5B`（10.63∶1）、次正文 `#384457`（9.21∶1）、青绿 `#2D5C57`（7.11∶1）、古铜赭石 `#9B4426`（6.08∶1）、深赭警示 `#85571E`（5.85∶1）、辅助说明 `#536675`（5.61∶1）、暖绯错误 `#B83B32`（5.33∶1）。
   - 小字承担日期、额度、排序、来源或状态说明时也必须保持 ≥ 4.5∶1；焦点环与关键交互边框 ≥ 3∶1（统一使用 `2px solid var(--ring)` 或 `3px` 软焦点晕）。
3. **品牌与人文书桌识别**：保留宁诺钟楼页眉线稿（`ningbo-tower.svg`，374px 以下自动隐藏给标题让位）、五色植物标本课程书脊（`CourseSprig` + `--specimen-0..4`）、方章 `U` 标识、衬线标题（`--font-study-serif`）与易读系统正文（`--font-study-sans`，解释性段落 `max-width: 68ch`）。

## 2. 整合后的五层样式级联架构

旧版存在四代主题互相覆盖与 `!important` 冲突，现已整合为单向清晰级联，新增样式必须遵守分层，严禁跨层打架：

| 层级 | 文件 | 职责 |
|---|---|---|
| L1 真源变量 | `app/design-tokens.css` | 色彩、字阶、间距、版心、圆角、阴影、动效、层级与兼容别名 |
| L2 基底与控件原语 | `app/globals.css`、`app/action-feedback.css`、`components/ui/studio-primitives.css` | Tailwind 基线、按压/等待几何稳定契约、全部 `.studio-*` 组合原语样式 |
| L3 外壳与导航 | `app/paper-workbench.css` | 桌面居中顶栏、移动端顶条 + 六项底栏（顶部赭色指示条 + 轻阴影）+ 抽屉、安全区 `--workbench-dock-space` |
| L4 共享控件基座 | `app/warm-study-atelier.css` | 表单输入焦点态、原生折叠、AI 反馈表面、旧文档条目图标与减弱动效总守卫 |
| L5 页面编排与专有组件 | `app/academic-folio.css`、`app/folio-entries.css` 及各模块 `*.css` | 今天对开书摊、课程目录与抽屉、任务看板、答题书写桌、批改报告、处理队列、掌握矩阵 |

## 3. 可复用组合 UI 原语契约（`@/components/ui/studio`）

云端 Codex 在重组页面 JSX/DOM 时，应优先组合以下新原语（统一从 `@/components/ui/studio` 导入），同时复用已完成暖纸墨升级的 Radix 基础原语（`Button`、`Badge`、`Dialog`、`AlertDialog`、`Sheet`、`Input`、`Textarea`、`Select`、`Popover`、`DropdownMenu`、`Tooltip`、`Checkbox`、`Switch`、`Card`、`Skeleton`、`Toaster`）。

### 3.1 页面与空间布局（`components/ui/studio-shell.tsx`）

| 组件 | 核心 Props | 样式类名 | 用途 |
|---|---|---|---|
| `StudioPage` | `variant?: "default" \| "wide" \| "reading" \| "form"`，`dockSafe?: boolean` | `.studio-page` | 统一页宽（1200 / 1320 / 780 / 680px）与移动底栏避让 |
| `StudioMasthead` | `title`, `eyebrow?`, `subtitle?`, `actions?`, `illustration?: "tower" \| "none"`, `headingAs?: "h1" \| "h2"` | `.studio-masthead` | 双线报头、衬线主标题、可选宁诺钟楼线稿与右侧主操作槽 |
| `StudioSplitLayout` | `ratio?: "calendar" \| "desk" \| "catalog" \| "equal"`, `asideDivider?`, `stickyAside?`, `primary`, `aside` | `.studio-split` | `>= 981px` 双栏不对称工作室布局（带竖向纸折线），`< 981px` 自动单栏堆叠 |
| `StudioSection` | `title?`, `meta?`, `action?`, `surface?: "folio" \| "sheet" \| "tint"`, `accent?: "none" \| "ink" \| "rubric" \| "teal"` | `.studio-section` | 统一内容分区：平铺手帐流（`folio`）、瓷白纸页（`sheet`）或暖麻底（`tint`） |

### 3.2 列表账本与指标条（`components/ui/studio-ledger.tsx`）

| 组件 | 核心 Props | 样式类名 | 用途 |
|---|---|---|---|
| `StudioLedger` / `StudioLedgerRow` | `leading?`, `title`, `badge?`, `meta?`, `actions?`, `interactive?`, `active?`, `tone?` | `.studio-ledger` / `.studio-ledger-row` | 任务行、课件目录行、练习记录行、处理队列项；自带长名折行与窄屏操作下沉 |
| `StudioMetricBar` / `StudioMetricCell` | `columns?: 2\|3\|4\|5`; `label`, `value`, `unit?`, `icon?`, `hint?`, `tone?` | `.studio-metric-bar` / `.studio-metric-cell` | 等宽衬线数字指标条（掌握概览、额度与状态、日历练习统计），窄屏自动转 2 列 |

### 3.3 语义状态、反馈条与空态（`components/ui/studio-status.tsx` + `badge.tsx`）

| 组件 | 核心 Props | 样式类名 | 用途 |
|---|---|---|---|
| `StatusPill` | `tone?: "neutral" \| "primary" \| "rubric" \| "success" \| "warning" \| "danger"`, `size?: "sm" \| "md"`, `dot?` | `.studio-status-pill` | 全站统一高对比状态标签（批改判定、队列状态、掌握状态、工具箱状态） |
| `StudioCallout` | `tone?: "info" \| "ai" \| "success" \| "warning" \| "danger"`, `title?`, `actions?`, `role?` | `.studio-callout` | 持久错误、AI 讲解/追问结果、部分批改待确认提示（强制 `68ch` 阅读宽度与恢复入口） |
| `StudioEmptyState` | `kind?: "first-time" \| "no-match" \| "all-done" \| "unavailable"`, `icon?`, `title`, `description?`, `action?`, `secondaryAction?` | `.studio-empty-state` | 明确区分首次为空（给下一步）、筛选无匹配（给清除条件）、全部完成与服务不可用 |
| `Badge` | 新增 `variant?: "rubric" \| "success" \| "warning" \| "subtle"` | — | 保留全部既有变体并对齐暖蓝学术语义色 |

### 3.4 分段切换、筛选栏、折叠与吸底操作条（`components/ui/studio-controls.tsx`）

| 组件 | 核心 Props | 样式类名 | 用途 |
|---|---|---|---|
| `SegmentedControl` | `label`, `options: { id, label, count?, icon?, disabled? }[]`, `value`, `onValueChange`, `variant?: "underline" \| "pill"`, `fullWidthMobile?` | `.studio-segmented` | 统一 `role="group"` + `aria-pressed` 切换（日历三模块、任务三视图、记录双模式、答题聚焦/全景） |
| `StudioFilterBar` | `search?`, `filters?`, `summary?`, `actions?`, `collapsibleMobile?`, `mobileLabel?` | `.studio-filter-bar` | 桌面单行筛选，移动端自动收纳为可展开折叠条并外显匹配数与重置入口 |
| `StudioDisclosure` | `summary`, `badge?`, `variant?: "line" \| "card" \| "subtle"`, `defaultOpen?` | `.studio-disclosure` | 原生 `<details>` 折叠，保证 44px 触控高度与旋转箭头反馈 |
| `StudioActionBar` | `sticky?: "none" \| "bottom" \| "top"`, `align?: "start" \| "between" \| "end"` | `.studio-action-bar` | 顶部/底部操作栏，`sticky="bottom"` 自动避让 `--workbench-dock-space` |

### 3.5 响应式弹窗与侧栏伴读抽屉（`components/ui/studio-sheet-modal.tsx`）

| 组件 | 核心 Props | 样式类名 | 用途 |
|---|---|---|---|
| `StudioResponsiveSheet` | `open`, `onOpenChange`, `title`, `description?`, `size?: "sm"\|"md"\|"lg"\|"reader"`, `mobilePresentation?: "bottom-sheet"\|"dialog"`, `footer?` | `.studio-responsive-sheet` | 桌面居中暖纸弹窗，移动 `<= 767px` 贴底安全区弹层，固定头尾 + 内部滚动 |
| `StudioCompanionDrawer` | `open`, `onOpenChange`, `title`, `description?`, `headerActions?`, `width?: "standard"\|"wide"` | `.studio-companion-drawer` | 不透明瓷白右侧伴读抽屉（起始于 `--studio-chrome` 之下），移动端转为贴底抽屉 |

### 3.6 学术场景专有原语（`components/ui/studio-study-card.tsx`）

| 组件 | 核心 Props | 样式类名 | 用途 |
|---|---|---|---|
| `CourseFolioItem` | `title`, `code?`, `semester?`, `toneIndex?: 0..4`, `sprig?`, `selected?`, `compact?`, `actionLabel?` | `.studio-course-folio` | 植物标本课程条目（`compact` 用于今天页书架，标准态用于课程目录） |
| `QuestionSheet` | `indexLabel`, `prompt`, `sourceBadge?`, `statusBadge?`, `footer?` | `.studio-question-sheet` | 瓷白题干纸卡（左侧暖蓝书签条）+ 作答区组合 |
| `RuledTextarea` | 标准 `textarea` props | `.studio-ruled-textarea` | 暖灰横线笔记本输入域（`field-sizing: content`、移动 16px 防缩放、暖蓝焦点框） |
| `IndexCardDeck` | `label`, `counter`, `hasPrev`, `hasNext`, `onPrev`, `onNext`, `onFirst?`, `onLast?`, `meta?` | `.studio-index-deck` | 立体纸叠复习卡（古铜赭石书签角、44px 翻页键、支持左右/Home/End 键盘翻卡） |

---

## 4. 供云端 Codex 重组页面的视觉与 DOM 落地指南

现有页面已通过 CSS 级联完成第一阶段结构升级（如「今天」桌面端已升级为全宽对开日历书摊 + 下方双栏书桌）。Codex 在后续迭代重组页面 TSX 时，可按以下映射直接替换为新组合原语，逐步清除零散手写样式：

| 页面 / 模块 | 目标空间结构（桌面 `>= 981px` / 移动 `<= 768px`） | 推荐组合原语与类名映射 |
|---|---|---|
| **今天 (`AccountToday` / `TodayCalendar`)** | 桌面顶部全宽对开日历书摊（`.day-agenda` 顶带 + 左页月历 + 右页竖线折页 `任务/复习/练习记录` + 随身备忘箱），下方双栏「本次学习」书签卡（`1.2fr`）与「课程书架」（`0.95fr`）；移动单栏按主线→周历→当日详情→续学→书架顺序展开 | `StudioPage` + `StudioMasthead(illustration="tower")` + `IndexCardDeck` + `SegmentedControl(variant="underline")` + `StudioSplitLayout(ratio="desk")` + `CourseFolioItem(compact)` |
| **课程与资料 (`CoursesView` / `Stage2Workspace`)** | 未选课时桌面双栏（左侧吸顶操作工具栏 `0.95fr` + 右侧双列植物课程目录 `1.95fr`）；选课后顶部课程档案头 + 下划线标签 + 资料目录账本（行主操作「开始练习」暖蓝胶囊，筛选与批量管理在窄屏默认折叠）；资料详情/AI 理解使用右侧不透明伴读抽屉 | `StudioSplitLayout(ratio="catalog", stickyAside)` + `CourseFolioItem` + `StudioFilterBar(collapsibleMobile)` + `StudioLedger` / `StudioLedgerRow` + `StudioCompanionDrawer(width="wide")` |
| **任务中心 (`TasksView`)** | 头部内联视图切换（列表/看板/日历）+ 精简筛选行 + 古铜赭石左边框「下一步聚焦」条 + 3 列顶部墨线看板 / 圆形勾选账本；新建与快览弹窗使用 `StudioResponsiveSheet` | `SegmentedControl` + `StudioFilterBar(collapsibleMobile)` + `StudioCallout` + `StudioLedger` + `StudioResponsiveSheet(mobilePresentation="bottom-sheet")` |
| **回忆练习与精细追问 (`PrivateLearningPanel` / `RecallAnswerPage` / `NativeFollowupPanel`)** | 居中专注阅读书写列（`variant="reading"`, 780px）：顶部视图切换条（单题聚焦吸顶于 `--studio-chrome`）→ `QuestionSheet` 瓷白题卡 → `RuledTextarea` 笔记本书写区 → `StudioActionBar(sticky="bottom")` 避让移动底栏 | `StudioPage(variant="reading")` + `SegmentedControl` + `QuestionSheet` + `RuledTextarea` + `StudioActionBar(sticky="bottom")` + `StudioCallout(tone="ai")` |
| **批改报告 (`GradingReportPage`)** | 杂志式批改档案：顶部概览 + `StudioCallout` 异常待确认提示 + 每题桌面 `140px \| 1fr` 左标右文分栏 + `StatusPill` 判定徽章 + `StudioDisclosure` 技术细节 + `StudioSection(surface="sheet")` 复习安排 | `StudioPage` + `StatusPill` + `StudioCallout` + `StudioDisclosure` + `StudioSection(surface="sheet")` |
| **处理队列与掌握情况 (`ProcessingQueue` / `CourseMonitor`)** | 顶部 `StudioMetricBar` 数值汇总 → `StudioFilterBar` 搜索/状态筛选 → `StudioLedger` 紧凑分组行 + `StatusPill`；掌握矩阵桌面横向滚动微卡表，移动 `<= 720px` 自动转为块级卡片 | `StudioMetricBar` + `StudioFilterBar` + `StudioLedger` + `StatusPill` + `StudioEmptyState` |
| **自习、记录、状态与工具箱 (`FocusClock` / `History` / `AccountStatusView` / `/hub`)** | 自习页顶部瓷白计时条 + 下方「自习书签 \| 翻开讲义」双栏；记录页双模式切换 + `StudioLedger`；状态页 `StudioMetricBar(columns=2)`；`/hub` 复用同一纸墨双线报头与编号索引 | `StudioSplitLayout(ratio="desk")` + `SegmentedControl` + `StudioMetricBar` + `StudioLedger` |

### Codex 落实时的关键约束

1. **禁止改动既有业务与交互契约**：保留 `ActionControl`、`ActionPendingLabel`、`useActionPending` 预留尺寸机制（等待前后宽高不变）、`tests/ui-bloat-layout.mjs` 依赖的类名与规则（`practice-workspace.css` 保留 `position: sticky`，`course-workspace.css` 保留 `course-history-actions { flex: 0 0 auto;`）、`FirstUseGuide` 聚光灯几何稳定性及所有服务端权限/题额逻辑。
2. **端口与遮罩一致性**：所有短表单/确认框优先复用 `StudioResponsiveSheet` 或 Radix `Dialog`/`AlertDialog`，不再手写局部遮罩颜色或独立 `z-index` 叠层。
3. **语义化状态不混用**：异常或未确认批改项必须使用 `StatusPill(tone="warning")` + `StudioCallout(tone="warning")`，禁止沿用历史「正确/通过」绿色徽章。

---

## 5. 交互、响应式与验收标准

| 维度 | 桌面 (`>= 769px`) | 移动 (`<= 768px`) |
|---|---|---|
| 控件尺寸 | 主按钮 40–44px，图标按钮 36–40px，均有 `aria-label` 与 `title` | 主按钮、输入、图标触控区 ≥ 44px，表单输入字号 ≥ 16px 防 iOS 缩放 |
| 导航与安全区 | 顶栏与当前路由一致，支持 Tab 与回车激活；`769–980px` 折行不吸顶避免占屏 | 六项底栏固定贴底并预留 `env(safe-area-inset-bottom)`；正文与浮动操作条共享 `--workbench-dock-space` |
| 弹窗与抽屉 | 焦点自动进入、Esc 关闭并回焦触发点；伴读抽屉起始于 `--studio-chrome` 之下 | 短操作贴底弹层，长内容内部滚动（`overscroll-behavior: contain`），键盘弹出后主操作仍可达 |
| 动效与减弱动态 | 按压 ≤ 32ms，悬停 ~130ms，切换 ~170ms，浮层 ~210ms；仅用透明度/位移/色变 | `prefers-reduced-motion: reduce` 下所有过渡、脉冲与弹层动画即时呈现最终态，无遮罩残留 |
| 断点与压力验收 | 覆盖 `320 / 375 / 390 / 430 / 600 / 768 / 769 / 1024 / 1280 / 1440 / 1920px` 与 `390px` 下 150%/200% CSS zoom；实测长中英文、四类空态、断网重试、重复点击与中文输入法组合态 | 分别记录 Chromium、WebKit 与真实 Safari 验证边界，模拟数据单独注明 |
