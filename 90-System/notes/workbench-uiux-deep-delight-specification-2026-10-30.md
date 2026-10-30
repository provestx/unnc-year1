<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
# UNNC 学习工作台极致 UI/UX 深度体验重构规范
> 编写时间：2026-10-30  
> 审查基线：`origin/main`（涵盖 `90-System/workbench/` 的全部 CSS、组件、状态机与渲染流水线）  
> 设计目标：**消除一切交互摩擦与视觉割裂，打造沉浸、温润、从容、愉悦的大学学习数字庇护所（Study Sanctuary）**

---

## 一、 设计哲学与人文关怀总纲（Design Philosophy）

学习工作台不是企业 ERP，也不是数据库管理控制台，它是陪伴学生度过紧张学业、备战考试、消化复杂讲义与整理思维的**专属学习空间**。

### 核心设计原则：从“防御性冷酷系统”到“温润从容的学习伴侣”
1. **心流无阻（Frictionless Flow）**：
   - 严禁任何强行把用户扣留在当前页面的操作（如敲了字就把返回按钮禁用）；
   - 严禁任何割裂核心闭环的操作（如批改报告算出了复习时间却强迫跳去任务中心排期）；
   - 严禁任何遮挡阅读视线的居中模态弹窗（如“帮我理解”遮挡背后的课件正文）。
2. **温润雅致（Scholarly Serenity & Warmth）**：
   - 彻底消灭系统内“深林绿”与“皇家蓝”的两套冲突色系，确立统一的**学院墨绿（Oxford Forest Green）+ 青竹强调（Bamboo Lime）+ 暖调纸张（Warm Paper）**设计系统；
   - 严禁将底层分布式技术术语（CAS 冲突、幂等操作、回执校验、Reclaim 回收）直接砸在学生脸上，全量转化为温和、可操作、充满人文关怀的语言。
3. **随手可得（Immediate Delight & Ergonomics）**：
   - 今天页“一眼看清、一触即勾”，消灭强制折叠，修复 DOM ID 冲突；
   - 批改报告“一秒定位薄弱项、一键接受建议排期”；
   - 课件阅读支持真实的划词高亮，右侧抽屉式伴读答疑。
4. **毫末严谨（Typographic & Mathematical Craftsmanship）**：
   - 彻底废除导致中英文单词在任意字符处断裂的 `overflow-wrap: anywhere`；
   - 解决 KaTeX 数学公式基线抖动，优化衬线体在中英文系统上的降级渲染，正文行宽严格遵循 65ch 人体工程学舒适区间。

---

## 二、 视觉设计系统深度规范（Visual Design System & Tokens）

```mermaid
mindmap
  root((工作台视觉系统))
    色彩系统
      主色: 学院深林绿 #143A34
      辅色/强调: 青竹嫩绿 #D1ED89 / 雅致橄榄 #4A7C59
      纸张底色: 暖调学术白 #F8F9FA / 纯净卡片 #FFFFFF
      状态色: 琥珀金 #B45309 / 珊瑚红 #BE123C / 苍松青 #15803D
      彻底消灭: 历史遗留蓝 #30529C 杂色污染
    字体排版
      正文: 系统级中英双语优质 Sans-serif
      标题: 现代学术 Serif / 高品质无衬线
      公式: KaTeX 严谨基线对齐
      排版防断裂: break-word + hyphens auto
      阅读宽度: 严格限定 65ch (680-740px)
    空间与层级
      圆角: sm 6px / md 10px / lg 14px / xl 20px
      阴影: 柔和纸张漫反射 (0 2px 8px rgba(0,0,0,0.04))
      层级: 抽屉 > 对话框 > 悬浮条 > 主卡片 > 纸张底色
```

### 1. 调色板重构与全站色彩和谐化（Color Palette）
当前线上存在严重的色彩割裂：侧边栏是暗绿（`#143a34`），而批改报告、做题页却硬编码着皇家蓝（`#30529c`），导致跨页面切换时有强烈的“拼凑感”。本规范确立全站唯一调色板：

