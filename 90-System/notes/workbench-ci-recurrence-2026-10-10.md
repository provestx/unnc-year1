# 学习工作台 CI 再次失败的定位与修复

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

## 实际失败与并发核对

用户授权继续“检查完成后重新跑，再 fail 就再检查之后重新跑”。开始时 main 为 `5cc5a712885b9137d0c111587480b16406678895`，工作区干净；与 run #48 相比，新增提交只更新正式学习记录、日志、待办、首页和 Notion 快照，应用、测试、工作流及 AGENTS 均未改变。22:41 时段已记 22:48 结束；外部执行器是否退出不能仅凭日志证明，因此合并前再次 fetch，正式写入仍由 CI 取得共享租约。

- [run #49](https://github.com/provestx/unnc-year1/actions/runs/38060673781)，`6cbd839adcc968c4acb4b1f90a48a59c407b969a`：隐私检查中 `POST /api/local/tasks/sync` 返回 503、text/plain、125 字节，严格的 403 断言失败。该请求没有应用入口日志。
- [run #50](https://github.com/provestx/unnc-year1/actions/runs/38060782135)，`5cc5a712885b9137d0c111587480b16406678895`：三次 POST 均 403，随后私人详情 GET 15 秒超时，没有应用入口日志；独立匿名探针仍为登录 200、私人历史 401。
- 两次都在取得正式 D1 租约之前失败，迁移／部署跳过。不是失败版本覆盖了线上 v0.4.0，不需要回滚真实学习记录。
- 已读取 jobs、失败 artifact 元数据和 job 中完整的同一份失败 Worker 诊断日志。artifact ZIP 的下载链接物化被环境网络代理 403 拒绝；job 日志已提供失败 Worker 现场。旧测试没有保存 503 正文，无法事后还原它。

## 可复现证据与判断边界

旧 fixture 虽已隔离端口、目录和进程组，仍通过 `wrangler dev` 的开发热更新代理请求 Worker。安装版本 Wrangler 4.92.0 的 `templates/startDevWorker/ProxyWorker.ts` 在下游切换时会排队重试 GET／HEAD；不能重试的写请求返回以下 **125 字节**文本：

> Your worker restarted mid-request. Please try sending the request again. Only GET or HEAD requests are retried automatically.

该长度和行为与 run #49／50 吻合，但旧响应正文未保留，不能把候选文本当作已读到的原始响应，也不能断言某个文件事件、socket 或运行器行为是唯一根因。

本地增加无敏感字段的 Chrome 网络事件记录后，在原开发代理上重放同一序列：前两轮三次写请求及其后 GET 全部 403；第三轮的三次 POST 仍 403，随后 GET 在 15 秒后超时。Worker 没有该 GET 入口，浏览器记录已发送该请求，独立探针仍 200／401。证据文件 `/tmp/privacy-proxy-stress.txt`、`unnc-browser-Y8v0OT-worker.log` 和 `unnc-browser-Y8v0OT-network.json` 仅含隔离合成环境数据。

改为固定 Miniflare/workerd 后，100 轮同一序列的 **300 次拒绝 POST＋100 次后续 GET** 全部 403，此外前置私人 GET、获准资料、数据和手机阅读断言均通过。移除开发代理修复了本地复现案例；正式 CI 结果另行回读。

## 最小修复和保留的检查

- `tests/browser/worker-runtime.mjs` 使用既有锁定的 Miniflare 4.20260515.0、Wrangler 4.92.0 配置转换和实际 Cloudflare 构建 bundle，直接运行固定本地 workerd。沿用真实资产映射、D1、Durable Object、签名认证及全部应用代码，不启动开发代理、文件 watcher 或热更新。
- 保留临时目录、合成数据库、凭据剥离、独立端口、实际登录就绪检查、所属进程组清理和 Worker 入口／响应诊断。未读取请求正文来绕开早期拒绝，也未修改应用权限代码。
- Miniflare 从已有锁定的间接开发依赖显式列为直接开发依赖；锁文件仅新增根依赖声明，没有升级或更换包。
- 隐私检查保留原顺序和严格 403 断言，默认重复三轮；状态 503 或超时均失败，不自动重试成通过。错误时保存最多 2000 字节的合成环境 5xx 正文，以及请求方法／路径、状态、连接标识、协议、完成／失败事件；不保存 Cookie、请求头、回答或私人响应正文。
- CI 失败 artifact 包含 Worker 日志及网络事件 JSON；未放宽测试超时，没有跳过隐私组或降低发布门槛。
- 本地 128/128 单测、TypeScript、修改文件 ESLint（0 警告／错误）、Cloudflare 构建及 6 组 46 项浏览器检查通过，0 页面错误。另有上述 100 轮定向稳定性验证；不宣称能够保证永不发生基础设施故障。

## 正式发布结果

- [PR #6](https://github.com/provestx/unnc-year1/pull/6)，修复提交 `14c86d03afbeee0863cee23d16dfa9f97f558aec`；合并／发布提交 `9708b0e92c87a788f0164bb6529920d4624d2654`，完整保留此前 `5cc5a71` 的夜间记录和快照。
- [run #51](https://github.com/provestx/unnc-year1/actions/runs/38062444136) 成功；job `114243274157` 于 2026-10-10 15:13:17 UTC / 北京时间 23:13:17 完成。128/128 单测、类型检查、云构建、六组 46 项浏览器检查全部通过，0 页面错误。
- CI 中九次拒绝 POST 和四次私人详情 GET 均返回 403，正文完整结束，未出现 503 或超时；全部原隐私断言保留。成功说明本次发布闭环通过，不是对未来基础设施故障的无限保证。
- Cloudflare Version ID：`49e03832-22fa-4992-942f-5ae76f3a9d8b`；15:13:11 UTC 线上回读版本 v0.4.0、登录 HTTP 200、未认证历史 HTTP 401。
- 迁移前恢复书签：`0000008e-00000006-00005100-cbce7b0879b80c853651db57d7b69af6`。原 `0001` 迁移 SHA256 仍为 `89e04694ef674363e3df0549660af64e2da071968a33730c0a80b8a9ab8e619a`，没有新增表或索引；前后 sessions 6、reviews 5、archives 1，四张任务表均 0，数量保持。
- CI 先取得共享租约、核对最新 main、发布回读，15:13:11 UTC 释放返回 `released: true`。`NOTION_TOKEN` Secret 名称仍为 absent，未读取值或配置新连接。

应用仍为 v0.4.0。本次不删除真实练习，不回滚夜间入账，不扩大 Notion 授权；Notion 真实双向连接、课程关系首次初始化和夜间连接验收仍是遗留。旧 503 正文和开发代理具体暂停／重启触发点仍没有充分证据唯一确认。
