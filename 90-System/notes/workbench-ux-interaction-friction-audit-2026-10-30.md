<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
# 工作台全链路线上交互逻辑不便性（UX Friction）深挖审查报告
> 编写时间：2026-10-30  
> 审查基线：`origin/main`（涵盖 `90-System/workbench/app/` 与 `lib/` 全部交互组件）  
> 关联文档：`workbench-ux-proposal.md`、`workbench-over-strict-restrictions-audit-2026-10-30.md`

---

## 一、 审计背景与核心发现

此前我们审计了排版样式（排版层）与后台审查硬限制（数据与服务层）。本轮审计直击**线上实际交互逻辑（Interaction Logic & Workflow Friction）**。

通过逐个组件排查用户在日常学习中最高频的操作链路（今日安排、做题练习、查看报告、课件阅读、提问理解、资料上传、任务管理），我们发现系统当前存在大量**严重违背直觉、制造认知负担、阻断操作心流、甚至把用户“锁死在页面”的交互反模式（Anti-Patterns）**。

这些交互不便性集中表现为五大顽疾：
1. **操作链路孤岛化（Isolated Workflows）**：今天页能看不能勾、报告页能看建议不能一键排期、做题页能写不能退，每个页面都像孤岛，强迫用户在侧边栏反复横跳；
2. **过度防御性阻断（Paranoid Interactivity）**：用户输入任意一个字符就把返回按钮直接变灰禁用；离开字段立即触发强行保存并锁定后续按钮；连设置两个数字都要搬出分布式 CAS 冲突告警；
3. **视觉与功能割裂（Visual Disconnection）**：课件阅读器用纯 Canvas 绘制而不渲染文字层，导致根本无法划词复制；“帮我理解”浮窗弹起时直接用模态框遮挡课件正文；
4. **无意义的层级折叠（Excessive Folding）**：今日任务默认只露 2 项，逼迫用户天天手动点开 `<details>`；且由于 DOM ID 重复引发严重的点击误勾选 Bug；
5. **系统术语对用户的心理恐吓（Bureaucratic Intimidation）**：将底层开发者的排障术语（如“CAS 版本冲突”、“回执尚未核对”、“保留原操作编号”、“幂等凭据”）铺天盖地推到学生脸上，造成巨大的心理焦虑。

---

## 二、 核心业务链路交互逻辑不便性深度排查

### 链路 1：今日任务与日常学习（Today & Tasks Flow）交互摩擦

```mermaid
flowchart TD
    TodayPage[打开今天页 AccountToday] --> FoldCheck{任务超过2项?}
    FoldCheck -- 是 --> HideRest["硬编码折叠只剩2项 (需天天手动点开)"]
    HideRest --> BugID["DOM ID 冲突 Bug: 点击折叠项却勾中了外露第1项!"]
    
    TodayPage --> ClickTask[完成某项任务，想标记完成]
    ClickTask --> ReadOnly["跳转任务详情页: 发现居然是纯只读! 没勾选按钮!"]
    ReadOnly --> SwitchCenter["无奈退回，切侧边栏进任务中心"]
    SwitchCenter --> FindAgain["在漫长列表中重新搜索该任务"]
    FindAgain --> ClickDone["点击完成: 弹出'待同步Notion'，深夜才入账"]
```

