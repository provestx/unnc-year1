<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 上传成功后的持久唤醒

基线：`f7e2cb71a836cb686bb7686dd5525153cbf9545c`。本批获准实现上传成功后通知后台处理，保留每分钟扫描；未获准部署、提高并发或调用付费 AI。

## 已核实的执行边界

源码 `vite.config.ts` 已配置 SQLite `RoutineFire` 类、`ROUTINE_FIRE` 绑定和 `v1-routine-fire` migration。生产上传处理已有 D1 持久意图及每分钟 Cron；没有上传 Queue 或 Workflow 绑定。本次不新增绑定、migration、权限或部署配置。

[Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/) 说明，HTTP 响应结束后的 `waitUntil` 只延长最多 30 秒，而 Durable Object alarm 具有 15 分钟墙钟上限。[Alarms API](https://developers.cloudflare.com/durable-objects/api/alarms/) 说明 alarm 由持久存储驱动、至少执行一次，失败时指数退避重试；这不是模型恰好执行一次的保证。模型是否允许发送仍由现有 D1 状态、租约、幂等和费用预占决定。

## 实现

- 当前请求驱动 runtime 在已认证的上传或续传 POST 返回成功后，等待一个短 RPC 将 alarm 持久保存；不传用户、作业、课程或正文，不在 RPC/HTTP 后台执行长 AI。
- 复用现有 namespace 的独立实例 `automatic-upload-wakeup-v1`。原 `anthropic-wnam` 转发实例不能设置上传 alarm；上传实例的 HTTP fetch 一律 404，不进入 Anthropic 转发逻辑。
- alarm 重新组装现有可信 runtime，并进入原每分钟自动处理入口。维护、账号、授权版本、课程、来源、全局 runner 租约、单份处理、原子费用及 running/UNKNOWN 不重发规则均由原实现保留。
- 多次通知合并，不推迟已保存的 alarm。RPC 失败只记结构化错误，已提交的上传回执仍有效；每分钟 Cron 原样兜底。alarm 重试也只重新检查持久状态。

## 本地验证与限制

新增 `tests/automatic-upload-wakeup.mjs`：4/4 通过。包括真实认证上传先提交后通知、拒绝上传与 GET 不唤醒、通知持久化确认与响应丢失、专用实例隔离和重建、实际本地 workerd alarm 在响应后运行；最后一项使用真实 Durable Object 和本地 D1、替身 runtime ports，禁止外部请求。定向 ESLint 与 Prettier 检查通过。

没有生产调用、付费 AI、真实模型或线上性能测量。一次 alarm 仍最多处理一份候选；忙碌、通知合并或通知失败时，剩余候选仍可能等下一次 Cron。未提高并发，也不承诺具体完成秒数。实际生产绑定可用性和部署后 smoke 留待单独获准发布时确认。
