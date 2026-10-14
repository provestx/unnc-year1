<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Phase12 接入交接

本轮范围是开发分支上的具体绑定审批增量、实际元数据/inventory/R2/key/native-client 适配及离线恢复验证。生产 registry、既有发布入口和资源保持未激活；真实候选上传、绑定、数据复制/恢复、密钥配置和付费调用均不在本轮执行范围。

| 负责范围 | 文件（均为 `90-System/workbench/` 下） | 接口与边界 |
| --- | --- | --- |
| 绑定行动审批 | `scripts/reviewed-resource-binding-delta.mjs` | 固定 account/Worker，只增 `MATERIAL_ORIGINALS` 与 `MATERIAL_CLEAN` 两个三字段 R2 descriptor；candidate/applied 分开，保留所有旧 descriptor/fingerprint，独立 root/库存回执、baseline/proposal/source/expiry 绑定 opaque proof。 |
| 根集成与实际 metadata | `scripts/production-resource-metadata-reader.mjs`、`scripts/production-release-state.mjs` | 读取固定只读 API 的实际版本、settings/routes/domain/subdomain/cron；两轮一致后才构造五摘要和增量 proof。旧快照、计数、active/latest、公开版本及默认拒绝仍检查。 |
| 完整源 inventory 与字节 | `cloud/production-legacy-assets-reader.ts` | 独立固定 archive SHA、源 UUID/namespace/identity，逐文件实际 GET/长度/SHA 校验；归档/版本变更、redirect/SPA fallback、容量和无效路径拒绝。 |
| 持久 store/artifact/key/native client | `cloud/production-legacy-assets-providers.ts` | 实际 R2 条件 CAS、唯一 fixed-ref owner、固定不可变制品、显式已有 nonextractable AES256 key、持久意图/独立回读回执的 RPC client。未知/在途写不得 TTL/abort 解锁。 |

根协调器独占 aggregate/core、入口、迁移和跨模块整合；模块实现者只在独立分支修改分配的新文件。没有新增或修改 SQL migration、生产 bindings、RoutineFire、crons、真实账号或权限。既有两个 R2 桶是前序 A 包创建的资源，本轮适配不要求另建 bucket/Queue 或付费资源。

