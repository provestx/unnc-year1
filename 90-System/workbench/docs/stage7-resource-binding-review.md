<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# Workers 与 R2 接入核对

Workers Paid 已由父对话读取的 Cloudflare 2026-10-13 05:27 UTC 欢迎邮件确认：[来源邮件](https://mail.google.com/mail/u/?authuser=provestx%40gmail.com#all/1a133bacd0a8efa3)。这是套餐开通证据，尚未证明当前 Worker 与 R2 的资源绑定。

当前环境没有 Cloudflare connector。2026-10-13 05:37 UTC 的只读 `npm exec -- wrangler r2 bucket list` 退出 1：非交互环境缺少已授权认证。停止在这里，没有读取或复制密钥、登录、配置凭据、创建资源、修改部署或触碰真实对象。需由有现成授权连接的环境回读现有 Worker 所属账号、套餐、现有私有 bucket 名称及 Worker binding；无需用户在对话中发送密钥。

现有 `R2PrivateStorage` 可包装已供应的私有 bucket。新增 `tests/stage7-r2-binding.mjs` 通过 Miniflare 提供两个本地一次性 R2 binding，检查实际 adapter 的合成字节、SHA256、私有缓存元数据、原件与净副本隔离，以及仅本轮合成对象的删除。`ORIGINALS`、`CLEAN` 是测试 binding 名，不能据此填入生产 bucket 名或宣布云端接入成功。测试结果由后续集成证据登记。

接入前待确认的具体材料：现有资源及私有 binding 清单、实际生产 runtime 如何供应原件/净副本存储、解析队列或 durable outbox 的恢复路径，以及资源绑定操作的授权。`docs/templates/stage6-production-config.review.json` 仍是关闭执行的 review template；不填猜测资源，也不开放原有发布入口。现有付费套餐不会自动补齐该模板声明的生产装配缺项。

云端合成存取验证必须使用已核实的现有私有 bucket 和独立随机测试前缀，记录 hash 回读与仅该前缀的清理；若需要新凭据、扩大权限或新增费用，列出确切操作后等待确认。最终 CI 推送和生产部署分别遵守用户的明确批准门槛。
