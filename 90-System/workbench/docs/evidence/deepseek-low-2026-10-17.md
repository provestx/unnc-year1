<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# DeepSeek low 推理设置

- 基线：`24ee22e4bc334621da81209e3bd8789c14db02b5`；本次仅按用户明确要求设置网站模型，不更改对话模型或其他提速逻辑。
- 官方依据：[Thinking Mode](https://api-docs.deepseek.com/guides/thinking_mode/) 明确 Chat Completions 的开关为 `thinking.type`，强度为 `reasoning_effort`，支持 low/high/max；[Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/) 明确 `deepseek-flash` 对应 V4.1-Flash。
- 原网站所有请求显式 `thinking.type=disabled`，不存在已配置 high。本次统一改为 `enabled + reasoning_effort=low`，不能据此保证比关闭推理更快；耗时需新样本实际核对。
- 四处实际请求构造同步修改；严格生产 schema 在读取凭据和发包前拒绝缺省、high/max、disabled 及额外字段。未改模型、host、凭据、token/字节限制或预算。
- 只允许有界字符串 `reasoning_content`（128000 字符与 UTF-8 字节），仅最终 `content` 进入业务。原外层 256KB、最终 48K、内层 JSON 128KB、重复键、stop、工具及业务校验保留。
- 新成功 capture 的 `requestParameters` 只记录实际已绑定请求正文的 model/thinking/effort，供 SELECT 结构验证；不增加执行或结算权限。旧 capture 可缺字段，absent/null/empty reasoning 保持兼容。
- 费用与最大 8192 输出 token 的核对仍使用包含 reasoning 的 completionTokens；缺失费用保持未知，未知任务不重发或自动退额。

## 本地验证

- 请求与兼容调用十套首轮 387 项中 385 通过。两处旧夹具仍依赖已停用后台 process/reconcile，在已发布基线原样重跑相同 32 项也复现相同两处失败；仅将这些夹具更新为前台 parse → 服务端 queued operation，保留后台/GET 不发送、一次调用、计费和账号隔离断言。
- 修正后相关 bootstrap 25/25、runtime 配置 7/7 分批通过；其余 355 项此前通过。未将首轮红例算为通过，也不称最终单次完整 387 项重跑。
- 原生 workerd outbound 实际解码请求并断言 enabled/low；生产负例验证 missing/high/max/disabled/额外字段发送前拒绝。
- 响应边界 24/24；执行与实际参数 capture、旧 capture 重放兼容 14/14；发布固定来源保护 27/27 通过。全部本地定向验证，不是完整 CI。
- 空资料构建、tsc、ESLint、Prettier、diff 检查通过。请求交付矩阵 `/tmp/unnc-low-request-delivery.json`；根执行日志 `/tmp/unnc-low-execution-tests.log`、`/tmp/unnc-low-release-tests.log`、`/tmp/unnc-low-build.log`。
- GitHub CI 按用户授权跳过；真实新无个人信息样本的参数、生效结果、耗时、调用次数和费用在发布后另行记录。此文件不把本地替身当真实 AI 验收。

## 发布与边界

- PR68 固定来源，合并后 main/head 同树再走既有 workflow；完整 Time Travel/export、私有资产 retain、study 租约、完整维护设置与线上版本回读保留。
- 不迁移、清理或修正历史数据，不重试旧未知任务，不修改全站日/月预算，不更改 UI。生产失败停止报告，不自动重试或回滚。
