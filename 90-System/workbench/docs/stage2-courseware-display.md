<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 1.0 独立课件展示规则与接入说明

核对远端后从 `codex/stage2-contracts` 的 `7c07584ea07ef8df1668df4d770363a256f33384` 建立独立分支 `codex/courseware-display-rules-20261012`。该基线包含给定文档 `a634853b3ed36462c2a0cd1440d03d97a1857500`、运行代码 `4d163fae1325d8c17827b1b143b18d94ada5f65c` 和协调任务已推送的预算／回收修补。

## 已实现的独立模块

`MaterialService.personalOriginal(principal, materialVersionId)` 返回本人原件描述 `{materialVersionId, receiptId, originalId}` 或 `null`。它与 `eligibility()` 复用同一收据校验：可信账号、精确版本／原件 hash／字节长度、确认时间、撤回标记、原件 owner／intake／媒体类型一致。该方法只读取元数据，不读取对象字节，也不返回存储 key、签名 URL 或原件正文。它不是新的公共 `MaterialPort` 接口。

`selectMaterialPreview()` 要求最新资格的版本、`eligible`、`verified_upload` 和 receipt ID 都匹配本人原件描述；有本人原件时首先显示“我的私人原件”，包括干净版仍 pending／failed 或已经 partial／ready 的情况。原件可以含笔记，模块不检测或猜测笔记存在与否。无本人描述时只显示经验证的干净页；缺干净页时没有原件回退。初始题始终走既有净页／完整题集／excerpt proof 链，可选题源存储故障仅使题集不可用，不撤销已验证上传资格。

`MaterialPreview` 增加可选 `personalOriginal` 属性。默认不传保持现有调用兼容；原件入口与净页入口都使用现有认证 API，不生成对象预览 URL。组件 key 绑定版本、CSRF 和原件描述，切换账号／原件／收据会清空旧资格及已加载题集。普通管理员身份不赋予本人原件权限；目的审计 `bodyReader` 原有规则保留。

`ContributorBadge` 支持服务器投影的 `{deleted: true}`：显示“贡献者：匿名”，不渲染旧名字和账号 UUID。集成层应在服务器删除旧身份属性再传入，避免旧名字／UUID仍留在页面 props；保留旧 contributor 输入仅用于现有调用兼容。注销状态须由服务器确认；该组件不执行账号注销。

## 预览接入步骤

1. 在已有可信签名会话的个人课件读取路径中调用 `materials.personalOriginal(principal, exactVersionId)`；`principal` 取会话验证结果，版本对应继续使用既有 proof／收据规则，不由文件名或相似度推断。
2. 将该结果仅传给当前用户的 `<MaterialPreview personalOriginal={descriptor} ... />`。不得写进共享材料 JSON、静态预览清单、题源、日志、CDN 缓存或公用页面 props。承载该结果的页面／JSON 响应必须 `Cache-Control: private, no-store`、`Vary: Cookie`；身份变化重建会话属性。此 PR 没有新增 HTTP 路由。
3. 继续使用现有 `/materials/eligibility` 获取最新资格；组件同时绑定新资格和描述。点击原件仍由 `/materials/original` 重新验证本人 owner，干净页／题集仍各自服务端验资格与 proof。撤回后刷新本人的资格与描述；禁止沿用旧描述作为资格凭证。
4. 管理员阅读他人正文继续由既有目的审计提交及 revision 复核调用 `bodyReader`。不得把普通预览组件接成管理员绕过入口。

## 撤回与回收站：纯领域设计

`planContributionWithdrawal(principal, input)` 只生成规划，不写数据库或删除对象。输入 `references` 必须是服务端按当前版本完整枚举、按现有规则验证的逐收据引用；`referencesComplete` 也是服务器判断，不能来自请求或模型。完整快照含本人有效收据时，规划撤销该账号该版本的全部已知有效收据，确保其他本人重复上传不残留资格。无本人可信有效收据时不能生成回收站计划；正式撤回的幂等重试将来需另读本人撤回记录证明归属。

其他有效上传者仍引用时 `sharedMaterial: retain`。缺完整清单、坏／未知／冲突引用时也保留材料；不能证明已完整撤本人资格时返回 `eligibilityAfter: undetermined`。完整且无其他有效引用时仅规划 `trash_restore_only`，正式保留截止为撤回时刻加 30 天。私人原件的保留／本人恢复记录与共享版本的保留分别由正式事务集成，不能因共享版本保留就宣称已经建立本人回收站。