```css
:root {
  /* ================= 核心品牌与主色（深林学院绿） ================= */
  --primary: #143a34;              /* 沉稳、学术、内敛的主题色 */
  --primary-hover: #0e2b26;        /* 按钮 hover 深沉渐变 */
  --primary-foreground: #ffffff;   /* 纯白文字 */
  
  /* ================= 视觉亮点与交互高亮（青竹嫩绿） ================= */
  --accent-lime: #d1ed89;          /* 高亮底色、激活项指示、品牌徽章 */
  --accent-lime-fg: #153b35;       /* 搭配高亮的深墨文字 */
  --accent-soft: #edf5eb;          /* 次级轻柔背景 */
  --accent-soft-fg: #235347;       /* 次级高亮文字 */

  /* ================= 纸张与背景（告别冷灰，拥抱温润） ================= */
  --background: #f8f9fa;           /* 温润学术纸张底色，低刺激、高耐读 */
  --card: #ffffff;                 /* 干净纯白卡片 */
  --card-foreground: #1c2e2a;      /* 高对比度易读深墨文本 */
  --border: #e2e8e5;               /* 细腻淡雅边框 */
  --border-subtle: #edf1ef;        /* 极淡分割线 */
  --input: #dce4e0;                /* 输入框边界 */
  --ring: #4a7c59;                 /* 键盘无障碍 Focus Ring */

  /* ================= 语义状态色（温和而不刺眼） ================= */
  --success: #15803d;              /* 掌握良好、测试通过 */
  --success-bg: #f0fdf4;
  --success-border: #bbf7d0;
  
  --warning: #b45309;              /* 部分正确、待确认、按需 */
  --warning-bg: #fffbeb;
  --warning-border: #fde68a;
  
  --destructive: #be123c;          /* 错误、逾期、高危操作 */
  --destructive-bg: #fff1f2;
  --destructive-border: #fecdd3;

  /* ================= 阴影层次（细腻漫反射纸质投影） ================= */
  --shadow-subtle: 0 1px 2px rgba(20, 58, 52, 0.04);
  --shadow-card: 0 2px 8px -2px rgba(20, 58, 52, 0.06), 0 1px 3px rgba(20, 58, 52, 0.04);
  --shadow-popover: 0 12px 32px -4px rgba(20, 58, 52, 0.12), 0 4px 12px rgba(20, 58, 52, 0.06);
}
```

---

### 2. 排版、字体与断词规范（Typography System）

#### ① 彻底根治中英文恶性断词
全站 CSS 严厉禁用 `overflow-wrap: anywhere;` 与 `word-break: break-all;`，将其统一升级为具备断字连字符支持的学术阅读排版规则：
```css
/* 全局文本排版安全规范 */
.study-text,
.grading-report-page p,
.recall-answer-page p,
.today-workspace p {
  overflow-wrap: break-word;       /* 仅在必要时长词换行 */
  word-break: normal;             /* 严禁在英文单词正中间强行切断 */
  hyphens: auto;                  /* 自动连字符支持（在音节处优雅断行） */
  text-wrap: pretty;              /* 现代浏览器防止孤字尾行 */
}
```

#### ② 黄金阅读行宽（Ergonomic Measure）
人眼在持续阅读学术材料时的最佳行宽为 **55 到 70 个英文字符（或 35 到 45 个中文字）**：
- 批改报告正文、题目题干、解析文字的最大宽度严格收拢至 `max-width: 68ch`（约 720px）；
- 严禁将单列阅读文字拉满至 960px 甚至屏幕全宽，彻底消除从左端读到右端产生的眼球追踪疲劳。

#### ③ KaTeX 数学公式优雅对齐
修正 `components/study-text.css` 中对公式基线的扭曲：
```css
/* 修复公式垂直错位 */
.study-math {
  display: inline-block;
  vertical-align: baseline;       /* 恢复自然基线，严禁强制 middle 导致上下浮动 */
  padding: 0 0.2em;               /* 公式与左右文本留出微小呼吸空隙 */
}
.study-math-block {
  display: block;
  margin: 1.2em auto;             /* 块级公式居中并给予充裕上下间距 */
  text-align: center;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
}
```

---

## 三、 核心模块 UI/UX 深度重构蓝图（Component-Level Overhauls）

---

### 模块 1：今天页（Today Dashboard）——“一目了然、一触即销”

