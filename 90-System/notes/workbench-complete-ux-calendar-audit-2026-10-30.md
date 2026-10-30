<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
# UNNC 学习工作台全链路 UI/UX 极致体验与大日历深度串联重构规范
> 编写时间：2026-10-30  
> 审查基线：`origin/main`（涵盖工作台前端应用、底层数据模型、练习批改与审查管道）  
> 视觉基调：**诺丁汉学术经典蓝（Nottingham Academic Blue）+ 纯净象牙纸张质感**  
> 核心红线：**【恪守边界】不可加课表功能**。工作台专注于“任务 DDL + 错题复习 + 练习追踪”三位一体，外部学校课表由 Google 日历 Personal Timetable 独立管理，工作台绝不越界引入课表数据，保持系统纯粹、专注、轻量。  
> 核心目标：**重塑“今天”页大日历与底层功能串联，消除全链路交互死锁与摩擦，让用户感到使用十分愉快、方便、专注、从容**

---

## 一、 审美重塑与设计哲学：诺丁汉学术经典蓝（Academic Blue Sanctuary）

### 1. 审美基调：传承英国诺丁汉名校学府气韵
用户明确指示：“**我喜欢这个蓝色**”。

这个高雅、深邃的蓝色具有深厚的名校学术渊源（英国诺丁汉大学官方经典色即为 **Nottingham Blue**，搭配纯正学府蓝）。它不同于互联网产品的廉价科技蓝，而是一种能够**让人瞬间沉静心绪、专注思考、感到理智与安心的学术庄重之蓝**。

本规范正式确立：**以“诺丁汉学术经典蓝（Academic Navy Blue）”作为全站唯一的品牌灵魂色**，彻底结束之前深林绿与皇家蓝的杂乱割裂，构建一套高阶名校学府设计系统：
- **学术深蓝（Oxford Navy）`#162f65` / `#1e3a8a`**：主品牌、重要标题、核心导航、深邃背景；
- **经典学者蓝（Classic Scholar Blue）`#2563eb` / `#2851a3`**：核心交互按钮、进度高亮、操作反馈；
- **冰蓝衬底（Ice Blue Subtle）`#f0f5ff` / `#e0ecfe`**：卡片强调、选中状态胶囊、聚焦微光；
- **象牙温润纸张（Warm Ivory Paper）`#fcfbfa` / `#f8fafc`**：告别刺眼冷灰，模拟高品质教材与活页纸张质感；
- **墨黑高对比文字（Scholarly Ink）`#17233d`**：长时间阅读不刺眼、边缘极其锐利清晰。

---

## 二、 “今天”页大日历（Today Calendar）深度解构与底层功能串联诊断

“今天”页不仅是用户打开工作台的第一屏，更是掌控学业节奏的**中枢调度台（Central Cockpit）**。然而当前线上实现（[`TodayCalendar.tsx`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/TodayCalendar.tsx) 与 [`today-calendar.css`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/today-calendar.css)）存在严重的使用不便性，且与底层功能（任务中心、艾宾浩斯复习调度）严重脱节。

```mermaid
flowchart TD
    subgraph 现状: 割裂且低效的大日历
        Grid[左侧月历: 只有光秃秃数字和单一黑圆点] --> BlindClick[盲猜点击某天]
        BlindClick --> SplitTabs[右侧 3 个互斥 Tab: 任务 / 练习 / 建议复习]
        SplitTabs --> Switch1[来回切 Tab 查看当天安排]
        SplitTabs --> Bombard[选“今天”被所有历史逾期与未排期任务轰炸淹没]
        HiddenSched[建议复习隐藏在 details 折叠框与 date input 填空] -. 操作摩擦极大 .- SplitTabs
    end
```

### 1. 核心边界明确：坚决不加课表功能
- **红线指令**：用户明确要求：**“不可加课表功能”**。
- **定位确立**：工作台坚决不侵入学校教务排课体系，不引入 Personal Timetable、上课时间或教室等课程事件。学校课表由用户在手机/原生 Google 日历中独立从容管理；
- **工作台大日历聚焦的三大核心维度**：
  1. 🔴 **任务与作业 DDL（Tasks & Deadlines）**：作业截止、研讨准备、阶段汇报；
  2. 🟢 **艾宾浩斯复习强化（Spaced Repetition）**：错题到期强化、薄弱知识点主动回忆；
  3. 🔵 **练习打卡与成效足迹（Practice Footprint）**：当天已作答回忆题与掌握度。

