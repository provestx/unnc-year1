<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->
# 字体与数学公式显示核验 · 2026-10-20

原字体开发基线 main：`80c2564acbb16cb6f1b8a1f46053eaeb8971e118`。最终整合基线 main：`a00128b6ca99250ee28a5afa0177508ab4a63ca5`（PR151/152/153/154已合并），tree `e96f6c2270cd9d9f40f9d9c90547eb69317906fb`。分支：`codex/math-font-compatibility-20261020`；登记本PR155为最终固定发布来源，尚未发布。

## 已确认与修复

- 基线没有数学渲染器；掌握检测、已保存回答、报告点评/要点、精细追问与回忆题预览均直接输出文本，带定界符的分数、根号、上下标会显示源码。现用共用 StudyText 安全排版，Markdown 沿用 ReactMarkdown/GFM 并增加数学插件，旧版练习/历史反馈同样接入。
- 支持 `$…$`、`$$…$$`、`\(…\)`、`\[…\]`，只在明确标记的公式内排版；未标记的 TeX 仍按文本显示。普通回答仍按原文显示，不把 HTML/Markdown 当可执行内容；编辑框及保存、提交、缓存和导出内容未改写。
- 原字体栈未明确列出 Linux 中文和数学符号字体；补充系统字体回退与 Tailwind sans 入口。这是防御性兼容补充，不宣称已复现所有设备缺字。数学字形使用应用本地打包的 KaTeX 字体，不依赖 CDN。
- 开发验证发现：将字体 CSS 放在全局 CSS 的 @import 中会留下无法解析的相对字体路径；已改为布局模块导入。最终构建 59 个字体资源全部能从产物 CSS 定位，实际浏览器字体请求成功，无外部请求。
- 新增数学语法时复现了 Markdown 把 `$5 and $10` 当公式的问题；已保护金额、转义美元符号和代码示例，添加回归。
- 长块级/行内公式在自身区域横向滚动，320/390px 页面没有横向溢出。坏公式保留可读源码，单式长度、数量、宏展开和用户尺寸有界。TeX 宏不跨公式共享。