```mermaid
graph TD
    subgraph 重构前的痛苦
        Old1["强制折叠: 今日3个任务被折叠1个"]
        Old2["DOM ID 冲突: 点折叠项误勾选中第1项"]
        Old3["只能看不能勾: 点击只进只读详情页，勾任务要绕大弯"]
    end

    subgraph 重构后的愉悦
        New1["全量平铺: 今日与逾期任务清晰展开，重点一览无余"]
        New2["独立自增ID: 每个卡片拥有全局唯一 Key，精准触发"]
        New3["行首原生复选框: 44px 舒适触控区，打勾带微动效完成任务"]
        New4["快捷时间胶囊: 逾期亮红、今日亮墨绿、按需置灰"]
    end
```

#### 关键改动落地细则：
1. **取消强制折叠**：
   - 移除 `AccountToday.tsx` 中的 `group.items.slice(0, 2)`。
   - “逾期”与“今日”任务全部平铺展现；仅当“之后（未来任务）”超过 5 项时才允许用户自主折叠。
2. **解决 DOM ID 命名冲突**：
   - 将标签绑定 ID 重构为 `id={`today-task-${task.pageId || task.id}`}`，确保全局唯一，绝不使用循环切片的数组索引。
3. **增加行首直接完成复选框（Direct Action Checkbox）**：
   - 在任务卡片最左侧放置 20x20px 的交互复选框（外层带有 44x44px 的透明热区，兼顾手机平板点击）；
   - 点击时触发平滑的 SVG 勾选弹性动画（Spring animation），文字增加轻微删除线，延迟 400ms 移入已完成分区，给予学生满满的成就感。

---

### 模块 2：主动回忆做题页（Active Recall Practice）——“沉浸专注、退出从容”

```mermaid
graph LR
    subgraph 沉浸做题体验重塑
        A[顶部简雅进度条: 答题进度 3/8] --> B[核心答题卡: 单题居中聚焦，文字排版清晰]
        B --> C[右侧大字号 Markdown 答题框: 支持公式快捷键]
        C --> D[底部悬浮控制台: 实时显示自动保存状态]
        D --> E[随时可点: 开始批改 / 退出挽留而非置灰]
    end
```

#### 关键改动落地细则：
1. **解脱“返回”按钮禁用锁定**：
   - 彻底删除 `<button disabled={locked || Boolean(draftContent)}>` 的死锁逻辑；
   - 用户任何时候点击“返回回忆练习”，若有未保存内容，优雅弹窗提示：
     > **要离开本次练习吗？**  
     > 你写的内容已临时缓存在当前设备。确认退出后，之后仍可随时回来继续作答。  
     > `[继续写题]`  `[退出并保留草稿]`
2. **底部常驻悬浮控制台（Floating Sticky Action Bar）**：
   - 取消滚到几千像素底部才能找到提交按钮的糟糕设计；
   - 在屏幕底部常驻一个高斯模糊（`backdrop-filter: blur(12px)`）的悬浮栏：
     - 左侧显示实时状态：`● 已自动保存 · 已写 4/10 题`；
     - 中间显示快捷导航：`[上一题]` `第 4 题` `[下一题]`；
     - 右侧显示主操作按钮：`开始 AI 批改（已写 4 题）`。用户无论滚动到哪一题，随时可以一键提交批改。
3. **分题卡片式沉浸聚焦（Question Focus Card）**：
   - 支持“单题沉浸模式”与“全览速记模式”一键切换；
   - 沉浸模式下，整屏只展示当前题目与答题框，屏蔽其他 9 道题的干扰，帮助学生进入心流状态；
   - 支持键盘快捷键：`Cmd + Enter` 提交本题并跳下一题，`Cmd + Shift + G` 开始批改。

---

### 模块 3：批改报告与复习闭环（Grading Report）——“正向激励、一键排期”

```mermaid
sequenceDiagram
    autonumber
    actor Student as 学生
    participant Report as 批改报告页
    participant Scheduler as 一键排期内核
    participant Today as 今天待办中心

    Student->>Report: 查看批改结果
    Note over Report: 顶部仪表盘: 8道题中 6道掌握，2道需强化
    Report-->>Student: 针对错题显示: "复习建议: 明天 09:00 强化记忆"
    Student->>Report: 点击建议旁的 [一键按此建议排期] 按钮
    Report->>Scheduler: 创建复习任务 (日期: 2026-10-31 09:00)
    Scheduler-->>Report: 排期成功回执
    Report-->>Student: 按钮变为绿色勾选: "✓ 已安排至明天待办"
    Note over Student,Today: 无需跳出报告! 闭环即时完成!
```

