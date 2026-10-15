<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。新建或改写文字说明性文件（规则、使用说明、README）时，以本 HTML 注释形式写在正文第一条；网站、Notion、首页、日历、复习报告等人能看到的地方不出现这行字。 -->

这是隔离候选的临时审查证据，不是正式分支已交付功能。未提交、推送、部署或合并。当前工具未提供会话重命名能力。

候选来源 `/tmp/unnc-focus-proposal/app/page.tsx`，复制到 `/workspace/unnc-focus-proof/90-System/workbench/app/page.tsx`，detached 基线 SHA 为 `cb52db02856444de4c8d6185f16336305198d3a0`。工作树只有此页面文件修改，补丁在 `candidate-page.patch`。候选源码 SHA256 为 `799df8d40d246efd9c79e214679dbed926aac7e2c4de6db3a77860dcfca0382c`；`dist/server/index.js` 为 `bda63aff795902633d9def3c2b88f1cc97baee9535e9f9a85e2c665c1beaed1c`；`dist/server/BUILD_ID` 文件指纹为 `ad01a10d6315337b2fd17cc868207c44ebeb1b986fc845a68d064793f7277909`。完整源码与页面 chunk 指纹见 `candidate-focus-report.json`、`candidate-result-summary.json`。

以 `STUDY_ROOT=/tmp/unnc-frontend-empty-study CLOUDFLARE_DEPLOY=1` 构建。STUDY_ROOT 实际为零条目；node_modules 仅链接既有依赖，没有安装或修改依赖。所有浏览器数据均为合成数据，Worker/D1 和独立用户 bridge 只在回环地址运行，模型为合成模式。两个浏览器报告的外部请求记录、页面错误和 bridgeFailures 均为空。本次未重复全量 HTTP、预算或身份验证。

| 实际命令/检查 | 原始退出码或结果 |
| --- | --- |
| `npm run build` | 0 |
| `node node_modules/typescript/bin/tsc --noEmit --incremental false` | 0 |
| `node node_modules/eslint/bin/eslint.js app/page.tsx` | 0 |
| 未修改的 `tests/browser/frontend-focus-usability.mjs` | 1；7/7 确定性检查通过，真实标签页检查未验证 |
| 补充 `candidate-caret-diagnostic.mjs` | 0；3/3 光标、键盘和错误恢复检查通过 |

原测试 SHA256 为 `87999e3368f67f8b7c43f7b15620bff2592efcd38a77a630e2af07c487f326fc`，与原基线报告相同；没有修改通过条件。`candidate-*-result.json` 和对应日志保留实际子进程退出码。

已有基线报告来自 `a5c0df936afa21bb8d63ed6e5f2d059c2bb7b7f2` 加当时未跟踪的证据/测试文件；它的页面 SHA256 `47bd946595a95ba435948f14c3c6c722a574d1f9859a0ad11ccb0168077ef92c` 与本次 detached 基线页面相同。原报告和关键截图已原样复制进本目录。

| 场景 | 已有基线 | 本次候选 |
| --- | --- | --- |
| 4 次合成 focus/visibilitychange 后的答题页 | 全屏首次加载，滚动 320 → 0 | 页面、相同输入、URL、草稿和滚动 320 保留 |
| 独立用户已选 PDF 后 focus | 文件输入卸载，选择丢失，滚动归零 | 同一输入仍连接；before/pending/after 文件名均为 `synthetic-focus.pdf`；滚动保留 |
| 503 会话校验故障及同账号重试 | 错误显示，草稿可恢复 | 错误显示，私有输入 CSS hidden + inert，草稿、滚动、焦点和选区均恢复 |
| 首次加载中 focus/visibilitychange | 可最终进入答题 | 等待期间同一加载屏，最终进入答题 |

额外键盘诊断核对了 focus 和 visibilitychange 两种触发。校验期间输入保持可见但 `inert`，键盘不能修改它；校验完成后焦点回到原 TEXTAREA，反向选区 10..19 与 320px 滚动保留，直接键入确实替换该选区。503 后重试也恢复同一输入、焦点和选区。`candidate-caret-report.json` 记录了 computed visibility，补足原测试仅用 getClientRects 的盲点。

真实标签页 `bringToFront()` 探针的 `eventStarted=false`、`pass=false`。保留为未验证，原脚本因此退出 1。合成 blur/focus 和 visibilitychange 不等同真实切标签页或切应用回归。独立用户场景使用明确的合成 auth/data/v2 bridge，不代表身份集成验收。首次加载测试等待了实际完成，但没有计算完成次数，不能声称已证明“恰好完成一次”。

实际截图发现仍有手机可读性缺陷：503 错误面板 `.session-unconfirmed` 继承 `app/globals.css` 的横向 `.error-box` flex，标题和“重新登录”链接挤成一字一行。证据为 `candidate-caret-503-honest-error.png`。已向主协调器提出只对该面板设置列布局、合理最大宽度和全宽的最小修复建议，本测试分支未修改其样式或安全逻辑。

关键截图：`before-focus-focus-pending-0.png` → `candidate-focus-focus-pending-0.png`；`before-focus-independent-upload-after-focus.png` → `candidate-focus-independent-upload-after-focus.png`；`candidate-caret-focus-restored.png`；`candidate-caret-503-honest-error.png`；`candidate-caret-503-recovered-caret.png`。全部证据文件校验清单为 `evidence-sha256.json`。