### 2. 交互与布局层面的三大使用不便性（UI/UX Inconveniences）

#### ① 纯数字 + 单一盲点，彻底丧失日历的“一眼概览”价值
- **现状代码**：[`TodayCalendar.tsx#L105-L125`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/TodayCalendar.tsx)
  日历网格只渲染日期数字和一个统一的 `span.calendar-dot`（4x4px 单色小圆点）。
- **严重不便**：
  只要当天有待办任务、或者曾经做过题、或者有建议复习，格子底下都是同一个单色小圆点！
  用户看日历完全是一头雾水：**根本不知道哪天有紧急 DDL、哪天有几道错题待复习**！用户为了找一个作业截止时间，必须像扫雷一样在日历格子上挨个点击，然后把视线移到右侧面板逐个查看。大日历沦为一个纯摆设的“数字矩阵”。

#### ② 三模块切换（任务 / 练习 / 建议复习）人为割裂每日学业流
- **现状代码**：[`TodayCalendar.tsx#L275-L295`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/TodayCalendar.tsx)
  右侧信息栏被切成三个独立的互斥 Tab：`[任务] [练习] [建议复习]`。
- **严重不便**：
  学生看某一天的安排，期望看到的是**“这一天的完整学业行程”**（有哪些 DDL、有哪些到期错题需要攻克、今天做完了哪些题）。但当前设计下，用户看完了任务，必须手动点第二个 Tab 看做题，再点第三个 Tab 看建议复习，来回切换极其烦琐。

#### ③ 历史逾期与未安排日期的“无脑堆叠轰炸”
- **现状代码**：[`TodayCalendar.tsx#L150-L165, L305-L330`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/TodayCalendar.tsx)
  当用户选中“今天”时，右侧列表直接将所有历史 `carried`（逾期未完成任务）全部堆在上方，把所有 `undated`（未设定日期的按需任务）全部堆在下方。
- **严重不便**：
  若学生积累了几个未勾选的历史任务或若干按需资料，一选今天，右侧瞬间被十几个任务塞爆！真正“今天截止”的核心任务被挤在中间夹缝里，形成巨大的视觉混乱和焦虑感。

---

### 3. 底层功能串联断裂的核心症结：复习排期的“自残式”交互隐藏

- **现状代码**：[`TodayCalendar.tsx#L480-L510`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/TodayCalendar.tsx)
  ```tsx
  <details>
    <summary>加入任务中心</summary>
    <label>安排日期 <input type="date" value={...} /></label>
    <button type="button" onClick={...}>保存安排</button>
  </details>
  ```
- **底层断层**：
  算法明明已经算好了遗忘曲线和推荐复习日期，系统却把“纳入待办”藏在一个极其隐蔽的 `<details>` 折叠菜单里！点开后还强迫学生面对一个原生的日期输入框，让学生自己确认甚至重选手输！
  **这本该是一个一键完成的高光时刻**，却被包装成了一道充满操作摩擦的表单填空题。

---

### 4. 纯粹、现代的“一体化学业大日历”深度重构方案

```mermaid
graph TD
    subgraph 现代化重构后的一体化学业大日历
        Header[顶部年月导航 + 快速回今天 + 视图切换]
        
        subgraph 左侧: 全景学业网格 (Big Interactive Grid)
            DayCell[日期单元格: 充裕尺寸 1:1 比例]
            Pill1["🔴 紧急DDL: OCSA CW1 (红色胶囊)"]
            Pill2["🟢 建议复习: 巩固薄弱点 2 题 (绿色胶囊)"]
            Pill3["🔵 练习足迹: 已练 4 题 · 85% (蓝色胶囊)"]
            DayCell --> Pill1
            DayCell --> Pill2
            DayCell --> Pill3
        end
        
        subgraph 右侧: 今日学业时序流 (Today Study Stream)
            TimelineTime[清晰分层呈现]
            T1["🔴 今日截止: 15:00 OCSA 课程作业 (行首可直接打勾完成)"]
            T2["🟢 今日到期复习: 宏观经济回忆题 2 道 (点击 [一键排期] 或 [立即开始])"]
            T3["🔵 今日练习成果: 已完成 1 组练习 · 掌握度 90%"]
            TimelineTime --> T1
            TimelineTime --> T2
            TimelineTime --> T3
        end
        
        Header --> DayCell
        DayCell -- 点击某天 --> TimelineTime
    end
```

