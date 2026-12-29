<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# SaliStudy 部署与维护

[主站](https://salistudy.com/) · [公开版本](https://salistudy.com/api/public/app-version) · [账号与邮件](account-release.md) · [密码重置](password-reset.md) · [工程规则](../../../AGENTS.md)

## 用户入口

| 地址 | 预期行为 |
| --- | --- |
| [salistudy.com](https://salistudy.com/) | 主入口，首次登录使用原账号。[UNNC 工具箱](https://salistudy.com/hub) 允许匿名访问。 |
| [unncstudy.online](https://unncstudy.online/) | 旧主站直接访问，保留原标签、会话和旧书签。 |
| [an.unncstudy.online](https://an.unncstudy.online/) | 保留原有入口和规则。此域上的文件路径仍按原站登录规则处理。 |
| [新域文件入口](https://salistudy.com/public/inscpvp/) 和 [原域文件入口](https://unncstudy.online/public/inscpvp/) | 两个根域使用同一独立文件 Worker 和文件桶。管理旧文件须回到上传时的浏览器和域名。 |

两个旧入口均不自动跳转至新域。当前仅配置新根域，不新增 `www`、优选域、加速域或其他子域。三站使用相同的账号数据，浏览器的 `__Host-` 会话 Cookie、CSRF、草稿及设备标识按来源隔离。不要跨站转发 Cookie、认证头或写请求。原标签页的上传与保存先核对原操作回执，避免重复写入。

文件路由在两个根域均覆盖 HTTPS 精确路径 `/public/inscpvp` 和嵌套路径 `/public/inscpvp/*`。新域裸路径带查询参数时，若由主站收到 GET 或 HEAD，会在同一域名补上尾斜杠并保留查询串。对外分享优先使用带尾斜杠的入口。文件上传与验证客户端会拒绝重定向，删除还依赖同源检查和原设备。

## 配置归属

| 位置 | 维护内容 |
| --- | --- |
| [站点常量](../lib/study-sites.mjs) | 主域、两个旧入口、公开版本地址及允许的发件地址。实际发件人由生产绑定指定。 |
| [生产设置](../data/cloud-settings.json) 和 [字段示例](../data/cloud-settings.example.json) | `domain` 为 `salistudy.com`，`legacy_domain` 为 `unncstudy.online`。`database_id` 引用原 D1。示例使用 `null` 防止误发布，不覆盖生产设置。 |
| [Vite 构建](../vite.config.ts) 和 [完整配置生成器](../scripts/patch-production-config.mjs) | 主站完整配置保留两个根域的 Custom Domain 和旧区 `unncstudy.online` 上的 Worker Route `an.unncstudy.online/*`。该路由继续交给原主 Worker 处理，不创建子域或跳转。 |
| [普通发布](../scripts/deploy-quick.mjs) 和 [版本上传](../scripts/release-retained-upload.mjs) | 保留现有绑定、私有资产与 Worker 前置鉴权。选择版本不会挂载域名、覆盖路由、部署文件 Worker 或重建调度。 |
| [独立文件配置](../../inscpvp/wrangler.json) | 文件 Worker、`FILES` 桶及 HTTPS 路由独立维护。主站发布不需要再次部署文件服务。 |

### 哪些名称继续保留

- `provestx/unnc-year1` 是 GitHub 仓库，`unnc-workbench` 是私有 npm 包标识。克隆、锁文件、脚本和工作流继续使用原值。网站与邮件显示 SaliStudy，UNNC 指学校。AutoSali 和 ProvMO 保留各自名称。
- 主 Worker `unncstudy-workbench` 使用 `DB` 对应的 `unncstudy-personal`。`MATERIAL_ORIGINALS` 和 `MATERIAL_CLEAN` 继续分别绑定 `unncstudy-private-originals`、`unncstudy-private-clean`。原件与处理结果留在原账户及存储中，改名不复制数据。
- `ROUTINE_FIRE` 和 `RoutineFire` 是现有 Durable Object 绑定及类名，按需唤醒后台任务。主站和文件 Worker 当前均无 Cron，未使用 Cloudflare Queues。主站完整配置固定生成 `triggers.crons: []`，不会从旧文件恢复历史定时任务或每分钟轮询。保留原命名空间、`UNNC_*` 发布变量和版本注释。
- 文件 Worker `unncstudy-inscpvp` 的 `FILES` 使用同名 R2 桶。`inscpvp-device` 仅在原站浏览器中使用，不放进链接或日志。
- 模型沿用 `MODEL_PROVIDER=deepseek`。`EMAIL` 允许的发件地址和 `EMAIL_FROM` 都保持 `noreply@unncstudy.online`，`EMAIL_VERIFICATION_ENABLED` 沿用生产设置。根域可访问不代表新发件身份已获验证。不要用历史邮件发布模式改变模型或验证状态。原有密钥通过安全配置继承，仓库和日志中不填写密钥值。

主站完整配置的路由清单仅包含两个自定义域名和一条旧路由。生成器遇到队列生产者或消费者时会停止写入。文件服务的两组路径由独立 Worker 管理。新域的线上路由限定 HTTPS，旧域线上路由保留原有协议范围。主站常规发版不重写这些路由，也不执行 Cron 同步。

### 已停用的直部署

`npm run publish-cloud -- --code-only --yes` 在读取快照、构建、获取租约和执行迁移前退出。即使设置 `UNNC_APPROVE_1_0_BINDINGS=true` 也不能启用直部署。普通代码发布使用下方的 `Publish site` 或 `npm run deploy:quick`，两者选一。

不要将 `dist/server/wrangler.json` 直接用于生产部署。原始构建缺少邮件、两个资料桶、三个大文件容器、浏览器和版本元数据绑定，历史参数只能补齐两个资料桶。构建中只有 `v1-routine-fire` 迁移，线上已到 `v4-large-image`。Wrangler 离线检查通过不能证明这些绑定和迁移与现网一致。

## 发布与检查

在 `90-System/workbench/` 中使用锁定依赖执行定向检查。以下命令不会启动发布或向站点提交表单。

```sh
npm run test:release-docs
node --test tests/study-sites.mjs tests/deploy-quick.mjs
node scripts/verify-study-origins.mjs
```

1. **核对范围。** 只有说明或非运行元数据变化时，合并即完成。普通代码发版前核对受审文件树、`main`、线上版本和已有运行。普通发布会检查并尝试应用 [D1 迁移](../drizzle/migrations/)，如有待执行项，先按工程规则核对授权。
2. **发布一次。** 在 [Publish site](https://github.com/provestx/unnc-year1/actions/workflows/publish-site.yml) 选择 `main`、`release_kind=code`，保持 `prepare_range_browser=false`。工作流使用 Node.js 24、`npm run install:ci` 和 `npm run deploy:quick`。如已通过工作流发布，不再从终端重复执行。
3. **确认版本。** 三站的首页与 `/api/public/app-version` 均应直接返回 200。对照首页及接口的 `X-Workbench-Commit`、接口 `commit` 和实际发布 SHA。命令行单独执行时只检查三站一致，仍需核对预期提交。文档合并后 `main` 可能比线上提交更新。
4. **确认业务。** 匿名打开工具箱，核对 `/auth/me` 和 `/api/local/v2/me` 返回 401。检查根域的文件入口及带重复参数的链接。生产登录、真实邮件投递、上传、删除和付费 AI 调用须在相应授权下另行验收。
5. **异常处理。** 记录故障入口、时间、HTTP 状态与版本，核对 Cloudflare 当前流量和 GitHub 发布结果。D1 站点维护设置与发布变量分开核实。遇到超时或回执不明时先查实际状态，保护原数据和已确认写入，不自动切换维护、重复发布或回滚。异常恢复按[工程规则](../../../AGENTS.md#发布与验收)处理。

历史发布记录中的 UNNCStudy、旧入口及当时的授权原样保留。独立学习备用、历史验证工作流与紧急恢复均不属于普通网站发布步骤。
