<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 发布可靠性 P1 修复与下一批交接

仓库层修复源码固定为 **`e6015ea2a759be32b0612e08e11d4f349ea7d616`**，分支 `codex/stage2-contracts`，已推送。PR19 交付 `32ec869a043e919b90922e0b97ddaf3f751cfab4` 已合入，合并提交 `8d4cb19f038254fff129b43909476d5133a2319e`；其补丁来源仍为 `002039027ed5ea9716639e12c70c20359422c59e`。生产发布和真实模型启用仍关闭。本轮不集成 PR20/21/22 的应用补丁，不扩大为新的全库或权限审计。

## 三项修复

- 备份登记先捕获原始 closed revision，再读取来源新鲜度，最终 SQL 事务仍绑定该原始 revision。原有 source/restore/receipt 检查保留，close/open/close 不能把旧备份登记到新关闭周期。运行实现为 `cloud/access/release-maintenance.ts`。
- `scripts/staged-build-provenance.mjs` 定义仅服务器代码可注入的 opaque verifier。可信加载器必须独立审核完整构建、源码/锁/工具链、模块清单、上传回执和审批摘要；构造器冻结这些输入。验证器要求确切账号、Worker、版本 ID、源码 SHA、产品版本，以及完整上传模块的名称、类型、长度、字节 SHA256、入口和精确集合。multipart 响应有大小与时间上界。注释只用于拒绝错误 tuple，不能替代字节和独立审核证据。
- `scripts/remote-code-release.mjs` 的两次 staged 预检都执行字节验证；最后一次异步任务核查后、deploy 命令前再同步检查同一 binding/proof 的范围和有效期。无 verifier 时在 lease、生产读取、文件或上传之前拒绝。JSON 克隆和环境变量不能取得该能力。预检失败仍不进入 rollback，原有已确认切流后失败的单次旧版本 rollback 断言保留。
- 生产 CLI 尚无可信加载器，`scripts/publish-cloud.mjs` 在 retained 模式入口直接关闭，早于配置及 baseline JSON/正文读取。本轮只证明合成端口和守门代码；**没有证明现存生产 Worker 来自批准源码，也没有安装真实上传/审批加载器**。已有批准上传回执是绑定前提；原先直接构建并上传的 retained stage 路径同样关闭，后续需明确装配独立审核的两阶段上传流程，不能靠 env/tag 重新开启。
- 候选 CI 纳入 `codex/stage2-contracts`，Node 选择根层与 `tests/preflight`，浏览器明确加入 `stage6-maintenance` 和 `stage6-focus-scope`。记录实际 checkout/event SHA、锁、安装依赖、完整构建及准备后的实际测试产物、选择文件和 child 结果。失败、signal、spawn error 均传播。独立子测试移除 Node 内部 `NODE_TEST_CONTEXT`，防止递归环境静默跳过文件。旧发布两个 job 连同注释的 3747 字节保持 SHA256 `6a7e9706e3e2f85ad834ecd9c588c71de68196f38ef847628feed5ef646fce80`；`publish-site.yml` 仅替换 Node 选择调用。

旧预检 reader 和 40 项历史 manifest 未改。测试以临时白名单固定 Git 字节保留原正向 75/40 文件/6 blocker 断言；新增实际当前源码漂移必须 exit2、无 stdout、无写入的断言。不刷新旧验收、不删断言、不 skip。

## 固定源码上的新证据

全部正式本地检查直接绑定干净 `e6015ea`，前后 HEAD/源码/依赖稳定，child status0、signal=null；测试 fail/skip/cancel 均0。完整索引为 [stage6-p1-release-repair.json](evidence/stage6-p1-release-repair.json)，原始失败和支持运行也保留，不能算正式验收。

| 本轮检查 | 结果与范围 |
| --- | --- |
| 完整模块证明、实际发布编排的合成边界、元数据 reader、CI 选择与历史预检五个文件 | **115/115**；双预检错误字节、失效审批、缺端口、完整模块集合/类型/入口、JSON 克隆及 CLI 提前关闭均覆盖 |
| PR19 三个 SQLite 竞态与原 closed backup 独立恢复 | **4/4**；不是新增 D1 竞态验收 |
| 原 D1 完整真实本地备份/独立恢复及确切 closed/digest 接缝 | **1/1**；一次性合成本地 D1，不是生产或跨资源恢复 |
| 新纳入 CI 的维护浏览器接缝 | **1/1**；原生合成认证、React、本地 D1 |
| 新纳入 CI 的焦点/身份失效浏览器文件 | **2/2**；当前实际构建与明确合成 auth/data bridge，blur/focus 是派发事件；不声称真实标签/OS/物理手机验证 |
| 非增量 TypeScript、变更文件 ESLint、仓库格式 glob、空 STUDY_ROOT 构建 | 四个独立 child 均0；构建使用空 `/tmp/unnc-stage6-empty-study`，记录原始及 retained 测试准备后的完整 hash 清单。准备后的 85 文件 manifest 在两组浏览器前后不变；不能将该测试产物当正式生产上传证明 |

检查器首次 lint 使用仓库路径而 cwd 为 app，返回路径不存在；原始日志保留。随后只修检查器相对路径并复验，业务源码未改变。CI selector 初次失败的 Node 内部递归环境诊断日志也保留。

原始构建和失败日志含工具输出的行尾空格/末尾空行，整份 `git diff --check` 因此返回2。日志字节按原样保留并绑定 hash，非日志文件单独检查；不为排版修改原始失败。