`planMaterialRestoration()` 仅判断服务端本人回收站记录在 `[withdrawnAt, withdrawnAt + 30天)` 内是否可恢复。恢复不自动重启上传资格；永久清理标记始终要求另行确认，过期也没有删除指令。恢复输入的 owner／版本／撤回时间必须来自服务器回收站记录，不能取客户端自报。临时上传 7 天策略未改。

目前 `MaterialReadRepository.receipt(owner, version)` 只返回一条有效收据，不能证明所有引用已经完整枚举。正式持久撤回集成还需事务范围内的完整逐收据快照、本人收据原子 revoke 与重读、正式回收站归属记录及恢复写入；若以后修改接口，应先提出类似 `listActiveReceipts(materialVersionId): Promise<readonly StoredReceipt[]>` 的精确需求并统一审查。本 PR 没有扩展该公共接口，没有 SQL 迁移或正式撤回／恢复端点。

## 定向验证

安装使用既有冻结 lock，缓存放在 `/tmp/unnc-courseware-npm-cache`；未改依赖文件。测试使用合成原件／净页／题集 proof、只读存储 fixture，以及真实 React／系统 Chromium 的 loopback HTTP fixture，没有真实模型或生产数据操作。

当前候选最终定向结果：Node **45/45**、浏览器 **6/6**，无失败／跳过；全项目 TypeScript noEmit、改动文件 ESLint、代码 Prettier 和 `git diff --check` 通过。Node `v24.19.0`，浏览器为 `/usr/bin/chromium`。本轮日志保存在 `/tmp/unnc-courseware-node-tests.log`、`/tmp/unnc-courseware-browser-tests.log`、`/tmp/unnc-courseware-typescript.log`、`/tmp/unnc-courseware-eslint.log`、`/tmp/unnc-courseware-prettier.log`。浏览器确认无自动原件／净页正文请求、请求使用 `no-store`／`same-origin`、localStorage／sessionStorage／IndexedDB 均空、无外部网络请求和页面异常。这些是本地 fixture 证据，不等于生产 Worker 验收。

```sh
node --test tests/stage2-materials-access.mjs tests/stage2-materials-display.mjs tests/stage2-materials-contributions.mjs
node --test tests/browser/stage2-materials-display.mjs
npm exec tsc -- --noEmit --incremental false
npm exec eslint -- cloud/materials/service.ts lib/materials/display.ts lib/materials/contributions.ts app/materials/material-preview.tsx app/materials/contributor-badge.tsx tests/stage2-materials-display.mjs tests/stage2-materials-contributions.mjs tests/browser/stage2-materials-display.mjs
npm exec prettier -- --check cloud/materials/service.ts lib/materials/display.ts lib/materials/contributions.ts app/materials/material-preview.tsx app/materials/contributor-badge.tsx tests/stage2-materials-display.mjs tests/stage2-materials-contributions.mjs tests/browser/stage2-materials-display.mjs docs/stage2-courseware-display.md
git diff --check
```

覆盖本人／他人／无资格／普通管理员，干净版前后，精确收据关联，撤回后旧描述失效，缺净页不回退笔记版，净页 hash 污染拒绝，合法初始题与题源隔离，私有缓存头，账号切换已加载／在途题集隔离，以及撤回引用、匿名和 30 天恢复边界。复用原 `stage2-materials-access.mjs` 已验 proof／资格／审计检查，没有重复全库扫描或整站回归。

## 未完成边界

此交付是可独立接入的材料模块及领域测试，不是生产装配验收。实际会话页面的 `personalOriginal` 加载、完整引用枚举与原子撤回、注销元数据来源、本人正式回收站和恢复操作尚待协调任务接入。真实独立干净源／共享许可／题源 proof 仍须按既有门禁提供，缺失时继续拒绝共享；没有净化算法、损失清洗或伪造成功。

只推送独立分支和 Draft PR；没有合并、部署、生产写入、资源开通或任何实际永久删除。公共契约、SQL、顶层路由、预算／对象回收、账号登录子任务及全局依赖均未修改。
