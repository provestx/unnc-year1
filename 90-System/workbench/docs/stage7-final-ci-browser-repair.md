<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 最终 CI：浏览器身份、会话遮盖与焦点恢复

获准的 [38368460901](https://github.com/provestx/unnc-year1/actions/runs/38368460901) 于北京时间 2026-10-13 16:19:21 开始、16:32:35 失败结束。唯一 push、event 和实际 checkout 均为 `b2266063d92130583b148bd34bd48c15842de49e`，没有 dispatch 或重跑。文档 3/3、runtime 207/207、105 文件 Node 1749/1749、类型/lint/格式及 Worker 构建通过。浏览器选择 29 文件，先四文件通过，第五文件 `practice-prompt-once` 十场景中 9 pass、1 fail；余 24 文件未执行。实际失败是隐藏的“我的课程空间”文字超过原 8000ms 等待，直接 child status=1、signal/spawn error 均为空，生产 job skipped。

## 已确认问题与修复

旧 UI 合成场景只把 legacy admin 的 role 改成 user，却保留非 UUID `legacy:admin`，也未提供新版可信 `/api/local/v2/me` 身份，隐私门禁正确隐藏该页面。现在 auth/data/v2 三处使用同一合成 UUID，v2 返回严格只读 principal；增加校验实际执行和正确账号可见断言，保留原文字可见、练习禁用、零写、零弹框、无离开保护及 8000ms。只有一个文字元素，未把 `.first()` 或环境速度写成原因。

对五个直接使用 `scripts/account-preview.mjs` 的浏览器文件及一个 Node 消费者做有限追踪后，另复现旧预览入口 data/auth 200、v2/me 503。预览并未安装完整 Stage2 runtime。最小修复只在隔离目录生成只读 wrapper，经原 Worker 的实际签名 cookie/D1 认证确认普通 UUID 用户，返回空 capabilities 和 disabled model mode；新增失效会话及旧 admin 拒绝断言。未知路径与写请求仍拒绝，账号网络断言仅精确增加三个只读 GET 路径并要求 GET。没有向预览赋予生产 authority、写权限或新角色。

进一步完整测试确认两个实际焦点缺陷：任务标题在可信身份未就绪时尝试聚焦，解除门禁后没有重试；PDF 同账号恢复时，输入框在解除瞬间仍 hidden，约 17ms 后可见，原焦点没有恢复。受控排序探针保留原 20s 断言，证明前者；诊断 clone 的一次 14/14 不作为正式验收。现在首次标题聚焦等待验证就绪，保存的焦点在元素可见、可交互后恢复，并在新验证、销毁或用户主动移焦时取消；保留选择范围和历史标签同步。新增身份晚于正文的完整回归，原用例不删、不 skip、不增超时。

第一次处理历史第十场景时，把未出现公共 pending screen 当成旧等待前置，判断不完整。随后完整会话第六场景确认：已确认账号进入重查也必须立即遮盖私有内容、显示公共状态并禁止写入。最终修复任何验证开始都设置隐藏门禁，任何 pending 都显示公共状态；历史恢复原 screen 等待并增加门禁检查。原公共状态、零写、草稿、同一 DOM、焦点、跨账号拒绝和 15s 暂停断言全部保留。`d4d4c3e` 的会话只通过前五场景，第六失败、第七未执行，不计为完整通过。

## 本次精确验证

源码冻结点为 `913334a939239810ce1965b25fc554fc398065d3`。非增量类型检查、全部九个变更代码/测试文件的 lint/格式、准确 Worker 构建及 retained-test preparation 均退出 0。构建原始 67 文件 manifest 为 `8cc7e524d029b59a96f2bd791e541f2352e17675eb117105644396959e418dc0`；实际浏览器使用的 prepared 85 文件 manifest 为 `cadab9759c47c4c5505089a32a381458a7801f3537e1e5023dc522191250d502`。

| 完整浏览器文件 | 实际结果 |
| --- | --- |
| multiuser-accounts | 20/20 |
| practice-prompt-once | 10/10 |
| navigation | 12/12 |
| navigation-guard | 13/13 |
| session-revalidation | 7/7 |
| task-details（含新增排序场景） | 15/15 |
| course-history | 14/14 |
| site-tasks | 8/8 |
| stage6-material-lifecycle-recovery | 5/5 TAP |
| stage7-material-integration | 1/1 TAP，内部三个场景通过 |
| stage6-workspace-recovery | 4/4 TAP |
| stage6-focus-scope | 2/2 TAP |
| stage7-draft-leave | 3/3 TAP |
| stage6-private-recovery | 4/4 TAP |

十四个完整文件：前八文件共 99/99 场景；六个恢复/集成文件共 19/19 TAP，分开计数。最后四个文件因本次根页面 pending/focus 行为变化而补验，覆盖工作区、焦点范围、草稿退出和私有恢复。完整文件没有 name/case filter，原超时保留。实际 child exit 全为 0、signal/spawn error 为空；各进程前后 clean HEAD、源码/工作流/锁及已安装依赖 hash 稳定，实际使用的构建均与上述 prepared manifest 一致。完整命令、清除的筛选变量、配置、直接退出状态、原始日志和前后快照见[证据索引](evidence/stage7-final-ci-browser-repair.json)。

`tests/cloud-migration.mjs` 在 `e9096f07124a0e219bebf4312f9fac688ae4f844` 的完整 20/20 可仅用于 unchanged preview/migration 消费者范围；该测试、预览脚本和迁移源码到冻结点未变，依赖绑定保留。第三 CI 的 207/207 runtime 与 1749/1749 Node 属于 `b2266063`，不会转写为新候选整套通过。下一次完整 CI 仍包含所有 root/preflight Node、类型/lint/格式、准确构建及全部 29 浏览器文件。

## 为什么前置连续漏掉

此前 Stage7 本地前置是十文件 57 项及五个旧模型文件中按 name pattern 选择的 15 项，并非全部消费者。它验证了新改路径及选择器，遗漏了旧发布入口、旧共享契约/恢复 mock、旧 root UI 身份投影和本地预览入口。选择器断言证明文件会被选择，不能证明这些文件实际执行通过。将这一范围判断为足够提交全套 CI，是前置范围判断不足。

前三次实际失败与修复有明确边界：第一次两个关闭入口旧期望和一个真实总预算中止重试缺陷，完整 runtime 修复 207/207 后后续 CI 通过；第二次四个旧 revision/dry-run/SELECT 故障注入问题，完整三个文件 33/33 后第三 CI 的 1749/1749 证实；第三次暴露上述可信 UI 身份及其本地入口，补测又发现真实焦点和 pending 展示回归。没有将后两类问题一律当作旧断言，完整会话也纠正了最初的历史场景解释。前两次详见[发布脚本复盘](stage7-final-ci-repair.md)和[Node 复盘](stage7-final-ci-node-repair.md)。

实际环境也不相同：本地 Node 24.19.0/npm 11.9.0/Chromium 151.0.7922.173；CI Node 24.21.0/npm 11.19.0，日志显示 Playwright 下载 Chrome 156。锁 hash 相同不等于已安装依赖或构建相同；本次本地快照绑定实际 manifest、workerd 和 esbuild 二进制。多数 lane 的 Chromium hash 是 `/usr/bin/chromium` 启动器，实际 ELF 另有验证后的独立补读；最后 draft/private 两 lane 额外捕获 ELF 前后 hash，未声称所有 lane 已捕获 ELF 前后。GitHub provenance artifact `11797794837` 的 digest 为 `sha256:a0468f0d29fad345b493c983e1d44257452eb6498cb51657472f75979dcad671`，二进制归档尚未取回，CI 依赖/构建的完整 contents 未读取。上述环境区别没有证据成为本轮身份或 pending 失败原因。

本轮定向追踪 19 个 browser 候选中的完整 root 投影，另外四处已具备同一 UUID/v2 bridge；核对五个真实预览消费者并运行完整文件，受控验证身份与正文排序，再保留原 pending/零写/草稿/焦点路径。没有重复全库权限审计。以此次准确新构建运行十四个相关完整文件，是针对当前变更的有限前置；未执行的新候选全套 CI 仍是待验收项。

## 交付及剩余门槛

最终交付只在源码冻结点之后追加本页、CI 经验及不可变证据，准确完整 SHA 见集成负责人回复。新候选尚未推送；下一次 push 和完整 CI 按用户既定要求另获针对该 SHA 的明确批准，失败先复盘。

生产仍保持既有 SHA。既有 Cloudflare 授权连接及真实账号/R2 binding、完整备份及独立恢复/回滚、材料原件准备间歇超时的未确认根因，以及被平台阻断的权限核查仍为门槛；不重试或绕过该核查。默认 reviewed staged-build loader、真实收费模型调用与预算门禁保持关闭。资源配置模板尚不能替代真实绑定证据，见[接入核对](stage7-resource-binding-review.md)。本轮未迁移/发布生产、配置凭据、创建付费资源或修改真实账号及其数据。
