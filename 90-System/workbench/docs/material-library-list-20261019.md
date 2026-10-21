<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 课程资料列表与固定操作卡片

基线：main `b1fe724991e26e4b133b144542d5557f4daba7e5`。分支：`codex/material-library-list-20261019`。本轮仅云端开发，未调用真实模型、未删除用户资料、未发布。

## 界面和状态

- 课程资料默认只列当前课程，每页 10 份。显示总数、页码、上一页/下一页、边界禁用；页码过多时显示首尾和当前附近页码。
- 切换课程或当前/全部范围重置第一页。使用已有 `useRetainedState` 保存页码；现有路由钩子负责课程与滚动恢复。确认删除末页最后一项后立即移除该行，收敛至有效页。
- 资料名直接从已加载列表打开原生 modal dialog；开卡不读取资格、原件、题目、历史或生命周期。Escape、关闭按钮、背景点击均可关闭，焦点回到资料名称；手机宽度受视口限制。
- 五个操作固定显示并保持顺序：打开资料、删除资料、去练习、去精细追问、查看相关练习记录。不可用时保留按钮并解释原因，上传时间使用真实 `uploadedAt`；旧响应缺字段时显示暂未提供，不用归档时间冒充。
- 删除按钮进入现有影响数量预览与确认逻辑，复用 `MaterialLifecyclePanel`、幂等队列和服务端权限/生命周期处理。保留资料回收站的按需入口。
- 记录按 `summary.materialVersionId` 精确筛选，缺少来源摘要的旧记录不会混入。追问候选与最近追问也按资料筛选；切换资料重新绑定追问组件，避免延续其他资料的会话。

## 主任务协调接口

未修改 `app/page.tsx`、`app/intake/LegacyIntakeList.tsx` 或通用缓存实现。

- `Stage2Workspace` 继续使用既有 `onPractice(sessionId, mode, materialVersionId)`，分别传 mastery/drill 和当前资料 ID；`onFollowup` 用于记录中的具体反馈。
- `ProcessingQueue` 新增可选 `legacyOnly?: boolean`：只展示占用名额与历史上传组件以及原有核对 dialog，禁止自动队列读取和轮询；原队列页面行为不变。资料页按需挂载该模式，保留已有草稿/继续处理入口。
- 保留 `LegacyIntakeList` 的 `client/isBlocked/privacyAttributes/onReview` 与 `pending` 调用方式；主任务新增 review/enqueue 接口可以在其 client/组件内接入，不需要本分支再实现请求链。
- `PrivateLearningPanel` 新增可选 `historyMaterialVersionId`；history 模式不读初始题，标题显示“相关练习记录”。
- `NativeFollowupPanel` 新增可选 `materialVersionId`，过滤候选与最近记录并参与组件绑定 key。这是与另一个精细追问 UI 任务需保留的少量接缝。
- 沿用缓存键 `materials:library`、`materials:loaded`，新增 UI 键 `ui:materials:page`；账号隔离、退出清理、设备存储由已有/主任务缓存提供。本分支不建立全局缓存。

## 服务端列表

`GET /api/local/v2/materials/mine` 新客户端附加 `X-Workbench-Material-Details: 1`，列表一次查询附带 `uploadedAt` 与 `originalId`，上限从旧客户端的 50 扩至 1000。保留原有课程/收据/账号/生命周期链验证。未升级客户端仍最多 50 项，严格旧字段形状保持兼容；原 `X-Workbench-Material-Course: 1` 也保持兼容。

新列表的原件按钮直接指向既有 `/materials/original?originalId=...`；这个 ID 仅是显示引用，不授予权限，原件 endpoint 继续完整服务端校验。旧缓存未带该字段时，仅明确点“打开资料”才使用既有 preview descriptor 读取一次。

## 验证与证据

- TypeScript、受影响文件 ESLint、Prettier 检查通过。
- 54 项定向测试通过：课程过滤/时间、资料安全读取、SQLite/D1 元数据列表、归属隔离、撤回/恢复与练习历史保留、删除幂等与冲突。新增第 51 份资料兼容性用例独立验证。
- `tests/browser/material-course-filter.mjs`：7 项 Chromium 测试通过，包括 10 条分页、边界、保留缓存/页码、开卡零详情请求、固定按钮、焦点、相关历史隔离、取消/确认合成删除、末页收敛、追问来源隔离、旧资料入口无隐藏队列读取、浏览器返回恢复课程/页码/滚动。
- `tests/browser/native-course-navigation-ui.mjs` 的 `course materials live`：完整 Workbench React 树与真实 CSS，在 320/390/1280 宽度确认卡片接线、原件链接与无溢出，课程标签切换保留组件与已加载列表。
- `tests/browser/learning-navigation-panels.mjs`：现有练习与追问交互回归通过（设置 `CHROMIUM_EXECUTABLE=/usr/bin/chromium`）。
- 截图在 `tests/evidence/material-library-list/`，完整 Workbench 截图在其 `full-workbench/` 子目录。浏览器 API 为隔离 loopback 合成响应；这些不是生产账号登录或生产发布验收。

参考图 `libfile_24b33df23dac8191b2a77927128597f3`：Library 可定位条目，但 materialize 返回的 `/workspace/scratch/...` 不在当前执行环境，签名下载返回 HTTP 403；未能看到图片内容，未声称按参考图还原。

## 分页样式补充（2026-10-19）

按用户“像搜索引擎底部”的澄清，列表底部保留上一页、数字页码、必要省略号和下一页；当前页有显式背景高亮及 `aria-current`，可点击数字跳页。桌面显示首尾和当前页前后两页；640px 以下的长列表缩为首尾及当前页，三页及以内仍全部展示。按钮保持单行，在 320px/390px 不横向溢出。

新增 100 页合成列表浏览器用例，验证从第 1 页跳至第 100/98 页、当前页高亮、手机页码数缩短、省略号和返回首页边界。完整 Workbench CSS 另验证 1280/390/320 宽度，修复课程页旧全宽按钮样式对分页的影响。完整页面分页截图在 `tests/evidence/material-library-list/full-workbench/numeric-pagination-workbench-{1280,390,320}.png`；组件截图为 `tests/evidence/material-library-list/numeric-pagination-desktop-1280.png`、`numeric-pagination-mobile-390.png`。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
