<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 恢复库审批草稿（待 Claude 审阅）

本材料仅适用于恢复库演练，固定源码 `0d0aab61f6049a334ef37c3aded6591926ed049f`。材料提交独立于 PR27；本次仅更新拟定窗口、必需派生摘要及 locator，没有执行迁移或清理。既有证据事实直接引用，不表示重新验收。本草稿先交 Claude 审阅，之后仍须用户明确批准该材料 SHA 和下列固定窗口，才可执行。

- 唯一目标：`unncstudy-restore-verification-20261013` / `c8f74c6b-2225-4904-bb61-95cefe8f5e21`，account `b47e61f0f5f8d4c78c85f941a07ffa50`。恢复入口没有生产默认值，不使用租约；复制来的租约行仍参与旧表核对。
- **拟定窗口，待用户最终批准，当前未授权执行**：2026-10-15 12:30:00–14:30:00 UTC（北京时间20:30–22:30）。JSON schema 中的 `approvedAt` 仅承载拟定窗口起点，不能作为用户已批准的事实；`expiresAt` 是固定到期时刻。最终批准须明确接受此绝对窗口，以替代“从未来最终批准瞬间起算两小时”的时间语义。只有完成最终批准且已到窗口起点后才可启动；批准晚于20:30则只剩窗口余时，不能后延22:30到期。到期、未批准或审阅未完成均不得启动，不因提交、审阅或执行开始顺延。
- 新首次关闭 UUID：`b5df231b-8d0f-4161-aa90-484dd67aca89`；initialize operation：`406fda58-5b82-4190-81bc-70321d1dae6c`。生产必须另生成 UUID，禁止复用。
- 装配 database/background 均指恢复库；originals/clean 只核对源码桶标识；`modelDispatch: "disabled"`。七个 evidence envelope 在 `records/evidence/`，每个摘要都说明恢复适用范围和既有事实来源。

## 审阅文件

1. `records/assembly/restore-20261015-0d0aab6-assembly.json`：装配、资源标识、期限和七个证据摘要。
2. `records/migration/restore-20261015-0d0aab6-migrations.json`：完整29项 schema-only initialCatalog、22表安全比较摘要、0006–0012 SQL 摘要、首次关闭参数。
3. `records/admission/restore-20261015-0d0aab6-initialize.json` 和 `initialize-checks.sql`：全部25条检查及真实 bindings；SQL 文件是可审阅表示，执行器实际读取 admission 中的参数化 SQL。
4. `review-notes.json`：真实回执来源与本次新定义的恢复绑定范围。`manifestHash=9f19296613aec7b8f30aeb117e2b1ee59a51f43ec8b241e35a7628aabb0fd538` 是该文件 `scope` 的现有 `migrationDigest` 算法结果，是本次新草稿绑定，不冒称历史发布 manifest。`schemaHash=407092f4c15361241b0fe612cae75f3329d933fba012b627d18f93405c5db258` 只表示真实 before schema，不表示生产最终 schema。
5. `restore-config.review.json` 与 `review-locator.template.json`：恢复配置和 Git 固定 blob 的本地 locator 模板。仅 Git 根绝对路径和材料提交 SHA 是环境定位占位；模板自身不会执行成功。Mac 在 Claude 审阅且用户最终批准后把它们替换为同一已批准材料实际 commit，保留全部原始文件 SHA256；源码 SHA 仍为0d。无须改产品代码或新增审批。

## 首次关闭检查的前后阶段

现有0011执行器会在同一原子批次的 initialize 写入前、后各运行一次同一组检查，因此裸 `COUNT(release_maintenance)=0` 会在后置检查失败。第24条采用显式阶段谓词：**初始化前 maintenance 和 operations 都为空，且 backup evidence 为空**，或初始化后仅有本次精确的 closed singleton 和 initialize operation；两阶段都要求 backup evidence 为空；后一分支逐一核对 UUID、manifest、deployment、confirmed 状态、m/o requestHash 和 receipt 一致，以及 receipt 的所有协议字段。没有把包含审批摘要的 requestHash 再写回审批，避免自引用。

