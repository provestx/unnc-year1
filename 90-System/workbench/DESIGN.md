---
version: 4.0
name: UNNCStudy Warm Academic Blue (偏暖蓝学术风)
description: >-
  Human-warm academic studio design contract for UNNCStudy across visitor entry,
  authentication pages, the authenticated study workbench, and the Homepage Big
  Calendar spread. Pairs Warm Ivory Paper (#FAF8F1) and Porcelain Sheets
  (#FDFDFB) with Warm Academic Blue (#193D5B), Antique Brass (#9B4426), and
  literary serif display typography. Zero AI-template gradients, zero icy
  clinical white, zero glassmorphism blur.
colors:
  background: "#FAF8F1"
  topbar-slate-ivory: "#EDF0F4"
  surface-sheet: "#FDFDFB"
  surface-tint: "#EFF2F6"
  on-background: "#152F47"
  on-surface-soft: "#384457"
  on-surface-muted: "#536675"
  on-surface-subtle: "#536675"
  outline: "#D9D6CC"
  outline-variant: "#DDE2EA"

  primary-warm-blue: "#193D5B"
  primary-warm-blue-hover: "#1B3C63"
  primary-warm-blue-soft: "#EDF3FA"
  primary-warm-blue-border: "#C8D8EC"
  on-primary: "#FDFDFB"

  companion-brass: "#9B4426"
  companion-brass-soft: "#FBF4E9"
  accent-teal: "#2D5C57"
  accent-teal-soft: "#EDF5F4"
  error: "#B83B32"
  error-soft: "#FDF2F1"
---

# UNNCStudy — Warm Academic Blue（偏暖蓝学术风）

## 核心架构与视觉原则

1. **偏暖蓝学术纸墨**：以温润象牙纸 `#FAF8F1`、同色工作台顶栏、瓷白纸页 `#FDFDFB` 承载主体，以钢笔墨蓝 `#193D5B` 为主色、古铜赭石 `#9B4426` 为暖色平衡，既有学术沉淀又保有书桌温度。
2. **无侧栏顶部工作室架构**：桌面端拆除常驻 228px 后台左栏，改用顶部居中工作室导航（`今天` → `课程与资料` → `任务中心` → `回忆练习` → `自习` → `练习记录`）。768px 及以下使用六项底栏，抽屉保留次级入口。
3. **主页大日历翻页书摊（`TodayCalendar.tsx`）**：
   - 桌面端全宽居中呈现，顶部收拢「学习日历 + 月份切换 + 显示本周/整月 + 回到今天」一体化报头。
   - 左页为温润暖蓝月历格（暖蓝印章选中态 + 暖蓝细环今日态），右页以竖向书折线分隔，承载衬线日期标题、分段模块切换（`任务 / 复习 / 练习记录`）与随身备忘箱。
   - 大日历下方双栏并排「本次学习」与「课程书架」。

## 交互和扩展原则

学习时应能看出当前课程、正在做的事和下一步。校园建筑线稿与植物插画保留在页眉和课程页边。窄屏先收小插画并留出文字空间。衬线标题建立层级，同一阶段只用一个主标题。正文采用易读系统字体，解释性段落以约 68 字符为宜。墨蓝用于主要操作，赭色强调当前项，成功与错误同时提供文字。浅分隔线只用于装饰。普通文字对比度至少 4.5∶1，焦点和关键图形至少 3∶1。

| 组件 | 桌面 | 手机 |
|---|---|---|
| 操作与表单 | 主要按钮 40–44px，图标 32–40px，有名称和提示 | 主要按钮和输入 44–48px，图标触控区至少 44px，输入字号 16px |
| 导航 | 顶栏与当前位置对应，支持 Tab 和键盘激活 | 底栏预留安全区，正文和浮动操作共享 `--workbench-dock-space` |
| 弹窗 | 打开时焦点进入，关闭后返回触发点，危险操作明确说明影响 | 短操作靠下，长表单内部滚动。隐私、错误和按钮按阅读顺序排列，键盘弹出后仍可达 |
| 列表与选择 | 筛选保留上下文，方向键按组件语义移动，回车确认 | 长文件名和课程名允许换行，空数据、无匹配、全部完成分别说明 |
| 学习 | 聚焦和全景视图共用同一份作答与当前题。日历方向键移动焦点，翻卡支持首尾键 | 选题开始按钮避让底栏，输入扩展，左右滑动翻卡同时保留点击入口 |

### 反馈、恢复与动效

默认、悬停、按下、可见焦点和选中状态使用稳定几何尺寸。禁用给出原因。复用 ActionControl、ActionPendingLabel 与 useActionPending，预留等待文案和指示器空间。同一次操作只提交一次。成功以实际回执为准。持久错误放在相关字段或操作旁，并保留输入和恢复入口。短通知不能独自承载重要错误。

上传区分本地选择、传输、后台处理和待确认。保存中可继续编辑。显示已确认保存的题数。部分批改只统计确认项，异常保留原答，结果未知先核对，禁止自动重发。保持服务端权限、计分与题额规则。

按压立即反馈，悬停约 120ms，切换 150–180ms，弹窗与翻卡约 180–240ms。优先透明度和位移，允许连续逆向操作。减少动态效果时直接展示最终状态，避免遮罩残留、焦点丢失和加载跳动。

### 新组件验收

复用现有语义变量和 Radix 原语。核对 320、375、390、430、600、768、769、1024、1280、1440、1920px，含 150% 和 200% 放大、虚拟键盘及底部安全区。用长中英文、无数据、离线重试、重复点击、中文输入法和快速开关检查实际控件。按压目标小于 32ms，加载反馈小于 50ms，等待前后宽高不变。记录 Chromium、WebKit 与真实 Safari 各自的验证范围，模拟数据单独注明。

### 信息层级与状态一致性

主导航、底栏和抽屉读取同一份主入口定义，保留次级入口与返回焦点。可用模块提供键盘能触发的直接入口，规划项保持静态。小字承载日期、额度、排序或操作说明时，也须在实际背景达到 4.5∶1。校园线稿和植物插画可保留淡色。

窄屏优先露出课程名、首份资料和可执行的练习入口。跨课程管理、筛选及回收站可收起，保留数量和恢复路径。首次为空与筛选无结果分别提供下一步和清除条件。统计按实际可见范围标记本页或本月，已排期与建议分开计数。

进入作答时，等路由完成滚动恢复后再定位未答题。书签按已保存的答案确定位置，来源名称可完整查看。报告摘要、展开内容和复习建议使用同一判定。隐藏低频删除操作时，同步验证确认取消、回执丢失、刷新重试和恢复。失败后的恢复操作应能直接找到。