#### 关键改动与代码重塑指标：
1. **日历格内直接渲染彩色语义事件胶囊（Event Pills）**：
   - 彻底摒弃毫无意义的单黑点；
   - 每个日期格子支持显示最多 2 条彩色微型标签，超出显示 `+N 项`：
     - 🔴 **红色 DDL 胶囊**：待办作业截止（如 `Due 15:00: 作业`）；
     - 🟢 **绿色复习胶囊**：AI 遗忘曲线建议的错题强化（如 `复习 2 题`）；
     - 🔵 **蓝色练习胶囊**：当天已完成的练习记录（如 `已练 4 题`）；
   - 一眼扫过，整月作业截止高峰期、复习节奏、练习足迹清清楚楚！
2. **右侧面板改造为“今日学业时序流（Today Study Stream）”**：
   - 废弃割裂的三个互斥 Tab；
   - 将当天的“截止任务”、“建议复习”与“练习成果”按重要性统一融合成清晰的学业流；
   - 历史逾期任务独立收拢进顶部的温和折叠卡片 `⚠️ 历史逾期需关注 (2 项)`，绝不再污染当天的日程视线。
3. **一键智能排期药丸（Smart Scheduling Pill）**：
   - 建议复习项旁边直接显示高亮按钮：`[ 📅 纳入明日待办 (09:00) ]`；
   - 点击后伴随微动效直接进入待办中心，日历上瞬间点亮对应的绿色事件条，给学生即时、爽快的掌控感。

---

## 三、 全链路交互逻辑不便性综合重构规范

整合此前各专项审计中锁定的核心阻断点，形成全链路标准规范：

### 1. 今日任务卡片（Today Tasks）——“从容一触即消”
- **取消强制只露 2 项折叠**：
  移除 [`AccountToday.tsx`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/AccountToday.tsx) 中的 `group.items.slice(0, 2)`，逾期与今日任务全量自然展现，未来任务按需折叠；
- **消除 DOM ID 碰撞 Bug**：
  绑定 ID 统一重构为唯一特征串 `id={`task-check-${task.pageId || task.id}`}`，根除点击折叠误触外露第 1 项的致命错位；
- **行首原生复选框（支持直接勾选）**：
  任务左侧提供 44px 舒适热区的原生复选框，点击打勾带优雅的划线动效；后台自动记录并同步，彻底告别“为了打个勾必须切去任务中心翻找”的荒谬路径。

---

### 2. 回忆练习作答页（Recall Practice Flow）——“沉浸心流、自由退出”
- **彻底解锁“返回”按钮**：
  移除 [`RecallAnswerPage.tsx#L446`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/RecallAnswerPage.tsx) 的 `disabled={locked || Boolean(draftContent)}` 惩罚性死锁。任何时候点击返回，若有未保存内容，优雅弹出人性化确认窗口：
  > “还有未保存的作答草稿。确认离开吗？（系统已在当前设备为你临时保留，稍后可随时继续）”
- **底部悬浮控制台（Sticky Floating Action Bar）**：
  在屏幕底部常驻半透明磨砂玻璃栏（`backdrop-filter: blur(16px)`），显示当前已写题数、自动保存状态，并常驻“开始 AI 批改”按钮。学生做完前两题想测一下，抬手即点，无需一路滚到底部；
- **单题聚焦模式（Focus Stepper）**：
  提供“单题卡片聚焦”与“全景滚动”双视角切换，让学生在面对 15 道长题时能专注当前一题，消除信息过载。

---

### 3. 批改报告页（Grading Report）——“正向反馈、一键闭环”
- **建议复习行内一键排期**：
  在每道题的复习建议旁直接安放 Primary 按钮：`[ 📅 一键按建议排期（明早 09:00）]`，点击后直接完成任务创建并显示绿色勾选反馈，零跳出闭环；
- **错题与掌握度看板**：
  报告顶部提供清晰的熟练度三色指示胶囊，并提供 `[全部]` 与 `[仅看错题/薄弱项]` 快速切换，让考前复习直击靶心；
- **要点对比折叠手风琴**：
  正确题目默认收起冗长解析，错误题目自动高亮展开缺失要点对比。

---

### 4. 课件伴读与“帮我理解”（PDF & AI Companion）——“视线连贯、指哪打哪”
- **PDF Reader 补全 TextLayer 文本层**：
  在 [`pdf-reader.tsx`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/pdf-reader.tsx) 的 `<canvas>` 上方叠加渲染标准绝对定位的 PDF.js `TextLayer`，彻底恢复学生在电脑或平板上对 PPT/PDF 课件的鼠标高亮、划词与复制能力；