#### 关键改动落地细则：
1. **行内“一键接受复习建议”（Inline Schedule Button）**：
   - 废弃当前只给跳转链接的冷漠设计；
   - 在每个题目的复习建议旁直接安放 Primary 按钮：`[ 📅 一键安排复习（明早 09:00）]`；
   - 点击后原地转化为已排期反馈：`✓ 已安排至明天复习待办`，同时今天页和日历自动入账，零页面跳出。
2. **报告顶部战绩看板（Mastery Dashboard）**：
   - 报告顶部增加优雅的三色进度胶囊：
     - 🟢 熟练掌握：`6 题`
     - 🟡 细节遗漏：`2 题`
     - 🔴 概念薄弱：`1 题`
   - 提供快速筛选开关：`[全部题目]` `[仅看有遗漏/薄弱项]`。复习时一键过滤满分题，学生可以直接针对错题精准复盘。
3. **要点对比与折叠手风琴（Collapsible Points Comparison）**：
   - 我的回答 vs 遗漏要点 vs 完整要点采用清晰的并排卡片对比；
   - 正确题目默认折叠要点，仅露出简明点评；错误题目自动高亮展开缺失要点，视觉焦点清晰。

---

### 模块 4：课件伴读与“帮我理解”（PDF Reader & AI Companion）——“视线连贯、指哪打哪”

```mermaid
graph LR
    subgraph 课件与提问抽屉一体化架构
        LeftPane[左侧: 宽屏课件阅读器<br/>PDF.js Canvas + 绝对定位 TextLayer<br/>支持鼠标/手指直接划词复制]
        SelectText[鼠标划词选中一句话<br/>浮出微型悬浮药丸: 💡 帮我理解]
        RightDrawer[右侧: 伴读抽屉 Drawer<br/>自动填入选区文字作为引用<br/>上方显示AI通俗解释，下方提供理解小测]
        
        LeftPane --> SelectText
        SelectText --> RightDrawer
    end
```

#### 关键改动落地细则：
1. **PDF Reader 补全 TextLayer 文本层**：
   - 在 `pdf-reader.tsx` 的 `<canvas>` 上方，叠加渲染标准绝对定位的 PDF.js `TextLayer`：
     ```tsx
     <div className="pdf-page-container" style={{ position: "relative" }}>
       <canvas ref={canvasRef} />
       <div className="textLayer" ref={textLayerRef} />
     </div>
     ```
   - 学生可以在 PPT 幻灯片上自由拖拽鼠标、划词选中文字、直接复制公式，彻底打破“图片死画布”的僵局。
2. **“帮我理解”侧边抽屉化（Side Drawer Architecture）**：
   - 彻底废除居中遮罩模态框 `<dialog className="material-actions-card">`；
   - 改造为屏幕右侧的优雅滑出抽屉（Drawer，桌面端宽度 420px，移动端全屏滑出）：
     - 左侧课件阅读丝毫不受影响，学生视线可以同时看着 PPT 图表和右侧的解释；
     - 划词后点击浮动胶囊 `[💡 帮我理解]`，选区文字自动带着页码和内容优雅流向右侧抽屉；
     - 去除强制 `limitation`（局限性）字段的死板断言，纯概念以生动比喻、示例直观呈现。

---

### 模块 5：资料上传与截止时间编辑（Intake Flow）——“常识至上、拒绝官僚”

```mermaid
graph TD
    subgraph 重构前: 105个时区与毫秒灾难
        T1[截止时间输入] --> T2["105个UTC偏移下拉框 (-12:00 到 +14:00)"]
        T2 --> T3["step='0.001' 毫秒级时间选择器"]
        T3 --> T4["弹出'CAS版本冲突/幂等回执未核对'等冷酷技术术语"]
    end

    subgraph 重构后: 常识化极简输入
        N1[截止时间输入] --> N2["默认固定: 北京时间 (UTC+8)"]
        N2 --> N3["标准分钟级原生时间选择器 (step='60')"]
        N3 --> N4["温和人文提示: '上传已就绪，正在为你整理课件大纲'"]
    end
```

