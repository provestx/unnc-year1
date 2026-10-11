# 学习工作台 CI 再次失败的定位与修复

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

## 结果与限制

2026-10-10 run #49／50 的隐私测试失败，均未部署。移除隔离测试环境的开发代理后，run #51 于北京时间 23:13 成功发布 v0.4.0：128/128 单测、类型检查、云构建及 6 组 46 项浏览器检查通过，页面错误为 0；正式学习记录和夜间快照保留。

【待核实】旧 503 正文未保存，开发代理暂停／重启的具体触发点未唯一确认。Notion 持续连接未启用，真实双向修改、课程关联首次初始化及夜间连接仍待验收。

## 失败现场

用户授权“检查完成后重新跑，再 fail 就再检查之后重新跑”。开始时 main 为 `5cc5a712885b9137d0c111587480b16406678895`，工作区干净；相较 run #48，仅新增学习记录、日志、待办、首页和 Notion 快照，应用／测试／工作流／AGENTS 未变。22:41 时段记为 22:48 结束，不能据日志认定外部执行器退出；合并前再次 fetch，正式写入由 CI 取得共享租约。

| 流水线／提交 | 实际失败 |
|---|---|
| [run #49](https://github.com/provestx/unnc-year1/actions/runs/38060673781)／`6cbd839adcc968c4acb4b1f90a48a59c407b969a` | `POST /api/local/tasks/sync` 返回 503、text/plain、125 字节，无应用入口日志，严格 403 断言失败 |
| [run #50](https://github.com/provestx/unnc-year1/actions/runs/38060782135)／`5cc5a712885b9137d0c111587480b16406678895` | 三次 POST 均 403，随后私人详情 GET 15 秒超时，无应用入口日志；独立匿名探针仍为登录 200／私人历史 401 |

两次均在正式 D1 租约前失败，迁移／部署跳过，线上 v0.4.0 未被覆盖，无需回滚真实记录。已读取 jobs、失败 artifact 元数据及 job 中完整 Worker 日志；artifact ZIP 下载链接被环境网络代理 403 拒绝。旧测试未保存 503 正文。

## 复现与修复

Wrangler 4.92.0 的 `templates/startDevWorker/ProxyWorker.ts` 在下游切换时排队重试 GET／HEAD，不能重试的写请求返回以下 125 字节文本：

> Your worker restarted mid-request. Please try sending the request again. Only GET or HEAD requests are retried automatically.

【推断】长度和行为与 run #49／50 吻合；它是源码中的候选文本，未读到旧请求原始正文，不能据此锁定文件事件、socket 或运行器行为。

原 `wrangler dev` 代理上重放同一序列，前两轮均 403；第三轮三个 POST 仍 403，后续 GET 15 秒超时。浏览器记录已发送 GET，Worker 无入口，独立探针仍 200／401。证据 `/tmp/privacy-proxy-stress.txt`、`unnc-browser-Y8v0OT-worker.log`、`unnc-browser-Y8v0OT-network.json` 只含隔离合成数据。

固定 Miniflare/workerd 后，100 轮的 **300 次拒绝 POST＋100 次后续 GET** 全部 403，前置私人 GET、获准资料、数据及手机阅读也通过。修复细节：

- `tests/browser/worker-runtime.mjs` 以已锁定 Miniflare 4.20260515.0、Wrangler 4.92.0 配置转换及实际 Cloudflare bundle 直接运行 workerd；沿用资产映射、D1、Durable Object、签名认证和应用代码，移除开发代理／watcher／热更新。
- 保留临时目录、合成数据库、凭据剥离、独立端口、实际登录就绪检查、进程组清理及入口／响应诊断；不读取正文绕过早期拒绝，不改应用权限。Miniflare 从间接依赖显式列为直接开发依赖，锁文件只增根声明，未升级包。
- 隐私组保留原顺序、严格 403 和默认三轮；503／超时直接失败，不自动重试成通过、不放宽超时或发布门槛。失败 artifact 留 Worker 日志及网络 JSON：最多 2000 字节合成 5xx 正文、方法／路径、状态、连接标识、协议和完成／失败事件，不存 Cookie、请求头、回答或私人正文。
- 本地 128/128 单测、TypeScript、修改文件 ESLint（0 警告／错误）、构建及 6 组 46 项浏览器检查通过，0 页面错误；另有上述 100 轮定向验证，不能保证未来无基础设施故障。

## 发布凭证

- [PR #6](https://github.com/provestx/unnc-year1/pull/6)：修复 `14c86d03afbeee0863cee23d16dfa9f97f558aec`，合并／发布 `9708b0e92c87a788f0164bb6529920d4624d2654`，保留 `5cc5a71` 夜间记录及快照。
- [run #51](https://github.com/provestx/unnc-year1/actions/runs/38062444136)，job `114243274157`，2026-10-10 15:13:17 UTC／北京时间 23:13:17 成功。128/128 单测、类型、云构建和 6 组 46 项浏览器检查通过，0 页面错误；九次 POST、四次私人 GET 均完整返回 403，无 503／超时，全部原隐私断言保留。
- Cloudflare `49e03832-22fa-4992-942f-5ae76f3a9d8b`；15:13:11 UTC 公开回读 v0.4.0、登录 200、未认证历史 401。
- 恢复书签 `0000008e-00000006-00005100-cbce7b0879b80c853651db57d7b69af6`；沿用 `0001`，SHA256 `89e04694ef674363e3df0549660af64e2da071968a33730c0a80b8a9ab8e619a`，无新增表／索引。迁移前后 sessions 6、reviews 5、archives 1，四张任务表均 0。
- 共享租约、最新 main 核对及发布回读成功；15:13:11 UTC `released: true`。`NOTION_TOKEN` 名称 absent，未读取值或配置连接；未删除真实练习、回滚入账或扩大 Notion 授权。

## 三分钟快照提示

快照 `readAt=2026-10-10T14:42:00+00:00`（北京时间 22:42），来源“Claude 2026-10-10-4”云端同步，`complete=true`；94 项中已完成 25、未完成 69。T-080 的稳定页面 `3f3d47655ea381db972cefdf1aa5f7e0` 在快照从 `__NO__` 改为 `__YES__`；同一 `5cc5a71` 将其归档并移出首页，记首页对齐 22:45、夜间批次 22:41–22:48。来源与内容对应同一批次，并非修复覆盖了另一轮状态。

`publish-cloud.mjs` 仅按 `notionReadAt < localAlignedAt` 提示，不识别同批，因此 22:42／22:45 触发警告，与 run #49／50 的隐私失败无关。保留真实读取时间和后续记录，未伪改 `readAt` 或再次发布。

【待核实】提交 metadata 为 14:43:58 UTC，早于日志 22:45／22:48；日志分钟值不是已核实的精确阶段时刻。同批结论依据来源和内容，不推断精确执行顺序，也未重新回读当前 Notion 状态。
