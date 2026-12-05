---
version: 4.0
name: UNNCStudy Warm Academic Blue (偏暖蓝学术风)
description: >-
  Human-warm academic studio design contract for UNNCStudy across visitor entry,
  authentication pages, the authenticated study workbench, and the Homepage Big
  Calendar spread. Pairs Warm Ivory Paper (#F7F6F2) and Porcelain Sheets
  (#FDFDFB) with Warm Academic Blue (#254E7E), Antique Brass (#9C6B2F), and
  literary serif display typography. Zero AI-template gradients, zero icy
  clinical white, zero glassmorphism blur.
colors:
  background: "#F7F6F2"
  topbar-slate-ivory: "#EDF0F4"
  surface-sheet: "#FDFDFB"
  surface-tint: "#EFF2F6"
  on-background: "#1A2230"
  on-surface-soft: "#384457"
  on-surface-muted: "#5B687C"
  on-surface-subtle: "#828EA0"
  outline: "#C8D1DE"
  outline-variant: "#DDE2EA"

  primary-warm-blue: "#254E7E"
  primary-warm-blue-hover: "#1B3C63"
  primary-warm-blue-soft: "#EDF3FA"
  primary-warm-blue-border: "#C8D8EC"
  on-primary: "#FDFDFB"

  companion-brass: "#9C6B2F"
  companion-brass-soft: "#FBF4E9"
  accent-teal: "#2D5C57"
  accent-teal-soft: "#EDF5F4"
  error: "#B83B32"
  error-soft: "#FDF2F1"
---

# UNNCStudy — Warm Academic Blue（偏暖蓝学术风）

## 核心架构与视觉原则

1. **偏暖蓝学术纸墨**：以温润象牙纸 `#F7F6F2`、暖灰蓝顶栏 `#EDF0F4`、瓷白纸页 `#FDFDFB` 承载主体，以钢笔墨蓝 `#254E7E` 为主色、古铜赭石 `#9C6B2F` 为暖色平衡，既有学术沉淀又保有书桌温度。
2. **无侧栏顶部工作室架构**：桌面端拆除常驻 228px 后台左栏，改用顶部居中工作室导航（`今天` → `课程与资料` → `任务中心` → `回忆练习` → `练习记录`）；移动端保持抽屉导航。
3. **主页大日历翻页书摊（`TodayCalendar.tsx`）**：
   - 桌面端全宽居中呈现，顶部收拢「学习日历 + 月份切换 + 显示本周/整月 + 回到今天」一体化报头。
   - 左页为温润暖蓝月历格（暖蓝印章选中态 + 暖蓝细环今日态），右页以竖向书折线分隔，承载衬线日期标题、分段模块切换（`任务 / 复习 / 练习记录`）与随身备忘箱。
   - 大日历下方双栏并排「本次学习」与「课程书架」。