- **伴读抽屉化（Side Drawer Architecture）**：
  彻底废除居中遮罩模态框 `<dialog className="material-actions-card">`，改为屏幕右侧滑出的伴读抽屉。学生视线左侧看课件公式，右侧看 AI 讲解，划词即可提问，彻底消灭“打开弹窗挡住课件盲打”的尴尬。

---

### 5. 资料上传与任务编辑（Intake Flow）——“常识至上、拒绝官僚”
- **时区与时间选择器常识化**：
  默认固定为 `北京时间 (UTC+08:00)`，折叠收起 105 个时区下拉框；时间输入精度恢复为标准分钟（`step="60"`），消除毫秒级选择障碍；
- **全面重写技术排障文案**：
  彻底废除“CAS 冲突”、“回执尚未核对”、“幂等凭据”等技术警示，全部替换为充满温度的人性化提示（如：“网络有些波动，你的草稿已保存在本地，点击重试即可”）。

---

## 四、 后台管道韧性与过度审查松绑总览（Pipeline Resilience）

系统 UI 的流畅必须建立在底层服务的稳定之上。此前审计中发现的所有致命审查硬伤，必须协同松绑：

```mermaid
graph LR
    subgraph 批改死锁消除
        D1["校验失败 (UNSAFE_OUTPUT)"] --> D2["outcome 置为 reported<br/>job.state 置为 failed"]
        D2 --> D3["允许报告查看失败原因<br/>解除 409 重试与归档删除拦截"]
        D4["解耦 verdict: incorrect 与 errorKind: minor (支持微小计算笔误)"]
        D5["废除 usableGuidedPrompt 强求单问号与结尾问号的死板正则"]
        D6["帮我理解 schema 移除 limitation 强制非空要求"]
    end

    subgraph 上传误杀解封
        U1["放行 Word 域代码 (DATE, REF, SEQ, Zotero, EQ等)"]
        U2["解除 PPT ppt/embeddings/ 封杀 (放行 Excel 嵌入图表) 与 ZIP64"]
        U3["正文过滤彻底移除 HTML 标签正则 (放行数学不等式与代码泛型)"]
        U4["截止时间校验松绑: 允许自然语言日期通过模型转换，不强求课件印 ISO 串"]
    end
```

1. **彻底粉碎 422“三重僵尸死锁”**：
   - [`cloud/learning/service.ts`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/cloud/learning/service.ts)：后置校验异常不再定性为 `outcome: "unknown"`，而是标记为 `job.state: "failed"`；
   - [`lib/learning/domain.ts`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/learning/domain.ts)：放行失败会话的删除与重试；
2. **放行常见作答与引导语法**：
   - 允许学生在回答中出现微小笔误（`minor`），不再强制定为 `partial` 导致 Schema 拒绝；
   - 放行双问号或复合引导提问，不再因正则匹配失败直接拒生成；
   - 伴读“帮我理解”不强制要求模型回答必须输出 `limitation` 字段；
3. **彻底终结课件上传“敏感词误杀”**：
   - 放行 Word 域代码（DATE、SEQ、REF、Zotero 引用等）；
   - 放行 PPT 中内嵌的 Excel 练习表（`ppt/embeddings/`）；
   - 彻底清除以 HTML 标签正则过滤正文的逻辑，放行数学不等式 `x < y > z` 与代码泛型 `List<string>`。

---

## 五、 诺丁汉学术经典蓝 Design Tokens 完整标准规范（CSS Variables）

在 [`design-tokens.css`](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/design-tokens.css) 中确立全站基础变量：

