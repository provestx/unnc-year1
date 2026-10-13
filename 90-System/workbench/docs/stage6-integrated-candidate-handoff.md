<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage 6 集成候选与五路审计交接

本批源码候选 **4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05**，分支 `codex/stage2-contracts`，PR #9 保持 draft。应用最后改动是 **8fbc417a2677023458b413c7c09378c437a155d5**；4670 只修新增浏览器测试的导航探针和路由收尾。没有生产上线或真实模型验收。源码/依赖/构建、原始成功与失败记录见 [集成证据清单](evidence/stage6-integrated-candidate.json)。

## 四路成果与主线接管

| 来源 | 精确交付 SHA | 集成范围 |
| --- | --- | --- |
| PR #15 离线人民币计价 | `6ff5d9ddc8312c4700accd470819a55a56c5e84b` | 新 pricing-offline 算术与关闭的请求报价门；原11项证据复用 |
| PR #16 发布预检 | `a3b32505b1c523bdddcdddebca83d60f007ed733` | 固定6b55/40文件的历史只读预检；不刷新或清除生产阻塞 |
| PR #18 合成 AI harness | `139b2ab6dc43d0f5acb80c40e416f92db397cf71` | 15合成样本、原138项离线证据、不可执行的最多4次真实候选清单 |
| PR #17 前端体验 | `502f81da21696d795d34ffc6def9205319a54f3c` | 上传继续/取消、私人草稿、预览恢复、手机布局/即时隐私 CSS及入口补丁交接 |

主线接管 `app/page.tsx` 入口补丁并补齐实际安全接缝：同一验证 epoch 内同时确认 `/auth/me` 与严格 v2 principal，才恢复写入与页面交互；503隐藏但保留同身份编辑器，401/403/身份不符清理。主树、body 私有门户与写请求共用门禁；权限 revision/role/capability 范围变化重置工作区，能力顺序规范化，同范围保留文件、DOM和滚动。失效清理在文档导航前同步提交，原页面节点断连可被直接观察。

新增 [只读元数据接口](../cloud/release/production-metadata.ts)、[有序迁移审查器](../scripts/stage6-production-package.mjs) 与 [配置审查模板](templates/stage6-production-config.review.json)。0006–0011仅有序离线登记，七份SQL含0005按固定hash核对；没有注册到生产迁移器。模板所有引用为空，admission closed/model disabled；CLI成功核对返回75，仍 `releaseReady:false`。详情见 [生产装配审查](stage6-production-assembly-review.md)。

## 准确验收范围

| 执行源码 | 检查与真实结果 |
| --- | --- |
| clean `cc4a4ac6b7d8bb297d21c87bb144be6172925eae` | 新元数据实际隔离D1与审查包 **11/11**；维护/React真实native登录接缝 **1/1**；Node child均status0/signal=null，零fail/skip/cancel。8文件定向lint/format及非增量type/build通过 |
| clean `8fbc417a2677023458b413c7c09378c437a155d5` | 新应用完整构建、非增量TypeScript、两处修复lint/format通过；失焦文件两项整组为**1 pass/1 fail、child1**：实际HTTP创建草稿的DOM/文字/scrollY320/反向选区4..17/焦点保留通过，401导航探针超时；另有路由收尾异步错误，原记录保留 |
| clean `4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05` | 仅必要的 `^v2 confirmation` 定向复验 **1/1**，childstatus0/signal=null，零fail/skip/cancel；同scope文件与DOM保留、v2确认前阻写、503隐藏/重试、grant/caps变化清理、401旧节点断连/私有树0及登录页均通过；无pageerror、外网、routeErrors或bridgeFailures |

没有把两个不同来源的失焦用例写成4670的完整2/2重跑。选区结果保留在8f；应用/构建字节在4670未变，只变测试探针/收尾。没有重复旧整组或138条。复用校验确认：当前相对cc4仅入口和新增失焦测试变化，元数据/审查器22个相关文件及维护mini-preview入口依赖未变，实际依赖一致；外部计价7文件、harness生产11/自身11文件及历史预检40文件逐字节吻合。

