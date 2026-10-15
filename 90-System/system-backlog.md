# 系统待办

系统开发与调试事项，类型括号标明状态，ID 不改号、不复用。

| ID | 事项 | 类型 | 截止 | 下一步 | 详情 |
|---|---|---|---|---|---|
| S-001 | Moodle → 本地 → Notion 第一阶段 | 系统（暂缓） | 2026-10-11 | 2026-10-11 复查：根据第一周手动资料形式（PDF / PPT / 网页）决定是否继续及实施范围 | [详情](notes/pending-details.md#S-001) |
| S-010 | CCRT 首节课后建目录与 Notion 课程页 | 系统（待触发） | 无 | 2026-10-09 首节课后收到资料或用户提起时，建 `10-Semester-1/CCRT/`（蓝色标签）并按 OCSA 页结构建 Notion 课程页；建好后给 T-087至T-096 补课程关联 | [详情](notes/pending-details.md#S-010) |
| S-012 | AI 使用责任规则（考核分级、使用记录、声明提醒、校级政策与审计） | 系统（想法） | 无 | 待集中优化 | [详情](notes/pending-details.md#S-012) |
| S-013 | 去 AI 写作味规则（生成文字与 Notion 写入按 ASD-STE100 原则） | 系统（想法） | 无 | 待集中优化 | [详情](notes/pending-details.md#S-013) |
| S-015 | Notion“⏰ 7 天内截止”视图改为“未来 6 天” | 系统（待用户） | 无 | 用户在今天页该视图“筛选”里把截止日期“未来7天”改为“未来6天”；可选：逾期视图把日期条件改为相对“早于明天”，之后AI启动不再改日期 | [详情](notes/pending-details.md#S-015) |
| S-016 | 整个项目迁到云端（GitHub 私有仓库＋Claude Code 网页版＋每日定时启动检查＋自动发布网站） | 系统（待验收） | 2026-10-10 | 第1–3步完成，云端网页批改入账已接通，旧工作台目录已移入废纸篓；2026-10-10 验收首次 07:30 定时运行后关闭 | [详情](notes/pending-details.md#S-016) |
| S-017 | 工作台“今天”页弱项面板（读各课程 mistakes.md，列累计错误最多、优先级最高的 5 个知识点） | 系统（想法） | 无 | 留后续 Gemini 包；S-018 已按用户本次确认并入 S-029 | [详情](notes/pending-details.md#S-017) |
| S-018 | 工作台页脚版本号从 CHANGELOG 读取 | 系统（待确认发布） | 无 | 已随 S-029 实现并实测显示 v0.3.8，待用户确认预览后合并 | [详情](notes/pending-details.md#S-018) |
| S-019 | 工作台登录安全：密码摘要改 PBKDF2，加“退出所有设备” | 系统（想法） | 无 | 用户同意（10-09）：单独打 Gemini 交接包，审查时重点核对登录，防止锁在门外 | [详情](notes/pending-details.md#S-019) |
| S-021 | 迁移后审计扫描范围与旧工作台路径整理 | 系统（想法） | 无 | 待集中优化 | [详情](notes/pending-details.md#S-021) |
| S-022 | 网页云端同步／立即入账与22:30同步任务 | 系统（待验收） | 无 | v0.4.2已发布（按钮403地区拦截改经美国转发）；点“云端同步”验收，再验首次真实入账及22:30定时同步 | [详情](notes/pending-details.md#S-022) · [交接](notes/codex-sync-2026-10-09-manual-import.md) |
| S-023 | Codex云端学习备用 | 系统（待配置） | 无 | 后台已合并、默认关闭；用户配置独立API／Notion／日历凭据后验收，保持原网页入口 | [详情](notes/pending-details.md#S-023) |
| S-024 | 云端租约脚本经代理连接失败 | 系统（想法） | 无 | 待集中优化：lease.mjs在云端需加 NODE_USE_ENV_PROXY=1（及代理CA）才能连Cloudflare；考虑写入脚本或routine说明 | [详情](notes/pending-details.md#S-024) |
| S-025 | 网页批改降本（只发评分要点、一轮合并调用、降低思考档位、“不会”不单独调用） | 系统（想法） | 无 | 待集中优化：改前先记录现有轮次 token 用量，改后对比；评分要点依赖 S-026 | [详情](notes/pending-details.md#S-025) |
| S-026 | 课程层整理试点脚本（CALC Week03 对照现有 revision，测质量与成本） | 系统（想法） | 无 | 待集中优化：需用户开 Anthropic API 账号或先用 DeepSeek 密钥；只出对照报告，不改正式记录 | [详情](notes/pending-details.md#S-026) |
| S-027 | 学习服务产品化路线（A 模板／B 同学内测版／C 付费个人版；R2 去重、多用户、定价） | 系统（想法） | 无 | 待集中优化：S-026 试点结果出来后再决定是否做 B | [详情](notes/pending-details.md#S-027) |
| S-028 | 工作台待办日程模块：AI 输入栏输入要点，自动整理成任务／日程显示在页面 | 系统（想法） | 无 | 待集中优化：先确认网站能否作为任务录入入口（现规则：工作台不是正式记录来源，任务以 Notion 作业表为准） | [详情](notes/pending-details.md#S-028) |
| S-029 | 工作台回忆练习双入口：掌握检测／精细小问追问 | 系统（待确认发布） | 无 | Gemini 交回后按用户要求由 Codex 修复；14 组回归、类型检查、云端构建与手机／桌面实测通过，待确认预览后合并 | [详情](notes/pending-details.md#S-029) · [交接](notes/gemini-handoff-recall-modes-2026-10-09.md) |
| S-030 | 预览账号与仅 admin 网页答题结果可上云 | 系统（待用户配置） | 无 | v0.3.9 已发布（main f969c4f，Actions 成功）；用户在 Cloudflare 为 unncstudy-workbench 添加 Secret `PREVIEW_PASSWORD_HASH`（预览密码的 SHA-256）后 preview 才能登录；之后在能访问 unncstudy.online 的环境做线上 preview／admin 实测 | [详情](notes/pending-details.md#S-030) · [交接](notes/gemini-addendum-preview-account-2026-10-09.md) |
| S-031 | 贡献者系统：首个提交某份课件的人在该课件主页署名，并获赠 3 天体验卡 | 系统（想法） | 无 | 远期（用户 10-10 明确是未来的事）：集中优化时不处理，S-027 B／C 版上线后再议；依赖 S-027 B 版（个人账号、课件上传）和付费层；采纳前需用户明确放宽 AGENTS.md 工具与资料分工第 10 条（只放开课件上传），并定“首个”判定、审核、署名、体验卡规则 | [详情](notes/pending-details.md#S-031) |
| S-032 | 闲聊或提到“这个项目”时先读日志再回答（Claude／Codex 共用规则） | 系统（想法） | 无 | 待集中优化：在 AGENTS.md 加一条：用户提到“这个项目”或聊近况时，先读当天日志和 backlog 再回答 | [详情](notes/pending-details.md#S-032) |
| S-033 | 产品化时突出“正在更新中”，让用户保持热情 | 系统（想法） | 无 | 远期：集中优化时不处理，S-027 B／C 版上线后再议 | [详情](notes/pending-details.md#S-033) |
| S-035 | 本机网页批改拉取与共享租约受阻 | 系统（同步阻塞） | 无 | 10-13认证重试仍失败；下次启动恢复D1连接，取得有效租约后才入账 | [详情](notes/pending-details.md#S-035) |
| S-036 | 来源索引表格分隔与历史结束日志的审计兼容 | 系统（想法） | 无 | 待集中优化：修复来源标题竖线分列，兼容“本时段状态：已结束”日志写法 | [详情](notes/pending-details.md#S-036) |
| S-037 | 1.1 管理平台只读使用量汇总（只看数量） | 系统（想法） | 无 | 1.0 上线（S7）后随 1.1 集中处理；先出方案再实现 | [详情](notes/pending-details.md#S-037) |
