<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 2026-10-18 审计优化：实现与定向验证

基线 `f7e2cb71a836cb686bb7686dd5525153cbf9545c`（PR116），独立分支 `codex/audit-ux-roundtrips-20261018`。本批只有实现、验证和分支交付授权，生产发布与付费 AI 均未执行。没有数据库迁移、权限、账号、维护、预算或部署配置改动。

## 实现

- mastery 调度、回执核验与冲突诊断使用限定账号的批量读取；CAS、不可变证据核验及原子费用结算保留。多题测试明确要求批量大小 `[2,2]`，禁止逐题读取。
- 新客户端显式请求提交响应内的可信 session，校验账号、来源、session、回执修订或 grade job；旧客户端仍得到原回执格式，旧服务器仍可回退 GET。已经确认回执后只重试读取；整份响应丢失保留同一操作编号。保存和批改仍分开确认，UNKNOWN 不自动重发。
- 练习区区分加载、空记录、读取失败；全题页区分待保存、正在保存、失败、结果待确认、已确认，409 冲突保留输入并只读恢复。未确认保存不解锁批改。完成后“查看本轮反馈”定位、展开并聚焦当前 session，作答期间隐藏评分。
- 资料通过已验证的课程 ID 关联，默认当前课程，保留明确的“全部课程”。未知归属只在全部范围展示，切课隐藏旧详情并保留内存中的待核对操作。新增元数据也使用显式请求头兼容旧客户端。
- 复用已有核对界面，以日期、时间、固定 UTC 偏移选择替代 ISO 文本。材料截止、个人计划、无截止、尚待确认保留；编辑日期后显示依据变化。不完整编辑可保留并参与离开保护，但不能作为正式截止确认。
- 成功上传或续传后，短 RPC 在现有 `ROUTINE_FIRE` 独立实例持久保存 alarm，由 alarm 进入原自动处理入口；分钟 Cron、全局租约、现有并发、预算和 UNKNOWN 检查保留。详见 [上传唤醒证据](upload-wakeup-2026-10-18.md)。

## 已通过的定向检查

以下命令在 `90-System/workbench` 运行。Node v24.19.0，Playwright 1.64.0，Chromium 151.0.7922.173；锁文件 SHA256 为 `69127438131cea2c2888e420469fc51504e4a7ce46db8960ee4f73d62b4057e6`。所有模型与资料均为合成或替身；D1/R2 检查使用一次性本地资源。