```css
:root {
  /* ================= 诺丁汉学术经典蓝主色系（经典名校学府蓝） ================= */
  --primary: #1e3a8a;               /* 诺丁汉经典深蓝：稳健、深邃、权威 */
  --primary-hover: #172554;         /* 按钮 Hover 深沉色 */
  --primary-light: #2563eb;         /* 交互高亮蓝 */
  --primary-foreground: #ffffff;    /* 纯净白文字 */

  /* ================= 视觉重点与指示（冰蓝与青竹辅色） ================= */
  --accent-ice: #eff6ff;            /* 轻柔冰蓝背景：高频用于选中项与高亮区 */
  --accent-ice-border: #bfdbfe;     /* 冰蓝精致边框 */
  --accent-ice-fg: #1d4ed8;         /* 冰蓝文字强调 */
  --accent-emerald: #059669;        /* 辅助辅色：代表已掌握、已完成打勾 */

  /* ================= 纸张与背景（象牙温润纸张质感） ================= */
  --background: #f8fafc;            /* 纯正学术白纸微灰底色，极度护眼抗疲劳 */
  --card: #ffffff;                  /* 纯白卡片表面 */
  --card-foreground: #0f172a;       /* 浓墨级高清晰正文 */
  --border: #e2e8f0;                /* 优雅中性边框 */
  --border-subtle: #f1f5f9;         /* 细腻分割线 */
  --input: #cbd5e1;                 /* 输入框边框 */
  --ring: #3b82f6;                  /* 键盘无障碍呼吸光环 */

  /* ================= 日历与状态语义色（高辨识度） ================= */
  --status-ddl: #e11d48;            /* 紧急作业截止（玫瑰红） */
  --status-ddl-bg: #fff1f2;
  --status-review: #059669;         /* 建议复习强化（苍翠青） */
  --status-review-bg: #ecfdf5;
  --status-practice: #2563eb;       /* 练习足迹（学者蓝） */
  --status-practice-bg: #eff6ff;

  /* ================= 排版与人体工程学尺寸 ================= */
  --measure-reading: 68ch;          /* 单列舒适阅读宽度上限 (约 720px) */
  --font-study-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  --font-study-serif: "New York", "Didot", "Georgia", "Songti SC", serif;
  
  /* ================= 柔和纸张漫反射投影 ================= */
  --shadow-paper: 0 1px 3px rgba(15, 23, 42, 0.05), 0 1px 2px rgba(15, 23, 42, 0.03);
  --shadow-card: 0 4px 12px -2px rgba(15, 23, 42, 0.06), 0 2px 4px rgba(15, 23, 42, 0.04);
  --shadow-floating: 0 16px 36px -4px rgba(15, 23, 42, 0.12), 0 6px 16px rgba(15, 23, 42, 0.06);
}

/* ================= 核心排版安全规则（全站强制生效） ================= */
.study-text,
.grading-report-page p,
.recall-answer-page p,
.today-workspace p {
  overflow-wrap: break-word !important;
  word-break: normal !important;
  hyphens: auto !important;
  text-wrap: pretty;
  line-height: 1.75;
}

/* 消除公式垂直错位 */
.study-math {
  display: inline-block;
  vertical-align: baseline !important;
  padding: 0 0.2em;
}
```

---

## 六、 终极重构分阶段实施落地路线图（Roadmap）

```mermaid
timeline
    title UNNC 学习工作台体验重塑实施总路线 (不含课表)
    Phase 1 : 紧急止血与视觉洗练 (0 - 3天)
            : 统一全站色调为诺丁汉学术经典蓝 (#1e3a8a)
            : 展开今天页任务，彻底修复 DOM ID 冲突
            : 修复全站英文与公式恶性中途断裂 (hyphens: auto)
            : 截止时间默认锁定北京时间，移除 105 时区下拉
            : 解除做题页返回按钮 disabled 锁定
            : 解除批改 422 三重死锁与 incorrect+minor 报错
    Phase 2 : 大日历升级与核心闭环 (3 - 7天)
            : 大日历引入红绿蓝三色事件胶囊 (DDL截止/建议复习/练习足迹)
            : 大日历右侧改造为今日学业时序流 (Today Study Stream)
            : 日历与批改报告行内提供 [一键按建议排期] 按钮
            : 今天页行首增加原生勾选复选框，即点即完成
            : 做题页增加半透明悬浮控制条 (随时开始批改)
            : 报告页增加 [仅看错题与薄弱项] 过滤开关
    Phase 3 : 沉浸伴读与体验升华 (1 - 2周)
            : PDF Reader 渲染 TextLayer 文本层，恢复划词高亮
            : "帮我理解"改造为右侧滑出抽屉 (Drawer)
            : 引入沉浸单题模式与全景模式切换
            : 增加微动效与骨架屏，消灭布局跳动
```

---

## 七、 总结

恪守**“不可加课表功能”**的系统边界，以**诺丁汉学术经典蓝**为审美基石，将“今天”页大日历从一个死板的单点数字格升级为**“串联作业 DDL、复习建议与做题记录的时序中枢”**，并彻底铲除导致死锁与误伤的繁文缛节，工作台将从根本上完成蜕变——成为一个真正让学生**感到好用、爱用、每天打开都倍感从容与愉悦的数字学习庇护所**。
