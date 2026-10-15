<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# ea90 完整 CI 工程验收

[Run 38511926307](https://github.com/provestx/unnc-year1/actions/runs/38511926307) 已 completed/success，2026-10-14 04:32:35–04:48:04 UTC。event/source 与 Node、browser 日志中实际 checkout 均为 `ea90b0f367e137ddb91467d3d4bdd8ebfdca8039`；实际 Node `v24.21.0`，lock SHA256 `76689bf251fddeba158b93606f1690621f9088cecc9495aa19289e832b050c86`。

- 文档 3/3、runtime 207/207；Node 全回归实际选择 130 文件，2189/2189，fail/cancel/skip/todo 均0，真实 child exitCode/status 0、signal/spawnError null。日志中 selector 合成负路径测试打印的 failure/signal 文本是通过测试中的模拟输出，不是实际 CI child 失败。
- 浏览器 29 selected / 29 executed / 29 unique，所有真实 child exitCode/status 0、signal/spawnError null。10 文件有 Node footer，另19文件为 custom reporter；不汇总为统一 assertion 总数，也不将 custom reporter 的 skip/cancel 数臆写为0。
- 类型、格式、Worker build通过；lint为31 warnings / 0 errors，不能写成无 warnings。两个生产尾 job（stage-approved-release、publish-reviewed-release）skipped；本验收不表示生产绑定、迁移或上线完成，既有真实审批/权限审计门槛保留。

上轮 [38507326002](https://github.com/provestx/unnc-year1/actions/runs/38507326002) 的原件 preview 503 在本次未再现，未发出503诊断事件；原根因仍未知，本次成功不证明根因已修复。[前轮失败与原7b本地5pass证据](evidence/phase12-first-ci/index.json)继续保留。

[本次原始证据索引](evidence/phase13-ea90-ci/index.json)与[确定性原始归档](evidence/phase13-ea90-ci/raw.tar.gz)包含完整 Node/browser stdout、最终 run/jobs/artifact metadata及summary，共6原始成员。Node日志 SHA256 `6b4b64b6d2c06fb091feb15d017bc281f940221d751b924dea4d63b6fb2447da`，browser日志 `f41380e89179833a4923c5d965d685c8ff085defbe3b8212137ccf2fc09d61e3`。artifact JSON及其digest仅是远端metadata，ZIP contents未下载或读取，不能转写为产物内部安装/构建manifest已核验。归档没有重跑测试、下载ZIP或重试受阻的独立审计。
