# 交接包：仓库新建“金句”文件 ＋ 工作台加载页改为金句（v0.5.1）

## 0. 开工前必读

开始任何解压、读文件、工具调用或代码修改前，完整阅读 `90-System/notes/gemini-self-review-checklist.md`；源码包应同时携带副本 `reference/GEMINI-SELF-REVIEW.md`。第一份进展回复必须确认真实代码树、基线提交、工作分支、任务边界、验证命令和明确不做的事项。清单中的工具收敛、测试真实性、临时文件和交付报告要求适用于本包，但不替代本包需求、`AGENTS.md` 或用户明确要求。

基线：仓库 `provestx/unnc-year1` main（`753701f` 之后加了 `金句.md`，代码未变），应用目录 `90-System/workbench/`。包内 `src/` 是当前原文，路径对应关系：

| 包内 | 仓库路径 |
|---|---|
| `src/app/page.tsx`、`src/app/globals.css`、`src/app/layout.tsx` | `90-System/workbench/app/…` |
| `src/vite.config.ts`、`src/tsconfig.json`、`src/CHANGELOG.md` | `90-System/workbench/…` |
| `src/build/local-workbench.mjs` | `90-System/workbench/build/local-workbench.mjs`（只作参考：看它怎么用 `STUDY_ROOT` 定位仓库根目录） |
| `src/.github/workflows/publish-site.yml` | 仓库根目录 `.github/workflows/publish-site.yml` |
| `src/金句.md` | 仓库根目录 `金句.md`（已存在，只读） |

## 1. 背景

学习工作台 unncstudy.online 是个人网站：Cloudflare Worker + D1，前端 React（vinext，Vite 插件体系），只有一个登录用户。打开“今天”页时，前端先请求 `/api/local/data`，返回前整块内容区只显示一行灰字“正在读取你的课程和学习进度…”（`app/page.tsx` 里的 `<div className="loading">`）。手机上这段等待有一两秒，页面几乎全空（见用户截图：只有顶栏和偏左的一行灰字）。

推送到 `main` 后，GitHub Actions（`publish-site.yml`）会重新构建并发布网站。只有改动命中 `paths` 列表时才会触发。

## 2. 目标

1. 仓库根目录的 `金句.md`（已建好）。用户以后在 GitHub 网页或手机 App 上直接编辑它，随时添加句子。
2. 加载等待时，内容区居中显示两行：
   - 上排：从 `金句.md` 随机取一句，衬线体、大字号。
   - 下排：较小的灰字“正在加载”。
3. 用户在 GitHub 上改完 `金句.md` 后，网站自动重新发布，新句子生效。

## 3. 需求

### 3.1 `金句.md`（仓库根目录，与 `AGENTS.md` 同级）

**该文件已由学习助手在 main 上建好（`src/金句.md` 是当前原文），不要新建、改写或覆盖它，交付里也不要包含它。** 当前内容如下。用户之后只需在末尾加一行 `- 句子`：

```markdown
# 金句

<!-- 每行一句，以“- ”开头；空行、标题和这类注释不会显示。改完提交到 main，网站约 1–2 分钟后自动更新。 -->

- token,无法衡量人生的长度
- Stay Hungry, Stay Foolish
```

