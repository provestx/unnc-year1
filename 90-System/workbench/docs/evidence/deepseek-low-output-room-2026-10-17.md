<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Low 推理输出空间修正

- 基线：`f398c672820ce3087d8fac350d181869f7d06e0f`，PR68 已发布。保持用户指定的 `thinking.type=enabled`、`reasoning_effort=low`，不改为关闭推理。
- 首次真实 JPEG 在 [run39002621822](https://github.com/provestx/unnc-year1/actions/runs/39002621822) 只读核对失败：1 次模型调用、`response_validation`、无草稿，completion/reasoning 均 4096，实际结算 ¥0.037208。前台 upload 8590ms、parse 9620ms、model 56350ms。未取得精确 `finish_reason`，不能将 `length` 写成事实。
- 源码追踪发现 configured factory 未传 `outputTokens`，继承通用默认 intake 4096 / learning 2048；该值经 domain bridge 成为实际 `max_tokens`。configured evidence、请求 schema、transport 与预算策略此前已允许最高 8192。
- 本次仅在 configured factory 显式设 intake 8192 / learning 2048，保留旧 reviewed 路径的默认值。没有修改预算策略、日/月限制、每次 ¥1 预占、表结构、持久配置或历史数据。实际费用仍按返回 usage 结算。
- 测试同时核对实际发送的上传 8192、练习 2048，以及 D1 budget_binding 对应数字；保留原账号隔离、重放、日额度与 100 题边界。
- 更多输出空间仍可能被推理耗尽，或触及原 90 秒和响应大小限制；不保证成功或提速。仅最终正文可进入业务，原严格解析边界不变。

## 发布与验收

- 本地原生 D1/R2 配置测试 7/7、发布来源测试 5/5；tsc、ESLint、Prettier、diff 检查通过。空资料 build 成功；独立实码审查未发现 P1/P2。上述为本地定向验证，不是完整 CI。
- [run39003222292](https://github.com/provestx/unnc-year1/actions/runs/39003222292) 的精确样本 SELECT 进一步确认唯一 usage 的持久 `maxOutputTokens` 为 4096（Count=1、Min=Max=4096），0 写入。没有输出 binding 全文或身份标识。

- 保留固定 PR/head/main/tree 来源检查、空资料构建、完整备份、静态私有资产 retain、study 租约及完整维护设置。按既有授权跳过 GitHub CI，不请求 Claude。
- 发布后使用全新无个人信息 JPEG 验收，先核对原日/月预算；只读诊断回读调用数、实际参数、输出上限、费用与草稿状态。不重试旧未知样本，不自动退款、回滚或清理。
- 本文件中的首次失败证据不表示后续修正已通过真实验收；后续结果在 PR 记录。
