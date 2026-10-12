<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 本批离线发布准备与 Cloudflare 升级依据

2026-10-12 UTC 查阅 Cloudflare 官方文档。当前 HTTP 请求 CPU 限额为 Workers Free 10 ms/次；Paid 默认 30,000 ms，可配置到 300,000 ms。两者内存限额均为 128 MB/isolate，升级 Workers 套餐不会提高该内存上限。[CPU 与内存限制](https://developers.cloudflare.com/workers/platform/limits/#cpu-time)

CPU 统计执行 Worker 代码的时间，等待网络、KV、数据库等不计入；整个请求的 wall time 不是 CPU。Workers invocation logs 可记录 CPU 与 wall time，需核对实际启用、日志类型及采样。[Invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs) Metrics 的 CPU 分位数采用抽样，偶发高分位超过限额不足以单独证明实际请求失败或必须升级。[CPU 指标](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/#cpu-time-per-execution)

本批对象是合成账号、本地 D1、维护状态、备份预检和回退事务；没有运行代表性真实文档的 Worker 调用。没有读取用户 Cloudflare 账号、套餐、`cpu_ms`、真实调用日志或凭据，也没有创建资源或修改配置。因此目前没有“必须升级”的实测证据；不把整个 Node/workerd 进程 RSS、测试耗时或本地解析过程的 CPU 当作 Workers isolate 用量。

后续判断需要获准的实际套餐/CPU 配置、代表性文档大小/页数/格式、每个解析阶段的 invocation CPU、并发范围及超限失败记录。若 HTTP Free CPU 持续超限，才按实际约束评估 Paid 和对应配置；若问题是 isolate 内存，套餐升级不能解决，需另行验证分块/流式处理或隔离任务设计。队列与定时调用具有不同的执行限制，不能把本页 HTTP 数值直接用于它们。

真实净化与可靠题证明尚未完成，真实模型仍关闭；本批离线维护/回退成功不代表文档处理资源或生产发布验收。
