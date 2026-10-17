<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 学习校验的静态诊断

基线为已发布main `45c01900d20fe4ccc09c1b65ab2896a4b014fe56`。真实已有日志查询39047041012只有`business / UNSAFE_OUTPUT / reason none`；三秒窗口、Worker及grade路由恰1条未采样命中，没有UUID日志关联。固定两POST授权已用完，不扩窗或重跑。完整job日志读取被自动审批拒绝，改读已授权脱敏artifact；SHA仅依据run metadata。原始响应未保存，不能推断旧失败的具体字段。

严格学习校验原先所有拒绝直接构造LearningError，未登记私有WeakMap；这是确定的诊断缺口。提示已明确verdict/errorKind配对、ID保留与来源引用复制，本次不猜改提示、不改变输出schema或放宽校验。

新增静态grade_*理由、固定schemaPath/issue白名单，错误仍为LearningError(UNSAFE_OUTPUT,422)。未知path/issue归other，数字索引统一[]；不读取错误message或记录用户文本、ID、hash、实际值、计数或正则命中内容。已有modelOutputDiagnostic合同保留，普通错误自报reason等字段不获信。

响应校验失败时，仅把可信WeakMap元数据与既有ValidationStage显式挑选到execution JSON的可选failureDiagnostic。没有元数据就保持缺省；不修改状态、回执、账务、ACK顺序或旧记录，不赋予任何权限。后续新操作可用固定只读SELECT读取安全原因，无需再申请Cloudflare日志POST。

本地实测：

- 新learning-validation-diagnostics、既有model-output-diagnostics与stage3学习安全/模型/服务合计160/160通过；逐拒绝分支、未知字段、索引归一、元数据伪造和敏感哨兵不泄漏有断言。日志`/tmp/unnc-learning-validation-pure.log`。
- 受影响guided与实际configured→reported回归14/14通过，含本地Worker/D1；日志`/tmp/unnc-learning-validation-native.log`。
- 新model-failure-diagnostic-persistence的SQLite及本地Worker/D1八项全部通过：business/envelope/outerJSON/伪造错误；重建executor读取带字段与旧缺字段记录、不重新发送；结算、未知预占、原作答与日志隔离保留。日志`/tmp/unnc-model-failure-diagnostic-persistence.log`。
- TypeScript、五个产品/测试文件的ESLint/Prettier和本地框架构建均通过；日志`/tmp/unnc-learning-validation-final-{typescript,lint,format,build}.log`。交叉只读审查未发现阻断。

以上是本地相关验证，不是新一次真实AI成功。历史UNKNOWN不重发、不退额、不回填诊断；后续新合成验收仍须按已有授权及真实结果判断。

按约800净增拆为静态理由PR110与执行记录依赖PR；PR110已合入main `2e91ae4861b2c9484b91b7a673e642fc5f678ad6`，本分支整合该main以包含已发布PR109核对悬浮窗。原核对窗真实provestx点击/关闭/Escape/重开已验收，真实资料正文不入库。此整合尚未发布；仅最终精确来源树可发布，静态理由依赖不单独部署。

最终依赖PR实际为112：登记该精确来源，保留main/branch/tree失配拒绝。合入核对窗后的实际组合再次串行执行guided/configured14＋持久化8＋promotion16，38/38通过；日志`/tmp/unnc-learning-diagnostic-release-integration.log`。最终TypeScript、相关ESLint/Prettier、构建均通过，日志`/tmp/unnc-learning-diagnostic-release-{typescript,lint,format,build}.log`。原纯校验160对应的lib文件保持相同；不把复用结果称为新CI。此次仍无新真实AI。

随后PR111已由另一发布线程合入并发布main `f19199dffce3f01ae431203ee6321b5364bae5e4`。本候选再合入该main，来源表同时保留PR111与112。交叉审查发现旧恢复工作台checkTask新增的提前completed/webChecked会在确认前显示“网站已保存”，其整对象rollback还可在晚到失败时覆盖刷新得到的新版行；因此最小撤去这两块，保留匹配回执后更新及非阻塞后台刷新。原生provest/provestx任务路径未改，核对悬浮窗不改；用户取消的掌握检测还原不实施。

此最终整合本地实测：模型/guided/configured/持久化/来源38/38（`/tmp/unnc-learning-final-integration.log`）、legacy确认边界5/5、核对窗4/4（1280/390/320、GET9/写入0/外部0/页面错误0）；TypeScript、定向ESLint、Prettier和build通过（`/tmp/unnc-learning-final-{typescript,lint,format,build}.log`）。本地首次启动因沙箱端口和缺省Playwright缓存路径受限，已用获准本地端口与已安装Chrome重跑通过，不称为CI失败或线上证据。真实AI仍待本候选发布后用新操作验收。