库存在官方 ASSETS runtime 中没有 list API。[Cloudflare binding 仅提供 fetch](https://developers.cloudflare.com/workers/static-assets/binding/)。因此必须供应完整原上传清单，包括未被 D1 引用的私有 key；不能由 `fileAssets`、新前端目录或 `complete:true` 拼成全量。Wrangler 4.92.0 的原上传 hash 是截短 BLAKE3，不能直接冒充 SHA256。本轮 reader 接收独立 SHA256 归档，其完整来源链与 Fetcher 的确切版本归属仍需供应。

实际资源 metadata 摘要不证明 ASSETS 字节保留，也不比较认证 secret 的真实值；现有完整字节/备份/来源/任务保护 gate 仍独立存在。实际生产服务必须覆盖 source/target D1、原件/净副本/ASSETS 命名空间、制品与 journal 的每个写者；R2 ETag 单对象 CAS不能替代全范围排他能力。

最小后续供应是：确切旧版本的完整原上传归档及独立 digest/来源链、该版本 server-owned Fetcher/registry；已有私有 R2 handles、评审过的互不重叠 prefix/fixed ref、已有 nonextractable key 和有限容量；真正 server-owned 的全范围服务、全部写入口接入、D1 独立 verifier、durable acquisition 索引与未知 intent 恢复。native 客户端已经可运行；真实服务和全部 writer 改造仍是独立工程/供应条件，不能靠增加 JSON 审批记录解决。

具体审批材料中的增量固定为：`{name:"MATERIAL_ORIGINALS",type:"r2_bucket",bucket_name:"unncstudy-private-originals"}`、`{name:"MATERIAL_CLEAN",type:"r2_bucket",bucket_name:"unncstudy-private-clean"}`。源 SHA、完整 baseline/proposal digest、candidate/applied phase、两份实际库存回执 digest、有效期必须由独立行动 root 固定。它不授权删除/替换任何旧 binding，不授权生产复制/恢复、流量发布或修改账号。上传请求还须携带确切 build/asset/source 审查材料；当前 stage-only 上传入口继续关闭，没有用本轮 delta 绕过它。

复用证据分别绑定提交：delta `70573b49f736fdcbe676b99e51d35c3b248611df` 63 项、reader `966773de48157ae1a4a2b440db7f2c664ce18d79` 7 项、provider `6e38cdded0bfc74cf09dd61c4db0ea8a28b316ce` 14 项；root 首轮 `dae42881a532a7f9d3eb1354eb9f119e604f7625` 88 项（35 新+53 旧受影响），库存分页/non-byte 修正 `58c40c82f34fa90a66f3dd5ced48970f88fb293b` 38 新项。原 53 旧项的 source/runtime 依赖不因该只读 reader 修正改变；没有重新运行来重复计数。完整 nonincremental TypeScript 和确切 root scripts 的 ESLint/Prettier 在 `58c40c8` 退出 0，所录 source/config/lock/实际 Node/native-tool 指纹前后无漂移。模块来源提交及配置信息保留在原始记录，不以一个总 pass 冒充全部在最终 HEAD 重跑。

联合验证 `a34d4a94bb532e31626f661c91d1e017767ae74a` 3/3 覆盖真实 producer 与新 store/artifact/key/native-client、完成后全部对象冷重建只读回、最终 owner 回执丢失恢复、完成目标损坏拒修复。该组三项使用本地 R2 source port；另以 `413ca3330174584052b894eb4395e398f3452fc6` 1/1 验证实际 `createProductionLegacyAssetsReader`（UUID 版本、独立持久 SHA256 上传归档、Fetcher 实际本地 R2 GET）原样接入真实 producer 的完整 capture，先前 3 项原文件不改、不重跑。两组 lint/format 退出 0；测试型 source/target/service 的范围不能外推生产整站上传库存或 Fetcher 版本归属。

原始记录、child 日志、完整 source/config/dependency 指纹与 recorder 存在 `docs/evidence/phase12-offline/raw.tar.gz`，`index.json`逐成员绑定原 bytes/sha256。Node24 默认 spec reporter 的 reader 原日志与原计数结果保留，补正计数 parser 另存，不改原日志、不重跑测试。HTTP403 ZIP 不绕过；本轮没有重试被阻止的独立权限/安全审计，定向接口核对与离线测试不替代它。

本轮已推送代码 source `7b55698d5e6e035169ddc54fa0855ab80cb51ec2`，整个 Git tree `04848cb8d31ec55881bb592054d59c1b7aac9022` 与本地交付 `818dec836ace7ec135550ec9e9bad995113ec5b1` 完全一致。Git CLI 因当前 transport 无认证不可用，使用既有获授权 GitHub App 的 Git data API 验证逐 blob/tree 并以 expected parent、force=false 追加提交；没有配置凭据或改写已推送历史。Draft [PR27](https://github.com/provestx/unnc-year1/pull/27) 保持未合并。

全新 [CI38507326002](https://github.com/provestx/unnc-year1/actions/runs/38507326002) 实际 checkout/source/event 均为该 SHA，完整结果 failure。Node 文档3/3、runtime207/207、130选择文件2189/2189，通过类型、格式和lint（31 warning / 0 error）；浏览器 Worker build 通过。浏览器29选择、27唯一文件实际执行、26 child 成功；`stage6-material-lifecycle-recovery.mjs` 第五场景准备阶段 GET preview metadata 503而原严格期望200，文件4pass/1fail，最后两文件未执行，生产tail均skipped。独立同SHA原完整五场景一次5/5通过，仅证明该局部运行，未取得CI失败JSON或503内部根因；错误响应取证缺口与下一检查见应用 `docs/ci-lessons.md`。完整CI验收尚未通过，旧结果不能覆盖本轮失败。

该新失败发生在 `7793ad4` 成功轮之后，前阶段贡献者重挂修复本轮通过，未重做其代码。诊断来源提交 `f9177dcabfadb9dce5eea632ad5a5ae985e7b9ee`（集成 `5edbb9bebe3330b7d671f91ed18bf6226618b42b`）仅补该 browser helper 的公开响应 stdout 与有界捕获，保留旧 artifact/全部断言/原时间预算；clean完整五场景5/5通过，两个临时503实验按预期严格失败并输出白名单字段。原CI/原样复现17成员在 `docs/evidence/phase12-first-ci/`，新增诊断证据在 `docs/evidence/phase12-preview-diagnostics/`。没有产品修改或原503根因修复声明，新完整CI结果仍需按实际新候选确认。

最新候选 `ea90b0f367e137ddb91467d3d4bdd8ebfdca8039` 的 [CI38511926307](https://github.com/provestx/unnc-year1/actions/runs/38511926307) 已完整 success，actual checkout/event 同 SHA：Node2189/2189、浏览器29/29文件真实child全部成功，类型/格式/Worker build通过，lint31warnings0errors，生产tail均skipped。详见 `docs/phase13-ea90-ci-acceptance.md` 与 `docs/evidence/phase13-ea90-ci/`。原503未再现，根因仍未确立；该成功只绑定此源码，不替代后续代码变更的验证。

后续 A 的现有 reader→producer 合成接入已完成，原完整上传清单/来源链、旧UUID对应关系与server-owned Fetcher真实归属仍等待外部事实；没有原manifest输入时不新增转换器。B 的离线缺口限定为真实 Durable Object(SQLite) 持久writer drain/lease/intent/effect/terminal receipt/released查询，与从固定source/target D1独立回读的完整 application restore verifier。它不授权实际创建新DO或安装binding；所有writer安装与真实资源/版本/key归属、生产动作仍须具体审查和批准。根协调器继续独占providers/aggregate/core、入口、maintenance与迁移，B仅在独立分支新增guard/verifier及必要本地联合验证。