KaTeX 固定 0.16.47，与 Markdown 插件共用同一版本，避免排版代码与字体 CSS 不匹配。安全选项采用 trust=false、maxExpand=100、maxSize=10，参考 [KaTeX options](https://katex.org/docs/options)。没有启用任意用户 HTML 解析。

## 验证

- `MATH_BUILT_ASSET_DIR=dist/client MATH_EVIDENCE_DIR=/tmp/math-font-evidence CHROMIUM_EXECUTABLE=/usr/bin/chromium node --test tests/browser/study-math.mjs`：6/6，通过实际构建 CSS、字体与真实 React 组件验证六条路径，分别覆盖 320/390/1280px、中文公式单位、希腊字母、分数根号、上下标、坏公式、金额、源码换行及 HTML 注入。
- `node --test tests/study-math.mjs tests/learning-followup-context.mjs tests/learning-progress.mjs tests/audit-navigation.mjs`：22/22。
- 既有精细追问浏览器检查 15/15；`tests/browser/grading-report.mjs` 与 `tests/browser/learning-navigation-panels.mjs` 通过。
- 本地完整构建、字体资源定位、TypeScript、npm ci 锁文件校验及修改文件格式检查通过；定向 ESLint 无错误，保留课程预览图片及旧版工作台已有的 4 条 warning。
- 旧整套 `tests/browser/workbench.mjs` 未进入测试断言：隔离 Worker 就绪检查 `GET /auth/login` 返回404。整合复核在同一 `c2a82fc` 上对照构建模式：`CLOUDFLARE_DEPLOY=0 npm run build` 生成 Sites Worker（无 RoutineFire），原夹具读取登录404；`CLOUDFLARE_DEPLOY=1 npm run build` 生成 Cloud Worker，完全相同的隔离夹具登录检查200，版本头及“进入工作台”表单均存在。源码 vite.config.ts 也明确区分两个入口。根因为非Cloud产物被用于要求Cloud认证入口的夹具，不修改产品登录逻辑。日志 `/tmp/unnc-font-preview-login-smoke.log`、`/tmp/unnc-font-cloud-login-smoke.log`；只验证登录就绪，未把整套旧浏览器记为通过，也未绕过登录或访问真实账号。
- 均为本地合成内容，无真实 AI、生产数据修改或生产浏览器验收。PDF/图片原件继续走原查看器，未重排源文件；没有对所有原件字体嵌入作保证。Safari/WebKit、Firefox、Windows/Android/iOS 真机和屏幕阅读器未实测。

## PR #153 接缝

`GradingReportPage.tsx`、`PrivateLearningPanel.tsx` 的改动仅为显示内容包装，未修改受理后跳转、operationId、状态轮询或恢复逻辑；路由、服务端及 page/stage2 接口均未改。整合时须保留 #153 的受理后立即跳转及 GET-only 状态读取行为。

已合并 #153 来源 `6bab72ddc7562501f35e5f4b6e5a033c8d9beb99` 与 #154 来源 `3cdae39a962a61905c4161861593d667812431c0` 后，实际main `a00128b6ca99250ee28a5afa0177508ab4a63ca5` 的tree与本地预先合成完全一致。与字体分支c2a82fc的实际三方合并tree仍为`1670eea67f5bd1dbf84be5a36fcde60c5504d172`，无冲突。保留受理后立即跳转、不可变操作回执及 GET-only 轮询，保留取消前新鲜状态核对、UNKNOWN/正在运行拒绝取消和真实编辑保护。远端已按153→154顺序正常合并，二者最终CI分别413/413与176/176；本PR基于该真实main提交最终候选，不重复发布旧来源。

## 合成后本地定向核验

复用本分支已完成的隔离 npm ci，package-lock 未变；以下检查对应整合后的产品内容，不代表生产或全站验收。

- `CLOUDFLARE_DEPLOY=1 npm run build` 完成；构建 CSS 的59个 KaTeX 字体引用全部解析成功，Cloud入口及RoutineFire保留。相同隔离夹具的合成后登录检查200，版本头及表单存在，日志`/tmp/unnc-combined-cloud-login-smoke.log`；构建日志 `/tmp/unnc-combined-font-build.log`。
- `MATH_BUILT_ASSET_DIR=dist/server MATH_EVIDENCE_DIR=/workspace/unnc-study-deliverables-20261020/math-final-preview CHROMIUM_EXECUTABLE=/usr/bin/chromium node --test tests/browser/study-math.mjs`：6/6，六条显示路径分别320/390/1280px；使用本次构建 CSS/字体。图为合成内容，人工复看报告390px及掌握检测320px。
- 掌握提交、既有精细追问、旧资料取消与核对四个浏览器文件21/21，`/tmp/unnc-combined-font-learning-intake.log`；独立报告浏览器1/1，320/390/1280px、旧报告缺项、刷新/返回、账号隔离、源码转义与只读导航，`/tmp/unnc-combined-font-report.log`。共28项相关浏览器检查通过。
- `node --test tests/study-math.mjs tests/release-promotion.mjs`：22/22，含最终PR155固定来源登记与错误来源拒绝；`/tmp/unnc-combined-font-unit.log`。
- TypeScript、修改文件 Prettier、git diff --check 通过。定向 ESLint0错误，保留上述4条既有warning。相同锁文件，无追加依赖安装或全量回归、真实AI、生产清理和发布动作。
- 新的 GitHub 最终候选及实际main/source tree由PR整合记录和Actions终态核对，不能复用c2a82fc的独立89/89替代最终来源。

## Library 截图

使用构建 CSS 和本地字体的真实 React 隔离页面，所有内容均为合成样例。

| 显示路径 | 320px | 390px | 1280px |
| --- | --- | --- | --- |
| 掌握检测 | [截图](https://chatgpt.com/api/library/files/libfile_06286a4222b88191832b53626a9a67d6/download) | [截图](https://chatgpt.com/api/library/files/libfile_c0113300295c8191a163f0e5b967d02c/download) | [截图](https://chatgpt.com/api/library/files/libfile_95e31bc8229881918e95a8f46ad43617/download) |
| 批改报告 | [截图](https://chatgpt.com/api/library/files/libfile_005797e1fc9c8191b3e1c48cca3448ed/download) | [截图](https://chatgpt.com/api/library/files/libfile_c871216dade88191a52130d6719476f4/download) | [截图](https://chatgpt.com/api/library/files/libfile_449c2659fe4081918aca3bb4eb647132/download) |
| 精细追问 | [截图](https://chatgpt.com/api/library/files/libfile_74a925ebf1d48191a55555540a60c10d/download) | [截图](https://chatgpt.com/api/library/files/libfile_b68c4289407c8191914eca3af3b5ea01/download) | [截图](https://chatgpt.com/api/library/files/libfile_536687a92f008191be59e6b2e5f7ef7c/download) |
| 回忆题预览 | [截图](https://chatgpt.com/api/library/files/libfile_868514dce4508191a39d038ab9aeae25/download) | [截图](https://chatgpt.com/api/library/files/libfile_e43bb337cb548191a1b7c8748f145d2f/download) | [截图](https://chatgpt.com/api/library/files/libfile_7d4b1dd3155c8191bcd3f6ca712cbc60/download) |
| Markdown 资料 | [截图](https://chatgpt.com/api/library/files/libfile_04542013ddf48191b63a2c25cf73c9f6/download) | [截图](https://chatgpt.com/api/library/files/libfile_c1d115d2e59481919c8e30d5c2694b13/download) | [截图](https://chatgpt.com/api/library/files/libfile_6d9f792cbf7081919c7ba34d88e39573/download) |
| 旧版反馈 | [截图](https://chatgpt.com/api/library/files/libfile_249ea1cae70c8191ba3284ce4b8d8230/download) | [截图](https://chatgpt.com/api/library/files/libfile_22dac6f54fb88191a0dd23a3b2fcc4dd/download) | [截图](https://chatgpt.com/api/library/files/libfile_ace629072d4c8191977b446d6cbb93a9/download) |