| 范围 | 实际结果 | 命令或测试文件 |
| --- | --- | --- |
| 核心服务、客户端、路由、日期辅助 | 120/120，exit 0 | `node --test tests/stage3-learning-client.mjs tests/stage3-learning-repository.mjs tests/stage3-learning-service.mjs tests/stage2-router.mjs tests/learning-background-refresh.mjs tests/material-course-deadline.mjs` |
| 来源竞态、账本、引导补练、容量 | 62/62，exit 0 | `node --test tests/stage7-learning-capacity-http.mjs tests/stage7-learning-capacity.mjs tests/learning-revalidation-integration.mjs tests/learning-reported-failure.mjs tests/stage7-learning-usage-observation.mjs tests/stage8-learning-model-ledger.mjs tests/native-guided-learning.mjs tests/learning-source-snapshot.mjs` |
| 持久唤醒与原 runner | 44/44，exit 0 | `node --test tests/automatic-upload-wakeup.mjs tests/automatic-upload-runner.mjs tests/upload-processing-schedule.mjs` |
| 列表与上传／资料客户端 | 69/69；随后新增元数据兼容 1/1，均 exit 0 | `node --test tests/learning-list-performance.mjs tests/stage2-intake-client.mjs tests/stage4-material-lifecycle-client.mjs`；随后 `node --test --test-name-pattern='material list course metadata' tests/learning-list-performance.mjs` |
| 全题作答页 | 实际 React 脚本 exit 0 | `node tests/browser/mastery-completion.mjs`；包含保存回读失败、丢响应同编号、409、刷新续答、反馈焦点与 390px 布局 |
| 学习导航与精细追问 | 实际 React 脚本 exit 0 | `CHROMIUM_EXECUTABLE=/usr/bin/chromium node tests/browser/learning-navigation-panels.mjs`；含读取失败重试、UNKNOWN、409 只读恢复和 320／390／1280px |
| D1 学习恢复浏览器 | 4/4，exit 0 | `CHROMIUM_EXECUTABLE=/usr/bin/chromium node --test tests/browser/stage6-private-recovery.mjs`；真实本地 D1、认证、来源与 React，含确认回执后仅重试 GET 和迟到历史响应 |
| 上传原有交互 | 原有 20 项通过 | `node --test tests/browser/frontend-intake-usability.mjs` 的原有场景；新增日期场景首次失败后修复并单独重跑，不能将首次整文件运行记为成功 |
| 日期最终重跑 | 2/2，exit 0 | `node --test --test-name-pattern='deadline controls\|unfinished dates' tests/browser/frontend-intake-usability.mjs` |
| 课程筛选与编辑器重挂载 | 3/3，exit 0 | `node --test tests/browser/intake-deadline-editor.mjs tests/browser/material-course-filter.mjs`；含未知归属、误导文件名、切课复位、读取失败与 360px 布局 |
| 类型／格式／构建 | exit 0 | `npm exec tsc -- --noEmit`；`npm run format:check`；空合成 `STUDY_ROOT` 下的 Worker `npm run build` |
| lint | 全仓 0 error、31 条既有 warning；最后改动另经定向 lint | `npm run lint` 与最后修改文件的 ESLint |

原始日志和本批源码／测试 SHA256 在 [证据目录](audit-optimization-2026-10-18/inputs.json)。这是提交前工作区的定向验证，指纹绑定实际输入；构建仅作本地检查，不作为生产发布产物复用。未执行完整仓库 Node／浏览器回归，也没有 CI run。

## 本地失败与修正

- 首次安装因 npm 默认缓存不可写失败；改用已有 `/workspace/.cache/unnc-npm` 后按原锁文件成功安装 792 个包，未改版本或绕过完整性校验。
- 新日期交互捕获不完整日期提示缺失，修正为按日期字段的有效性显示提示；测试回执替身按已选择待办生成匹配 ID，保留客户端的回执校验。
- 旧 D1 恢复浏览器 helper 匹配 PR109 之前的标题，等待超时但实际草稿已返回，并观察到旧 inline 前台／后台识别竞态的 409。本批没有借此重发模型或放宽产品检查。学习恢复测试改为在 React 挂载前通过真实鉴权的本地 intake/confirm API 准备资料，再正常选择资料、校验来源并测试保存；上传界面仍由独立上传交互检查覆盖。中途测试 helper 的额外 reload 使旧 history scope 被取消，已改为挂载前准备，以保留原迟到响应断言。原失败日志随证据保存，均不是 CI 失败。

## 限制与交付边界

- 未合并 save 与 grade 的收费协议；本批只消除可信 mutation 回读后的额外 HTTP GET。并发新修订或旧服务器响应仍会读取 session。
- 上传通知会合并，一次处理仍最多一份；忙碌或通知失败时可能等待下一次 Cron。没有生产性能测量，历史单样本不能支持秒数承诺。实际生产绑定与发布后冒烟留待另行批准发布。
- 时区为明确的固定 UTC 偏移，不自动推断夏令时；界面要求选择截止当天适用偏移。
- `gh auth status` 失败，GitHub API 返回 Forbidden；未替换凭据或绕过拒绝。草稿 PR 创建因此受阻，未宣称 CI 或 PR 已完成。
- 后续五项已授权，按用户要求须在本批分支／草稿 PR 交付后另开批次：可靠恢复摘要、题号导航、真实等待阶段、错题到精细追问上下文、无正文凭据的分段计时。本批没有混入这些实现。
