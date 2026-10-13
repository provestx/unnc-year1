<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage6 移动交互与无障碍定向审计

固定审计候选 `4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05`，应用源码 `8fbc417a2677023458b413c7c09378c437a155d5`。读取 `0f5c662545e45b969a6b8dc49576714299077af0` 的 stage6 交接与证据，以及 PR17 交接后，仅补本路疑点。发现两个 P2：**取消离开后改稿不能重新决定**仍需协调器修复；**工作区读取错误没有明确续办入口且旧错误不清除**已给出局部补丁。没有新增 P0/P1 结论，没有把开发门禁或未装配生产的路径描述为线上漏洞。

补丁分支 `codex/stage6-mobile-a11y`，目标 `codex/stage2-contracts`。应用补丁与前三项新回归在 `f8e00a44553fef8fdd91d634c19ed6741b9e46ed`；后续 `1385ca6f2ec99d1919257108b47cf23e0216a416` 只增加待重试时401检查，应用与构建字节复用 f8。完整原始证据、来源与 artifact SHA256 见 [清单](evidence/stage6-mobile-a11y.json)。

## MOBILE-01 · P2 · 根入口取消后改稿不再询问

**候选源码位置：** [page.tsx:286](https://github.com/provestx/unnc-year1/blob/4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05/90-System/workbench/app/page.tsx#L286)、[stage2-workspace.tsx:104](https://github.com/provestx/unnc-year1/blob/4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05/90-System/workbench/app/stage2-workspace.tsx#L104)、[IntakePanel.tsx:208](https://github.com/provestx/unnc-year1/blob/4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05/90-System/workbench/app/intake/IntakePanel.tsx#L208)、[leave-prompt.mjs:7](https://github.com/provestx/unnc-year1/blob/4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05/90-System/workbench/lib/leave-prompt.mjs#L7)。

**触发与真实浏览器复现：** 1280×900 的已构建整站，通过隔离HTTP生成上传整理草稿，填写 A；点击“任务中心”并取消原生确认；改为 B 再点击同一入口。实际只有一个确认框，URL仍为 `/courses`，同一 textarea 保留 B。新增断言“修改内容应重新给予离开决定”失败。见 [原始日志](evidence/stage6-mobile-a11y/candidate/audit.tap)、[状态](evidence/stage6-mobile-a11y/candidate/report.json)、[截图](evidence/stage6-mobile-a11y/candidate/edited-after-cancel.png)。**这是被锁住的新决定，不是丢稿。**

根回调只传 boolean；IntakePanel编辑后 boolean 仍为 true，effect不更新；协调器得到固定 `operation/protected operation` 槽，已显示同版本提醒后 destructive 请求持续拒绝。PR17 已明确指出此接缝，stage6入口采纳失焦补丁时仍未补齐；本次提供集成候选上的实际新复现，不重跑原学习集合。

**交协调器的补丁建议：** 内部前端 `onProtectionChange` 传递稳定的内容槽，IntakePanel按编辑稿、所选任务、选择文件版本及待核对操作更新页内版本；Workspace聚合 intake/learning 槽并向根传递；根 `onIntakeProtection` 保留 contents。文件使用页内选择版本，不能把 File 的空JSON当内容版本。保持同内容取消后不重复弹框、不复用取消为丢弃同意；不同内容必须给新确认。待核对写入仍要保护。此建议涉及跨组件回调与根入口，本分支未实施。私人学习向根丢弃 content 的静态接缝也存在，但根入口当前未传 `learningEnabled`，不能称本轮已在整站触发该私人学习路径。

## MOBILE-02 · P2 · 工作区读取错误缺少续办入口

**候选源码位置：** [stage2-workspace.tsx:119](https://github.com/provestx/unnc-year1/blob/4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05/90-System/workbench/app/stage2-workspace.tsx#L119)、`:152`、`:185` 的本人库、原件引用、课程目录读取，及 `:247` 的单一错误呈现。三处失败没有对应重试按钮，成功分支不清旧错误。材料资格/初始题和历史列表的 PR17 重试覆盖不涵盖这里。

**最小复现：** 将首次 `/api/local/v2/courses` 设为合成503，选择合成PDF，再允许200并触发合成 blur/focus。成功重验使课程目录重读、目录恢复，但“课程目录读取未完成”仍显示；同文件节点与选择保持。见 [修正后的定向失败](evidence/stage6-mobile-a11y/read-corrected-course/audit.tap) 与 [状态](evidence/stage6-mobile-a11y/read-corrected-course/report.json)。本人库首次503后允许200，失焦重验仍只有原一次 mine 请求，界面没有“重新读取本人课件”。见 [初始探针](evidence/stage6-mobile-a11y/read-initial-probe/report.json)。不能说课程目录只能刷新恢复，它可因重验得到新的 principal 而重读。

初次课程探针尝试在空 exactCourses 下编辑草稿，触发合法 INVALID_INPUT；其第一项在预期清错断言之前失败，且请求数组的初/末快照共享引用，不能据此推断初始请求计数。原 0/2 和脚本完整保留，随后只修课程探针：改用选择文件，并克隆读取数组，再定向重验1项。本人库原失败没有重复整组。原件引用的基线缺入口来自相同源码静态证据；没有冒称单独在基线上复现过该失败。

**本路局部补丁：** 仅改 [stage2-workspace.tsx](../app/stage2-workspace.tsx)。三项读分别保留 error/busy 与重试版本，使用同步ref锁避免同一轮双击并发；“重新读取课程目录”“重新读取本人课件”“重新读取原件引用”支持键盘、禁用中状态与 aria-busy，使用既有 Button 的可见焦点和尺寸。成功只清该读的错误，其他读取失败及保存后任务回读错误独立保留；原件错误绑定当前 materialVersionId。保留 alive/abort 和 IntakePanel挂载，不改根入口、身份、服务端DTO、SQL、迁移、预算或依赖。

## 新验收与复用范围

| 实际源码与构建 | 检查 | 真实结果 |
| --- | --- | --- |
| clean 4670，新空 STUDY_ROOT 构建 | 新五项：说明名称、改稿取消、320/390集成视口、实际移动侧栏503键盘重试 | **4 pass / 1 fail，exit1**；失败为MOBILE-01。没有skip/cancel |
| clean 4670，同一构建 | 真实 `history.back()` 触发返回并取消 | **1/1，exit0**；原文件、DOM、URL与scrollY320保留。没有手动dispatch popstate |
| clean 4670，同一构建 | 初始读取探针与修正课程项 | 初始 **0/2，exit1** 是上述准确诊断来源；修正后只重跑课程 **0/1，exit1**，确证成功仍残留旧alert |
| clean f8，新空 STUDY_ROOT 构建 | 课程／本人库／原件引用新三项读取恢复回归 | **3/3，child status0 / signal=null**，零fail/skip/cancel |
| clean 1385，应用/构建复用f8 | `^401 during` 新增待重试401清理项 | **1/1，child status0 / signal=null**，零fail/skip/cancel；前三项未在1385重跑，不能写成最新4/4整组 |

320×844和390×844的实际草稿检查：documentWidth等于视口；普通同scope重验未出现首次全屏加载，所选文件与原节点保留；503隐藏+inert但保留同输入；重试恢复同DOM、正文、反向4..17选区、TEXTAREA焦点及scrollY320。使用真正Radix手机侧栏时，503公共状态仍在无障碍树，Tab可达重试与登录链接，键盘Enter可重试恢复、Escape可收起侧栏。这里只观察真实Chromium中的视口与键盘，不等于真实手机触摸/软键盘体验。

说明框的标签DOM文字确实包含正文，但真实浏览器无障碍树显示 `textbox "说明": Synthetic task body`，exact role-name查询通过；因此没有将旧 getByLabel 精确匹配疑点误报为本轮无障碍缺陷，也未修改该标签。

局部修复的课程双点击只有一个GET；成功只消课程错误，本人库错误仍在；本人库键盘重试保留HTTP实际生成的草稿和4..17反向选区；原件引用键盘重试保留另选上传文件，两项手机页面无溢出。新增401发生在课程重试未完成时：旧document的 MutationObserver/mainFrame/nonce 探针直接回传输入断连、privateTreeCount=0、retryCount=0、hidden/gated均true，随后实际到登录页。没有把暂缓导航时的Runtime超时当清理证明。正式新运行无 pageerror、外网、routeErrors 或 bridgeFailures；存储空值检查通过。

[复用核对](evidence/stage6-mobile-a11y/candidate/reuse-check.json) 只比较七个相关文件与三份原报告：4670的七处应用字节均与8f及集成交接hash吻合；IntakePanel、PrivateLearningPanel、MaterialPreview、Workspace及CSS与PR17相同。stage6原401/同scope证据与8f原选区证据hash符合原清单。PR17布局2、确定性失焦7与选区3，以及既有组件取消/迟到响应/重复点击仍是其**原来源复用**，不是本轮重跑。未扫全仓或重复认证、预算、解析集合。

f8非增量TypeScript、两文件定向ESLint零警告、Prettier以及构建均exit0；新增401测试也做定向lint。1385只改测试，未重建应用。一次工具调用误用了仓库根目录，导致 lint/format 找不到模块；原失败日志保留为 `*-wrong-cwd-attempt.log`，后续正确目录结果另存，没有将前次算通过。npm ci从固定锁安装，792 packages、exit0；原安装没有捕获完整磁盘日志，不补造。两次正式构建显式使用空 `/tmp/unnc-stage6-mobile-empty-study`，没有读取课程材料。

## 交接与剩余范围

可在干净补丁SHA上构建后执行 [新增回归](../tests/browser/stage6-workspace-recovery.mjs)：

```sh
STUDY_ROOT=/tmp/empty-study CLOUDFLARE_DEPLOY=1 npm run build
STAGE6_EXPECTED_SOURCE_SHA=<当前干净源码SHA> node --test --test-reporter=tap --test-concurrency=1 tests/browser/stage6-workspace-recovery.mjs
```

先建立空STUDY_ROOT目录；脚本只启本地合成资源且拒绝脏树，不自行构建。证据目录默认 `outputs/stage6-workspace-recovery`，可用 `STAGE6_RECOVERY_EVIDENCE_DIR` 指定。记录目录中的临时审计脚本和runner按**实际执行字节**保留，带本轮云端绝对路径，不冒充任意检出的通用脚本。清单标明每个命令/源SHA与例外。

构建继续提示>500kB chunk。候选page为641,462字节，本地gzip185,723；修复page为643,135字节，本地gzip186,081。这里只是产物尺寸，未做节流网络或移动CPU性能基准，不能推断实机卡顿。没有为消警告而更改拆包/根入口。

MOBILE-01需要协调器完成内部保护回调集成并定向重验“取消后改稿”和同内容不重复提醒。真实标签页激活及系统应用切换仍未验；旧headless bringToFront探针 eventStarted=false 的状态保留，没有重试或改成通过。blur/focus是合成事件，未合成visibilitychange来冒充真实切换。也没有屏幕阅读器/物理移动设备或完整WCAG认证结论。

全程在云端、仅合成文件/账号/模型执行器与隔离本地Worker/D1。没有真实AI/OCR出站、生产资源/账号/凭据/付费操作、main合并或部署。本路补丁以draft PR交协调器统一集成，发布仍关闭。