首次失焦整组cc4是0/2：说明框的精确label定位错误；401持有文档导航时页面查询超时。后者没有返回节点connected状态，**不能据此证明旧页面残留**。合成诊断确认草稿有1条任务、textarea存在，标签名称包含初始正文；只修测试定位且保留语义断言。8f的旧document MutationObserver/mainFrame/nonce直接回传断连与隐私门禁证明后，4670改用该探针；路由逐项等待完成后关闭，实际错误继续失败，不忽略断言或使用skip。两个正式失败、诊断及支持结果都在清单中，不能把支持运行计成正式验收。

实际Node24.19/npm11.9，Miniflare4.20260515.0/workerd1.20260515.1/Wrangler4.92；根esbuild0.28与夹具实际Wrangler-scope esbuild0.27.3分别记录模块/native hash。Playwright1.64、Chromium151.0.7922.173，浏览器配置/构建hash及版本与 `/usr/bin/chromium` hash记录。所有正式运行前后clean且源码/锁/记录的依赖稳定；依赖复用，未npm ci。日志保留原stdout后原stderr，未重排成真实交错流。[8f远端格式检查](https://github.com/provestx/unnc-year1/actions/runs/38341930834)通过，只有formatting，不能称完整CI。

真实标签页/OS应用切换仍待用户方便时体验。旧 `frontend-focus-usability.mjs` 的八条原断言保留，其历史headless真tab没有启动事件仍未验证，本轮不把它改为通过。没有Mac依赖或11:50前必须执行的本机操作；独立Mac任务6b55预览不代表此最新候选。

## 下一轮五路：父对话启动，主线统一修复

各路从4670阅读固定源码，先核对影响与既有证据。不要互相重跑同集合；发现问题给具体触发、文件/接口与最小复验。独立分支，不同时改入口、契约、SQL、预算或D1装配；主线仍是唯一集成负责人。本轮没有自行启动这五路审计。

| 审计路 | 聚焦边界 | 应复用的证据与未验范围 |
| --- | --- | --- |
| 功能流程 | 上传→分类/待办→修改确认→本人库/资格→私人练习、取消/恢复与错误续办 | Stage6 HTTP5固定7c9、cc4维护浏览器1、本批UI及其原输入harness；先查调用/模拟/断言影响，不重扫原解析集合；生产队列/outbox尚未装配 |
| 权限与数据隔离 | 可信UUID/旧主人/平台owner、逐路由白名单、正文读取审计、密码重置、失效/权限变更内存 | Stage4身份/联合原13+3及race1、Stage5撤销/恢复原证据、4670 v1+v2/门户门禁、metadata5；真实UUID/schema、生产owner展示/任免与实际装配仍须专项核对，不读正文或改真实账户 |
| AI与预算 | 严格schema/来源、安全拒绝、完整请求费用上界、唯一池/预约/unknown恢复、OCR/capture签署 | PR15原11、PR18原138和15样本、历史预算证据；计数算术与条件¥8.41728不能放行；全部真实出站禁用，账号CNY/完整billable输入硬上界/共同guard/有限许可/OCR与账本绑定缺失 |
| 移动与交互 | 320/390px、弹层/键盘、连续编辑、返回/取消、失焦错误恢复与性能 | PR17合成布局2、确定性失焦7和选区3各自原来源、本批8f选区及4670清理；真实OS/tab不验证；说明框名称含初始正文、构建>500KB chunk警告可定向评估，勿重复认证/预算整组 |
| 发布与恢复 | 真生产装配/围栏、0006–11有序账本、中断恢复、完整跨资源备份、回滚/最终CI | PR16固定40文件预检、Stage5单D1 backup/restore1准确c462、原14退出码边界、新metadata/审查11和关闭模板；旧“readonly”检查器会读完整payload，不能复用为最小生产元数据读取 |

## 发布仍关闭的具体条件

尚未连接/核对真实生产身份、完整schema和资源；生产runtime/写围栏、闭合bootstrap、D1+私有R2+队列完整备份与独立恢复、迁移账本、队列失败恢复及最终组合CI均未就绪。R2由用户开通；具体资源/绑定、owner权限、SQL/部署操作要针对审阅后的行动确认。既有维护isolated-development限制和保留资产发布器对新增binding的拒绝保持。原API密钥仅在既有安全配置中使用，本轮没有读取、复制或配置密钥，没有付费请求、真实账号/数据修改、Notion网站模块或物理清理。