现有 first-install 的表缺失检查、0011原子执行和最终精确 closed snapshot 检查全部保留；初始 schema-only catalog 没有围栏表。22条旧表行数（含普通数据形式的租约）、0006–0010预期32张表、预算键不存在的检查在前后阶段均运行。检查总数25，低于既有40条上限。

## 事实与验证边界

source.sql 和 before.sql 均325332字节且逐字节一致，SHA256 `52eb1a3b42c7dc8acef07a8f1db79c375067ac5e963719ad37994058b74a57b5`。完整初始摘要为22表322行；catalog 为22表7索引。完整安全摘要和原始 schema 来自 Mac 既有私有回执；这里只保存 schema 定义、行数、hash 和固定枚举，不保存业务单元格或 INSERT 数据。`release/evidence/permission-review.md` 原fce9审查说明保持原文；0d复审通过为用户转交的最新结论，不伪称平台审计。

源码CI：[run 38713743724](https://github.com/provestx/unnc-year1/actions/runs/38713743724)，0d实际全绿（09:50:20 UTC完成）；用户转交 Node2456/2456、browser29/29，生产步骤 skipped。本草稿的本地验证只检查实际源码 JSON schema、canonical 摘要、29项原始 SQL 字符串的 migrationDigest、七份迁移文件字节 SHA256、真实 reader 绑定和 SELECT 语法；本次未跑真实迁移或重跑历史恢复步骤。经 Claude 审阅并由用户最终批准后的既有入口为 `node scripts/reviewed-migration-execution.mjs restore-stage2 /ABS/restore-config.review.json /ABS/review-locator.json`，必须从固定0d源码执行；不自动执行或自动重发。

## 本次改期供 Claude 核对的精确范围

相对材料 `0443b3830ab3f69e377e7c914786c8103b177505`，仅将拟定窗口起止值改为 `1792067400000` / `1792074600000`（UTC见上文），并明确待最终用户批准；不把拟定起点写成实际批准事实。

- `review-notes.json`：顶层和 `scope` 的时间、UTC展示值、草稿状态；`manifestHash` 按原算法从 `scope` 重算：`94d39a0ea3de8fa2a63bcb0b01bfc5bb7ed99a91d21757c9d75e9ceeaa3034d8` → `9f19296613aec7b8f30aeb117e2b1ee59a51f43ec8b241e35a7628aabb0fd538`。
- assembly：`expiresAt` 和 `manifestHash`；其完整 canonical 摘要 `assemblyDigest`：`ab4f40ced78460ba802f92af19bd35d77167415923bf2c50a6272a6f77b98be3` → `f302c25eae59daae2c86471b8f17a20f01ccad20ae2a7e3ba1d6dc84abcc173a`。
- admission：`expiresAt`、`assemblyDigest`、第24条 `checks[23].bindings[1]` 的 manifest 和 `inputDigest`：`0d5780bb3020abc63f7d86e78cda09702d62cf5b74f450d505babb56cec83bed` → `fd9da13f6669e54199ba4ca8554f796978652380e5eb4cc7e8971301e3ab1650`。25条检查的 SQL 原文不变；`initialize-checks.sql` 仅第24条 bindings 注释同步该 manifest。
- migration：`approvedAt/expiresAt`，以及 `closedEpoch.manifestHash`、`firstInstall.input.manifestHash`。
- 七份 evidence：仅 `binding.manifestHash`；`evidence` 正文、其 digest及文件名、assembly evidence映射不变。
- locator：10个原始 record blob 的字节 SHA256同步。模板的材料 revision 保留占位，避免提交SHA自引用；仅在获准执行时，本地 locator 才能将全部10处 revision 固定为 Claude 审阅且用户批准的同一材料提交。

源码、closed UUID、initialize operation UUID、action、资源、0006–0012 SQL哈希、原始29项 initialCatalog、22表 initialDataSnapshot及其全部行数/摘要均保持原值；不把现有空 journal和三个触发器加入旧数据比较基线。历史尝试的实际结果仍以 `../1.0-launch-log.md` 为准，本材料不宣称完成7条迁移。