#### 关键改动落地细则：
1. **彻底清理 105 个时区的下拉框灾难**：
   - 在 `TaskDeadlineEditor.tsx` 中，时区默认固定为 `北京时间 (UTC+8)` 并收起在折叠菜单中；
   - 99.9% 的场景下，学生只需选择一个日期（`type="date"`）和一个时间点（`type="time" step="60"`，分钟级），秒速完成设置。
2. **技术排障术语全面人文关怀化（Human-Readable Empathy Copy）**：
   - 全面替换 `IntakePanel.tsx` 与系统各处的生硬排障语言：
     - ❌ `本次保存结果尚未确认。编辑已暂时锁定；确认上次结果会复用相同操作编号和内容，不创建新的保存。`  
       👉 **✅ “网络刚才有些波动，你的修改已妥善保存在本地，点击‘重试保存’即可继续。”**
     - ❌ `服务端显示已入库，仍需核对本次回执。`  
       👉 **✅ “课件已顺利接收，正在做最后的同步核对…”**
     - ❌ `此状态记录不替代其他操作的确认回执。`  
       👉 **✅ “已保存。”**

---

## 四、 微动效、触控人机工学与无障碍体验（Micro-Interactions & Ergonomics）

### 1. 触控与鼠标物理反馈（Tactile Feedback）
```css
/* 现代平滑物理按压微动效 */
button,
[role="button"],
.today-task-open {
  transition: transform 120ms cubic-bezier(0.34, 1.56, 0.64, 1),
              background-color 150ms ease,
              border-color 150ms ease,
              box-shadow 150ms ease;
}

button:active:not(:disabled),
.today-task-open:active {
  transform: scale(0.98);          /* 轻微回弹，模拟真实物理按压 */
}

/* 键盘可访问性优雅聚焦环（高辨识度，不破损布局） */
:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}
```

### 2. 骨架屏（Skeleton Loading）消灭视觉闪烁
- 废弃全局粗暴的“读取中…”死板白屏与旋转菊花；
- 在今天页、做题页、报告页引入微光渐变骨架屏（Shimmer Skeleton），在数据异步加载期间维持页面布局结构稳定，彻底杜绝内容突然跳出引发的布局跳动（CLS）。

### 3. 移动端与平板专属人机工学
- **44px 黄金拇指触控区**：移动端所有可点击的标签、复选框、导航条高度下限严格保证 44px；
- **虚拟键盘推顶自适应**：做题页在移动端软键盘弹出时，输入区域自动保持在键盘上方 24px 处，确保学生打字时光标不被键盘遮挡。

---

## 五、 UI/UX 极致体验落地三阶段路线图（Implementation Roadmap）

```mermaid
timeline
    title UI/UX 极致体验改造路线图
    Phase 1 : 紧急止血与视觉统一 (0 - 3天)
            : 展开今天页任务，修复 DOM ID 冲突
            : 统一全站调色板 (消灭 report.css 蓝色，对齐深林绿)
            : 修复单词中途断裂 (替换 overflow-wrap: anywhere)
            : 截止时间默认锁定北京时间，移除 105 时区下拉
            : 解除做题页返回按钮 disabled 锁定
    Phase 2 : 核心闭环与交互升维 (3 - 7天)
            : 今天页行首增加原生复选框，直接完成任务
            : 批改报告提供"一键按建议排期"按钮
            : 做题页增加底部常驻悬浮控制台
            : 报告页增加"仅看需强化项"快速过滤
            : 替换所有恐吓性技术术语为温润关怀文案
    Phase 3 : 质感重塑与沉浸伴读 (1 - 2周)
            : PDF Reader 补齐 TextLayer 文本层，恢复划词高亮
            : "帮我理解"改造为右侧伴读抽屉 (Drawer)
            : 引入沉浸单题模式与全览模式切换
            : 增加骨架屏加载与按压弹性微动效
```

### 交付价值总结
通过本次深度的 UI/UX 重构，工作台将从一个“严苛防守、到处设卡、生硬冰冷”的系统，彻底蜕变为一个**“视觉典雅宁静、做题沉浸专注、排期顺理成章、交互从容愉快”**的高品质大学学习伴侣，全面践行“一切进步为了做到更好的人文关怀”的核心宗旨。
