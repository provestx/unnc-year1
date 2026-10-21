<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Stage6：创建业务runtime前的维护装配与预览启动验收

本批固定运行与新增测试源码 `7c9b6886ed1440c3ca46d161237c30a30e8b3f9e`，从 `6b55bfe7ed7a3a352ebebf31a478291d53f6da45` 继续，分支 `codex/stage2-contracts`。本文件只记录已完成的维护装配HTTP与启动验收；UI/真实样本/离线计价/生产预检各路后续集成另按其来源记录，不提前算作完成。[授权与五路分工](stage6-authorization-and-scope.md)、[源码/实际依赖/原始记录](evidence/stage6-maintenance-assembly.json)。

## 具体改动

旧Stage5 fixture、运行模块与SQL原字节保留。新 `tests/fixtures/stage6-runtime-fixture.mjs` 复用Stage4可信合成bootstrap，在固定schema/账号seed/activation后、首个业务runtime构造/prepare/HTTP之前应用0011、显式绑定同DB、持久initialize(open)。constructor收到同一配置，幂等复绑不回收opaque能力；首次真实公开owner登录也已受nonce/session/enrollment维护守卫保护。没有全局bypass或HTTP维护控制器。不能声称bootstrap的第一个原始SQL就已受guard；那段只在一次性合成数据库内执行。

开发启动器新增 `--maintenance`，自动启用材料生命周期与学习、选择新fixture。关闭维护时HTML和合成账号picker也503/private/no-store且不mint Cookie；静态资源及已审阅的me读取保留。整个预览请求使用原epoch，正常维护错误不记成运行异常。启动器先验证端口、runtime、模型模式与可选准确clean SHA，拒绝不一致后才分配临时资源；占用端口error可回收，未ready统一503；close幂等并逐项清理。终端及Node返回metadata包含真实HEAD/dirty、脚本hash、仅loopback和before-runtime装配标记，不向页面导出offline能力或backup bytes。

## 固定来源结果

| 检查 | 准确范围与结果 |
| --- | --- |
| 新增真实公开auth/HTTP/本地D1 | clean7c9b688完整新5/5，fail/skip/cancel=0，直接Node childstatus0/signal=null，90.720秒；前后同SHA且clean，全部tracked源码/config、根与安装锁、13项根包及实际Wrangler scope esbuild模块/native binary hash一致 |
| 注册主链 | 真form CSRF注册→随机可信native UUID/password登录→multipart上传/修改确认→本人库/撤回/回收站恢复→私人作答/模拟grade/history/mastery/replay。新注册ID不自动进入offline allowlist，该组全程open；不能自动扩张运维权限 |
| 已知双账号与维护接缝 | 真Alice/Bob cookie同版本资格/私人隔离/幂等；closed拒持续会话写、reopen原cookie的新请求恢复；作答末次真实D1 batch跨close/open整体回滚、原op的新请求可恢复 |
| 迟到模拟grade | 旧epoch阻止评分/mastery/预算结算写入；已可能发送的结果为精确503 GRADE_UNCERTAIN，不退款或重发。原claim/business摘要不变、sameop只读回执恢复，fresh practice可正常模拟grade |
| 启动与错误恢复 | 同clean7c9b688新2/2，fail/skip/cancel=0、4.303秒；错误port/runtime/live模式/未知来源与占用端口拒绝且无临时资源遗留；actualD1 disabled模式ready、closed shell无Cookie、static/me可读、reopen正常、close重复安全。Node是该shell最后命令，工具exit0在独立after记录之前捕获；未单独捕获signal字段 |
| 启动日志 | 精确拼接两段工具stdout文本，未保存原process pipe文件，日志hash及该限制均记录。不能写作独立signal捕获；与旧维护14项的后置命令遮盖退出码不同 |
| 受影响格式与lint | 5个新增/修改JS文件定向通过；未执行旧Stage5/全库组合来累加数字 |

正式结果之前两个dirty测试预期错误已只改新增测试：同题第二份作答只批latest，旧grade仍null；迟到发送未知状态要求GRADE_UNCERTAIN，不能误写通用UNAVAILABLE。初始失败/修正支持日志保留，不当作fixed接受结果。一个手工 `node --input-type=module` 探针未达readiness已停止；Node eval CommonJS worker实测该flag下require异常，Miniflare的SynchronousFetcher使用同类eval worker并继承execArgv，因此此探针形式不适合该依赖。普通 `.mjs` CLI实际ready、node:test启动完整通过，未修改依赖。首个CLI诊断ready后由45秒supervisor终止，status143/ETIMEDOUT只作启动支持，不称正常退出证明。

预算、价格、出站、私人学习及生命周期运行核心对6b55未改，旧证据仍留在其原SHA/config/依赖。新的before-constructor接缝由本次5项覆盖，旧14/7、Stage3/4浏览器计数不加总或冒称最新重新全跑。手机、弹窗、返回/取消、失焦保状态与单页错误恢复由独立UI路在其实际来源验证；UI合入后的维护/React接缝仍须新固定SHA单项复验，不以本报告提前签收。

## 可复现的开发预览

在已检出对应提交且clean的应用目录运行：

```sh
STAGE2_PREVIEW_EXPECTED_SHA=7c9b6886ed1440c3ca46d161237c30a30e8b3f9e node scripts/stage2-preview.mjs --maintenance
STAGE2_PREVIEW_EXPECTED_SHA=7c9b6886ed1440c3ca46d161237c30a30e8b3f9e STAGE2_PREVIEW_MODE=disabled node scripts/stage2-preview.mjs --maintenance
```

默认port0，只监听127.0.0.1，终端ready后打印实际地址与PREVIEW_PROVENANCE。人工预览只在启动机器打开；Node≥22.13，实际本批24.19/npm11.9。Mac的旧5175不是此候选，Mac由父对话的独立预览任务处理。`--lifecycle`原装配保留；新维护模式不自动演示offline rollback/生产部署。重启新建一次性D1，reload读同库；可选固定port须先核对空闲。不要用真实凭据或把合成输出当真实净化/题/评分质量。

该精确命令是固定源码复现示例；后续docs/模块提交需使用其实际clean HEAD并确认相关代码hash，不把旧EXPECTED_SHA用于新检出。用户已批准1.0发布方向，R2由用户开通；真实请求上界/受控live、生产runtime/fence/备份/绑定和最终组合验收仍待就绪。本批没有公开端口、操作Mac、部署、生产账号/Secret变更、实付模型或物理清理。


> 2026-10-21 退役候选说明：本文保留原实现／验收历史。旧掌握度接口、投影和展示已在隔离候选移除，作答页及当前测试改用 Recall 名称；当前行为以 [掌握度退役说明](mastery-retirement-20261021.md) 为准。本文旧通过结果不作为本候选验证结果，未宣称线上已退役。
