# 第二轮 UI 方向（补题 / 理解 / 选课件 / 队列）

范围只覆盖这些学习工作面，不改今天页日历、右侧卡片和问候语，也不改全局 `:root` token。

## 参考（recent.design，未登录）

1. [Processing State Cards](https://recent.design/i/24fvo3o-processing-state-cards)（Interface）  
   状态用分层卡片、计数和短标签表达进度，而不是一排灰字。
2. [Cloudflare Customer Story Cards](https://recent.design/i/q1jsa1k-cloudflare-customer-story-cards)（Web）  
   卡片是内容块：大标题、短摘要、安静的文字 CTA。
3. [Linear Animation Principle](https://recent.design/i/jwc04f4-linear-animation-principle)（Web）  
   动效有重量：大块面慢、小控件快；不做弹跳。
4. [The Design Office](https://recent.design/i/6h05y5p-design-office-portfolio-site)（Web）  
   留白克制、单焦点、浅底纸面，导航标签很小。
5. [Grokipedia](https://recent.design/i/i3io5ld-grokipedia-book-covers)（Interface）  
   条目节奏统一，像书架：等高、齐边、状态让位给标题。

截图：`/opt/cursor/artifacts/ref_gallery_interface.png`、`ref_gallery_web.png`，以及对应 `ref_*.png`。未采用 Ramp 登录那种深色有机纹理。

## 落地规则

**字体层级**  
页标题 22–26px、字重 650、略收字距。眉题 11px、字距 0.12em、大写（英文）或加宽中文标签。正文 15px / 1.7。元信息 13px。数字用 `tabular-nums`。

**配色**  
继续用 `--academic-*`。工作面内增加 `--atelier-rule`（主色 16% 混入现有边框）和 `--atelier-inset`（冰色纸面），不新增 UI 库、不改全局变量。正文仍用 `--academic-ink`，次要文字不低于现有 `--academic-muted`，保证 AA。

**卡片 / 分隔**  
去虚线空状态，改安静纸面；卡片圆角 16–18px；状态用左侧 3px 色轨 + 药丸标签。列表像书架：同一行高、标题优先。

**按钮**  
可点区域 ≥ 44px；主按钮实心主色，次按钮发丝边。360 宽允许折行，不横向溢出。

**空状态**  
一句标题 + 一句下一步，居中、浅底、无虚线框。

**微动效**  
进入 200–240ms `ease-out`，悬停轻抬 1px。`prefers-reduced-motion: reduce` 时关闭动画与位移。