解析规则，写成一个纯函数 `parseQuotes(text): string[]`：
- 只取以 `- `、`* `、`+ ` 或 `数字. ` 开头的列表行，去掉前缀和首尾空白。
- 忽略空行、`#` 标题和 `<!-- -->` 注释，注释可能跨行。
- 去掉 Markdown 强调符号 `**`、`*`、`` ` ``，原样保留其他标点（含“——出处”）。
- 去重，丢弃空字符串。不限条数。

### 3.2 构建时把金句打进前端包：新文件 `build/quotes-plugin.mjs`

前端在数据返回前就要显示金句，所以**不要**另发请求，也不要放进 `/api/local/data`。做法是 Vite 虚拟模块：

- 导出 `export default function quotesPlugin()`，返回一个 Vite 插件，名称为 `study-quotes`。插件**不设** `apply`，开发和构建都要生效；vinext 有 rsc、ssr、client 三个环境，三个环境都要能解析。
- 虚拟模块 ID 为 `virtual:study-quotes`，导出 `export default string[]`，即 `parseQuotes()` 的结果，用 `JSON.stringify` 内联。
- 文件路径：`path.resolve(process.env.STUDY_ROOT || path.join(process.cwd(), '../..'), '金句.md')`，规则与 `build/local-workbench.mjs` 的 `ROOT` 一致。
- 文件不存在或读取失败时导出 `[]`，**不得**让构建失败。
- 开发模式下，在 `load` 里调用 `this.addWatchFile(file)`；文件改动后要让虚拟模块失效，刷新页面能看到新句子。
- 在 `vite.config.ts` 的 `plugins` 里注册，放在 `localWorkbench()` 之后、`vinext()` 之前。其他配置一律不动。
- 新建类型声明 `quotes-virtual.d.ts`（应用根目录，`tsconfig` 已 include `**/*.ts`）：`declare module 'virtual:study-quotes' { const quotes: string[]; export default quotes; }`

### 3.3 加载页（`app/page.tsx` 的 `!data` 分支，样式写在 `app/globals.css`）

替换现在的 `<div className="loading">正在读取你的课程和学习进度…</div>`，写成一个小组件 `LoadingQuote`，放在 `page.tsx` 内：

- **随机一句，避免水合不一致**：服务端渲染和首次客户端渲染都不显示具体句子，只占位。挂载后在 `useEffect` 里 `Math.random()` 选一句，再淡入（约 300ms，`prefers-reduced-motion` 时不做动画）。占位要预留高度，句子出现时下排“正在加载”不能跳动。列表为空时用后备句“今天，从这里开始。”。
- 布局：两行在内容区**水平垂直居中**，整体 `min-height` 约 `calc(100dvh - 77px - 60px)`（顶栏桌面 77px、手机 65px，减去 `.workspace` 内边距；按实际调整，不出现滚动条）。文字居中，最大宽度约 `28em`，左右留白跟随 `.workspace`。
- 上排金句，用 `<p>` 而不是标题标签，因为它不是页面标题：
  - 衬线字体栈：`"Songti SC","STSong","Noto Serif SC","Source Han Serif SC","Source Han Serif","Noto Serif CJK SC",serif`。系统字体即可，**不引入网络字体**，否则加载页反而要等字体。
  - 字号 `clamp(26px, 5.5vw, 40px)`，`line-height` 约 1.5，字重 500–600，颜色用正文深色（`#1f3a3a` 一类，与现有标题协调），`text-wrap: balance`，长句可折行。
- 下排“正在加载”：14px，`var(--muted-foreground)`，与上排间距约 18–22px。后面可以跟三个点的轻微动画；`prefers-reduced-motion` 时静止显示“正在加载…”。
- 无障碍：下排放在 `role="status"` 的元素里；金句加 `aria-hidden` 也可以，读屏只读“正在加载”即可。
- 375px 手机宽度下不横向滚动，长句不溢出。

### 3.4 顺带修正：加载期间顶栏右侧按钮

现在 `data` 为空时，顶栏判断 `data?.storageMode==='cloud'` 不成立，云端网站在加载时也会闪出本机版的“刷新本地资料”按钮（截图可见），数据到达后才换成“云端同步”。

改为：`!data` 时顶栏右侧不渲染任何按钮，但保留同尺寸的空占位，避免布局跳动。数据到达后按原逻辑显示。其他顶栏行为不变。

### 3.5 自动发布：`.github/workflows/publish-site.yml`

在 `on.push.paths` 列表中加一行 `- '金句.md'`，其余不动。用户在 GitHub 上编辑并提交到 `main` 后会触发完整发布，重新构建，新句子打进前端包。

### 3.6 其他

- `CHANGELOG.md` 顶部加 `v0.5.1` 草稿条目，格式照抄现有条目，含“改动／发布方式／检查”三项；发布方式写“待用户确认后合并”。**检查一项只写你实际运行过的命令和结果；没运行的写“未运行”，不要写“全部通过”。**
- **不要改**：`AGENTS.md`、学习资料、`cloud/` 下的 Worker 代码、登录逻辑、数据接口、其他页面和现有功能、现有配色。

## 4. 约束

- 代码风格与现有文件一致：`page.tsx` 和 `globals.css` 是紧凑单行写法，新增内容沿用；中文界面文字；不加新依赖。
- 必须通过 `npm exec tsc -- --noEmit`，云端构建 `CLOUDFLARE_DEPLOY=1 npm run build` 不能报错。
- 加载页只在 `!data` 时出现；数据到达后页面与现在完全一样。

## 5. 交付

- 二选一：回复所有新建和修改文件的**完整内容**（用仓库完整路径做标题，如 `90-System/workbench/app/page.tsx`），或者一份能在仓库根目录 `git apply` 的统一 diff。
- 附一段说明：改了什么、怎么本机验证、有哪些不确定之处，尤其是虚拟模块在 vinext 三个环境里的表现。
- 如果你能直接访问仓库：基于 main 新建分支 `workbench/quote-loading`，提交，不要合并。

## 6. 验收清单（学习助手会逐项核对）

1. `金句.md` 未被改动；解析器对标题、注释（含跨行）、空行、`*`／`1.` 列表、重复项的处理正确。
2. 加载时内容区居中显示两行：衬线大字金句，下面是小号“正在加载”。多次刷新句子会变化（文件有多句时）。
3. 控制台无水合警告；句子出现时下排不跳动；减少动态效果设置下没有动画。
4. `金句.md` 删除或为空时构建成功，显示后备句。
5. 开发模式下修改 `金句.md` 后刷新页面，能看到新句子。
6. 云端加载期间顶栏不再闪出“刷新本地资料”。
7. 375px 宽度下无横向滚动，长句正常折行；桌面宽度下居中。
8. `publish-site.yml` 的 paths 含 `金句.md`；类型检查和云端构建通过。