远端 [38346842171](https://github.com/provestx/unnc-year1/actions/runs/38346842171) 只证明格式成功：实际 PR 合成 checkout `173bb0a00958370d3932ecf33183e6d6a54911ee`（e601 合入 main `9b21e0342daac60f6488144ad5e7def076c2206c`），Node24.21/npm11.19，npm ci 成功。现有 app 查询只返回 PR 事件，shell 全事件读取 Forbidden；**没有取得 e601 的远端完整 Node/浏览器工作流结果，不能称完整 CI 通过**。本地定向结果也不冒充完整 CI。

## 下一批范围与可转发文件分工

本轮读取了准确交付报告及相关现有源码，保留审计候选 `4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05`，没有要求其他审计追移动 HEAD。四个实现任务可独立从 **e6015ea** 分支，draft PR 目标均为 `codex/stage2-contracts`；只改各自文件和新定向测试。先用原复现验证缺陷，再修复并保存成功/失败原证据；诊断“缺陷存在”通过不得计修复通过。

| 实现任务 | 独占运行文件 | 有限目标及必须保留的边界 |
| --- | --- | --- |
| A：上传恢复与同操作重放 | `cloud/intake/service.ts`、`cloud/intake/repository.ts` | F-INTAKE-1 的 inactive→active 数量门禁放在同事务；覆盖两个恢复、恢复与上传争最后名额。F-INTAKE-2 的 CAS 输者只重放同 owner/route/op/hash 的已验证回执；无匹配继续409，不额外调用模型。新测试使用合成 SQLite/本地 D1 |
| B：私人作答明确冲突恢复 | `lib/learning/client.ts`、`app/learning/PrivateLearningPanel.tsx` | L-FLOW-01 保留本人未保存输入，明确冲突后核对当前本人 revision，用户选择后用新 operation 保存一次。已提交但回读失败、断线、无效回执及未知提交继续用原操作恢复。先不改容量 DTO/服务/仓储，也不改跨组件保护回调 |
| C：材料明确冲突恢复 | `lib/materials/lifecycle-client.ts`、`app/materials/MaterialLifecyclePanel.tsx` | FLOW-MATERIAL-409 仅在 mutation 明确拒绝时给刷新/续办；收到成功回执后 readback 失败仍保留原 operation，不能影响其他材料或自动丢原件 |
| D：模型严格响应 | `cloud/intake/deepseek.ts`、`cloud/grader.ts`、`cloud/followups.ts`，可新增服务器内部 `cloud/model-response.ts` | 仅处理歧义原始 JSON、重复键、非单一数组 choices、确切 model/stop、额外字段和严格布尔/长度枚举。复用已审查 parser 思路并做每项独立拒绝测试，不能把一次混合坏响应当逐项验收。真实发送保持关闭，不改 unknown 占额、预算账本、价格、出站许可或生产装配；followups 先核对具体 schema/产品预期再改 |

协调器独占 `app/page.tsx`、`app/stage2-workspace.tsx`、`app/intake/IntakePanel.tsx`、`app/tasks-view.tsx`、公共 DTO/契约、router/入口、`lib/learning/domain.ts`、学习服务/仓储、预算/出站/发布装配、所有 migration/SQL 清单及最终集成。MOBILE-01 的内容版本保护由协调器修；FLOW-CALENDAR-TIMEZONE 统一北京时间分组与编辑转换、保留真实 instant。L-FLOW-02 先证明完整 UTF-8/JSON 容量或冻结有界分页方案，保留已提交的长会话；等 B 结束后再处理其客户端接缝。其他任务不得多头写这些文件或新增 migration。

下一批先由协调器集成三个已有局部补丁，再验收 A/B/C/D 独立修复，随后完成公共离开保护、时区与容量设计。三个局部补丁的来源：PR20 `ab71d13d2c0ef546de2de3b352e3cc1b2b2b2839`（422更正，验证9c96）；PR21 `e5dd7ce91b0a64cd90e9f7dd5ba0827593f299ba`（读取 retry，应用f8e0）；PR22 **`7f31dd6614305c83f1a3eaa032f7e01f82e0b27f`**（capture 补丁4373，恢复验证5558）。本轮未把它们合入 e601。

PR22 的最初 [38346312967](https://github.com/provestx/unnc-year1/actions/runs/38346312967) 在安装成功后因 `tests/stage7-ai-cost-seams.mjs` 与 `tests/stage7-capture-binding.mjs` 格式失败，实际合成 checkout `a215f48c3103f940ace6d9fda99ac46b19ecc624`。本轮定位并在临时拷贝用现有 Prettier 修正/检查，随后该路已经自行更正交付，临时格式补丁不再是待应用交付。更正 head 的 [38347086303](https://github.com/provestx/unnc-year1/actions/runs/38347086303) **仅格式成功**，实际合成 checkout `d96b22448371b2579ee6be93df148d4327ec836b`（7f31 合入 e601）。原失败和两个成功来源分别保留。

**PR22 已撤回缺 usage 的 P2 判断。** unknown 保留预约、同操作不重发符合现有设计，本轮不要求改变结果返回、退款或占额语义。未来真实候选验收批次的不确定计费停止策略仍需单独装配；费用完整硬上界、真实 CNY 结算、共同 guard/账本/OCR 装配未验证，因此真实调用仍关闭。

未读取生产正文或配置凭据，未切流、迁移、修改真实账号/权限或 provest/destiny 数据，真实模型/付费调用0。原权限审计任务被平台阻止，仍未验证，本轮没有重新措辞、重试或绕入口执行。生产装配、可信 build/upload/approval 加载器、跨资源恢复以及完整远端 CI 仍缺验收；发布保持关闭。