#### 1. 今日任务强制折叠（仅露 2 项）
- **代码位置**：[app/account/AccountToday.tsx#L168-L177](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/AccountToday.tsx)
- **交互缺陷**：
  `{renderItems(group.items.slice(0, 2))}`，只要逾期或今日任务超过 2 项，第 3 项起全部被塞进 `<details><summary>展开其余 N 项今日任务</summary>`。
- **用户痛点**：
  “今天”页是学生每天学习的第一站，核心价值在于一眼看清“今天到底要干嘛”。强制只显示 2 项，导致学生每天打开工作台第一件事就是不断去点那些细小的折叠标签。

#### 2. DOM ID 命名冲突导致的误勾选致命 Bug
- **代码位置**：[app/account/AccountToday.tsx#L101-L105](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/AccountToday.tsx)
- **交互缺陷**：
  外露的 `group.items.slice(0, 2)` 和折叠里的 `group.items.slice(2)` 均复用 `renderItems` 函数：
  `renderItems` 内部使用 `id={`${group.label}-${index}`}`。
  由于两次切片都是独立的数组，折叠内部第 1 项的 `index` 又是从 `0` 开始计算！导致页面上同时存在两个 `id="今日-0"`！
- **严重后果**：
  当用户点开折叠列表，点击折叠内第 1 项任务时，浏览器原生事件会自动聚焦到 DOM 树上方的第一个匹配 ID（即外露的第 1 项），**直接把上面完全不相干的任务给勾选中或触发操作**！

#### 3. “今天”页无法直接完成任务（断裂的死胡同）
- **代码位置**：
  - [app/account/AccountToday.tsx#L106-L115](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/AccountToday.tsx)
  - [app/task-detail-view.tsx#L320](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/task-detail-view.tsx)
- **交互缺陷**：
  今天页上的任务卡片是一个点击跳转按钮 `<button className="today-task-open" onClick={() => onTask(task)}>`，点开后进入的是 `TaskDetailView`。
  而 `TaskDetailView` 顶部赫然写着：`<span>任务详情 · 只读</span>`，整页没有任何“标记完成”的交互控件！
- **用户痛点**：
  学生完成了今天的一项任务，在今天页根本勾不掉！必须：离开今天页 -> 点侧栏进“任务中心” -> 在全量任务中翻找 -> 找到该任务 -> 点“完成”。日常最基础的高频操作被打得支离破碎。

---

### 链路 2：主动回忆练习（Active Recall Flow）交互摩擦

```mermaid
flowchart TD
    Practice[进入回忆练习 RecallAnswerPage] --> WallView[15道题单页巨幅长滚动，没有分步聚焦]
    WallView --> Input[在第1题输入内容]
    Input --> LockBack["💥 顶部'返回回忆练习'按钮直接置灰禁用! 无法退出!"]
    
    Input --> WantGrade[答完前2题，想提交阶段性批改]
    WantGrade --> ScrollEnd[一路滚过后续十多道空题滚到最底端]
    ScrollEnd --> GreyButton["💥 发现'开始AI批改'是灰的! 没说原因，其实是第1题在autosave"]
    
    WantGrade --> ClickEnd[或者点击'结束本次练习']
    ClickEnd --> Disappear["💥 题目瞬间全屏消失! 变成白板概览，吓学生一跳"]
```

#### 1. 有输入时顶部“返回”按钮被冷酷禁用（囚禁用户）
- **代码位置**：[app/learning/RecallAnswerPage.tsx#L446-L453](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/RecallAnswerPage.tsx)
- **代码片段**：
  ```tsx
  <button
    type="button"
    className="recall-back-button"
    disabled={locked || Boolean(draftContent)}
    onClick={props.onBack}
  >
    返回回忆练习
  </button>
  ```
- **交互缺陷**：
  只要用户在任意一道题里敲了一个字，`draftContent` 为真，顶部的“返回回忆练习”按钮**立刻被完全置灰禁用（disabled）**！
- **用户痛点**：
  通常优秀的表单设计是在用户离开时弹窗提示“你有未保存的草稿，是否保存或放弃？”。但这里却是把退出按钮直接死锁！如果自动保存因为网络延迟没完成，用户被活生生“扣押”在当前页面无法离开。

#### 2. “开始 AI 批改”按钮深埋底部，且静默置灰无提示
- **代码位置**：[app/learning/RecallAnswerPage.tsx#L786-L798](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/RecallAnswerPage.tsx)
- **交互缺陷**：
  - 核心提交按钮被放在全页最底部的 `footer.recall-answer-next`；
  - 按钮的禁用逻辑极其严苛：`disabled={Boolean(blocked || dirty.length || !props.gradeable || !props.aiEnabled)}`；
- **用户痛点**：
  当一套练习包含 10-15 道题时，用户做完前两道想测一下，必须一口气滚到底部。此时若失焦触发的防抖保存正在发送（`dirty.length > 0`），底部的“开始 AI 批改”按钮是灰的！页面**没有任何 Tooltip 或气泡提示为什么不能点**，用户误以为系统坏了，只能焦躁地等待。

#### 3. 巨幅平铺瀑布流 vs 沉浸做题体验缺失
- **代码位置**：[app/learning/RecallAnswerPage.tsx#L490-L650](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/RecallAnswerPage.tsx)
- **交互缺陷**：
  所有题目无论长短、多少，全部在一张巨幅页面中纵向罗列。没有全屏卡片聚焦，没有单题前进后退（Stepper），只有顶部的题号数字跳题。做长篇练习时，页面垂直高度可达数千像素，产生严重的做题疲劳感。

#### 4. “结束练习”导致题目整页凭空消失
- **代码位置**：[app/learning/RecallAnswerPage.tsx#L365-L440](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/RecallAnswerPage.tsx)
- **交互缺陷**：
  一旦用户好奇点了右上角或底部的“结束本次练习”，组件立即渲染全屏的 `recall-ended-overview`：所有题干、自己的输入、参考标记全部消失，只剩一个“本次作答已结束”的状态牌。如果想再看一眼答案，必须点“继续本轮作答”让页面重新翻转一次，交互断层严重。

---

### 链路 3：批改报告与复习闭环（Grading Report & Follow-up Flow）交互摩擦

#### 1. 报告中给出复习建议，却不提供“一键排期”按钮
- **代码位置**：[app/learning/ReviewSchedule.tsx#L145-L185](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/ReviewSchedule.tsx)
- **交互缺陷**：
  批改报告中通过算法精准生成了复习建议（如 `下次建议复习：2026-11-02 · 巩固薄弱点`）。
  然而，紧挨着建议的下方，**居然没有“确认安排到这天”的操作按钮**！
  而是丢出两个跳出当前报告的超链接：
  `<a href={taskHref}>在任务中心查看或调整</a>`
  `<a href="/today">在今天页查看复习</a>`
- **用户痛点**：
  学习反馈最关键的是“趁热打铁闭环排期”。既然建议已经算出，用户本该在题干下方直接点一下“接受建议排期”；但系统偏偏把用户从报告里一脚踢到任务中心，强迫用户中断看题思路。

#### 2. 精细追问（Follow-up）资格核对滞后，按钮“捉迷藏”
- **代码位置**：[app/learning/GradingReportPage.tsx#L415-L435, L680-L710](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/GradingReportPage.tsx)
- **交互缺陷**：
  “针对这题精细追问”按钮需要客户端发起额外的 `/followups` 接口核对可用资格。在核对未完成前，页面显示 `<InlinePending>正在核对可用补练…</InlinePending>`；若核对失败，弹出一个“补练资格尚未确认”；只有一切严丝合缝匹配时，按钮才会突然弹出来。
- **用户痛点**：
  页面布局在报告加载后不断发生高度跳动（Layout Shift），追问按钮忽隐忽现，极度不稳定。

#### 3. 错题与满分题混杂平铺，缺少过滤收起
- **代码位置**：[app/learning/GradingReportPage.tsx#L720-L860](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/GradingReportPage.tsx)
- **交互缺陷**：
  整份报告按原题号 1 到 N 完整展开。即便第 1、2、4、5 题都答得很好，它们依然完整占据巨大的屏幕篇幅。没有“只看未掌握/错题”的切换 Filter，也没有各题卡片的快速折叠手风琴。

---

### 链路 4：课件阅读与“帮我理解”（PDF & Material Flow）交互摩擦

#### 1. PDF Reader 纯 Canvas 渲染无文本层，完全无法复制划词
- **代码位置**：[app/pdf-reader.tsx#L280-L310](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/pdf-reader.tsx)
- **代码证据**：
  ```tsx
  <div className="pdf-pages" ref={container}>
    {loading && <p className="pdf-loading">正在显示课件…</p>}
    <canvas ref={canvas} role="img" aria-label={`${name} 第 ${shownPage} 页`} />
    <p className="sr-only">{text}</p>
  </div>
  ```
- **交互灾难**：
  - PDF 课件直接被绘制成一个扁平的 HTML5 `<canvas>` 图像；
  - 提取出的文本被扔进了 `<p className="sr-only">`（屏幕阅读器不可见元素）；
  - **画布上方根本没有渲染 PDF.js 的 TextLayer（文本层）**！
  - 用户用鼠标或触摸屏在课件上拖拽，选中的是空气！根本无法高亮任何一个单词或公式！

#### 2. “帮我理解”被模态框遮罩彻底遮挡课件正文
- **代码位置**：
  - [app/materials/MaterialActionsCard.tsx#L250-L290](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/materials/MaterialActionsCard.tsx)
  - [app/materials/MaterialUnderstanding.tsx](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/materials/MaterialUnderstanding.tsx)
- **交互灾难**：
  - “帮我理解”被挂载在一个 `<dialog className="material-actions-card">` 弹窗模态框中；
  - 当学生遇到不懂的内容点击“帮我理解”时，屏幕中央弹出一个巨大的灰底遮罩层与居中白卡，把背后的课件正文**严严实实挡在后面**；
  - 加上上述 PDF 无法划词的问题，学生被迫面对滑稽的窘境：**想提问某个公式，但看不见背景课件，也无法复制文本，只能关掉弹窗 -> 死记硬背公式 -> 再次点开弹窗 -> 纯手动输入**！

---

### 链路 5：资料上传与截止时间编辑（Intake Flow）交互摩擦

#### 1. 令人窒息的 105 个时区选项下拉框
- **代码位置**：
  - [app/intake/TaskDeadlineEditor.tsx#L90-L115](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/intake/TaskDeadlineEditor.tsx)
  - [lib/intake/deadline-input.ts#L45](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/lib/intake/deadline-input.ts)
- **交互奇观**：
  ```tsx
  <select value={fields.offset}>
    {deadlineOffsets.map((offset) => (
      <option key={offset} value={offset}>UTC{offset}</option>
    ))}
  </select>
  ```
  `deadlineOffsets` 数组足足包含了 **105 个选项**（从 `UTC-12:00` 到 `UTC+14:00`，每 15 分钟一个档位）！
  并且还附带一行警示：“固定 UTC 偏移；有夏令时的地区请选择截止当天适用的偏移。”
- **痛点**：
  作为宁波诺丁汉大学的学生助手，用户 99.9% 都在东八区（UTC+8）。让一个学生为了设一个作业截止时间，在 105 个时区选项中滚动翻找，是典型的反人性过度设计。

#### 2. 毫秒级时间输入框（`step="0.001"`）
- **代码位置**：[app/intake/TaskDeadlineEditor.tsx#L72](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/intake/TaskDeadlineEditor.tsx)
- **交互缺陷**：
  截止时间输入框属性为：`<input type="time" step="0.001" />`。
  在 macOS Safari 和 Chrome 中，`step="0.001"` 会强制原生时间控件展开“毫秒”滚动盘。学生上下按键盘箭头，时间是以 1 毫秒为单位递增递减！

#### 3. 充满法律与技术排障口吻的恐吓式状态黄条
- **代码位置**：[app/intake/IntakePanel.tsx#L2165-L2200](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/intake/IntakePanel.tsx)
- **文案摘录**：
  - “本次保存结果尚未确认。编辑已暂时锁定；确认上次结果会复用相同操作编号和内容，不创建新的保存。”
  - “服务端显示已入库，仍需核对本次回执。”
  - “请先读取最新状态，核对后再用保留的编辑重新确认。”
- **痛点**：
  学生只是想传个 PPT 课件，系统却不断弹出类似于银行清算系统或数据库运维日志的生硬警示，严重破坏从容的学习心理氛围。

---

### 链路 6：系统设置与全局控制（Settings & Shell）交互摩擦

#### 1. 小题大做的复习负载设置（两个数字引发的分布式状态戏）
- **代码位置**：[app/account/ReviewLoadSettings.tsx#L80-L130](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/ReviewLoadSettings.tsx)
- **交互缺陷**：
  整个页面只有两个输入项：“每日最多复习题目数”和“单次复习时长（分钟）”。
  然而背后却绑定了：
  - SessionStorage 草稿监听；
  - LocalStorage CAS 版本号锁；
  - 幂等 Token 校验；
  - “草稿未确认”、“核对回执中”的一系列黄条。
  修改一个 10 题变成 15 题，交互沉重得像是在提交一笔跨境汇款。

#### 2. 60 秒定时器可能导致的“全页隐身失明”
- **代码位置**：[app/page.tsx#L125](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/page.tsx)
- **代码片段**：
  ```css
  html[data-workbench-session-hidden] body > :not(#workbench-session-validation) * {
    visibility: hidden !important;
    pointer-events: none !important;
  }
  ```
- **交互缺陷**：
  前台设置了每 60 秒一次静默会话校验。一旦因为客户端睡眠唤醒、网络丢包或服务器延迟响应，`data-workbench-session-hidden` 属性生效，页面除了一个孤零零的隐藏验证框，**整个应用的正文瞬间全部变成不可见且不可点击的空白隐身状态**。

---

## 三、 交互逻辑改善方案路线图（UX Optimization Roadmap）

针对上述排查出的交互硬伤，建议按如下三个阶段进行重构优化：

```mermaid
timeline
    title 交互逻辑体验升级路线图
    Phase 1 : 紧急止血 (解除死锁与致命Bug)
            : 修复今天页 DOM ID 冲突
            : 展开今天页任务 (取消强制只露2项)
            : 解除做题页返回按钮 disabled 禁用
            : 默认时区锁定 UTC+8 (移除 105 时区下拉灾难)
    Phase 2 : 流畅闭环 (消灭操作孤岛)
            : 今天页与任务详情支持直接勾选完成
            : 报告页提供"一键按建议排期"按钮
            : 报告页支持"仅看错题与漏点"折叠筛选
            : 做题页底部增加悬浮提交栏 (免去滚到底部)
    Phase 3 : 质感重构 (视觉与体验升维)
            : PDF Reader 补全 TextLayer 文本层 (支持高亮划词)
            : "帮我理解"重构为常驻侧边抽屉 (正文与提问并存)
            : 替换所有开发者排障文案为温暖人文关怀提示
```

### 第一阶段（Phase 1）：紧急止血（解除死锁、消除致命 Bug）
1. **彻底修复今天页 DOM ID 冲突**：
   重构 [app/account/AccountToday.tsx](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/account/AccountToday.tsx)，为折叠任务提供唯一的自增序号（如 `id={`${group.label}-${item.task.id}`}`），彻底消除点击下层勾选上层的严重 Bug。
2. **今天页取消强制折叠**：
   逾期与今日任务默认全量展开展示；仅在“之后”的未来任务超量时提供折叠。
3. **解除做题页返回按钮锁定**：
   在 [app/learning/RecallAnswerPage.tsx](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/learning/RecallAnswerPage.tsx) 中，移除 `disabled={Boolean(draftContent)}`；改为点击返回时触发标准 Confirm 弹窗：“当前有未保存的回答，确定离开吗？”。
4. **时区与时间输入框常识化**：
   在 [app/intake/TaskDeadlineEditor.tsx](file:///Users/provest/.gemini/antigravity/worktrees/UNNC-Year1/say_hello_to_user/90-System/workbench/app/intake/TaskDeadlineEditor.tsx) 中，时区默认锁定为 `UTC+08:00 (北京时间)`，隐藏 105 个时区下拉框；移除 `step="0.001"`，恢复为标准分钟精度 `step="60"`。

### 第二阶段（Phase 2）：流畅闭环（打通操作孤岛、降低心智负担）
1. **今天页与详情页直通勾选**：
   在 `AccountToday.tsx` 的任务行首增加原生复选框，允许学生在今天页直接打勾；在 `TaskDetailView` 增加“标记完成”操作按钮。
2. **报告页增加“一键安排复习”**：
   在 `ReviewSchedule.tsx` 中，直接在算法建议日期旁边放置一个 Primary 按钮：“按此建议排期（明早 09:00）”，点击后直接完成任务创建并显示打钩反馈，无需跳转任务中心。
3. **做题页底部悬浮操作栏（Floating Action Bar）**：
   将“开始 AI 批改”、“保存进度”提取为页面底部的悬浮吸顶栏，无论滚动到哪一题，提交按钮清晰可见，并明确显示“已写 X/Y 题 · 作答已保存”。
4. **报告页支持“仅看错题与漏要点”**：
   在 `GradingReportPage.tsx` 顶部增加 Segmented Control：`全部题目` | `仅看需修正/不完整`，让学生秒速复盘薄弱环节。

### 第三阶段（Phase 3）：沉浸重构（质感升维与人文关怀）
1. **PDF Reader 渲染 TextLayer 文本层**：
   在 `pdf-reader.tsx` 中引入 PDF.js 的 `TextLayer` 渲染管道，在 Canvas 之上铺设透明文字层，完全恢复文字鼠标选中、复制、取词功能。
2. **“帮我理解”侧边抽屉化（Side Drawer）**：
   将 `MaterialUnderstanding` 从居中模态遮罩弹窗解放出来，改为屏幕右侧滑出抽屉或分屏展示。左侧读课件，右侧划词提问，学习心流不断链。
3. **技术排障术语全面人文关怀化**：
   将系统中所有诸如“CAS 冲突”、“回执尚未核对”、“幂等操作”等生硬冷酷文案，重写为温暖、体贴、具备明确行动指引的人性化提示（如：“网络有些波动，已为你保留刚才写的内容，点击重试即可”）。
