<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 旧掌握度模块退役：代码交付与验证

本候选在独立 Linux 云端环境完成；没有使用用户 Mac。开始先读根目录 `AGENTS.md`，`git fetch origin main`、`git pull --ff-only origin main`，确认干净基线为 **`5a8b1541804ad77045ea3659dee42a51c83c316e`**。分支：`codex/retire-mastery-20261021`。本工具没有对话重命名接口，已明确说明未能重命名。

用户明确授权一次性删除可恢复的仓库代码；本次直接执行模块移除，不把它缩成隐藏标签。未合并、未部署、未执行生产写入，未对既有或生产数据库运行迁移／purge／DROP，未调用真实付费 AI。文中“通过”仅指本地云端合成验证。

## 移除清单

| 范围 | 原内容 | 本次处理 |
|---|---|---|
| 导航／入口 | 今日、课程操作、资料卡、主导航及面包屑中的“掌握检测” | 删除旧模块命名与模式，普通独立回忆练习使用 `recall`，当前路径 `/practice/recall`；不引入替代指标 |
| 作答组件 | `MasteryAnswerPage.tsx`、`mastery-answer-page.css` | 其中全部为共享作答编辑器、自动保存和题号导航，改名 `RecallAnswerPage.tsx`／`recall-answer-page.css`；旧文件与旧选择器移除，正常作答保留 |
| 指标读取／展示 | `PrivateLearningPanel` 的 mastery state、序列计数、后台读取、错误状态和提示 | 全部移除；保存后的读回与历史刷新保留 |
| 课程／历史／报告 | 课程掌握度汇总条及图例、题目分档／前后对比、云端原判的档位、连续正确与新间隔声明 | 移除展示、文案及专属 CSS；当次判定、漏点、要点、正常分数、反馈原文保留 |
| 领域类型与前端客户端 | `Mastery`、`CommitPlan.mastery`、repository `mastery/masteryBatch`、客户端 schema 和 `.mastery()` | 删除类型、端口、校验及调用；普通 `LearningSession`、批改和历史领域保留 |
| HTTP／配置 | POST `/api/local/v2/learning/mastery`、路由白名单、计时路由匹配 | 从当前契约、分派和客户端移除；不以另一路径继续提供该指标 |
| 服务与数据库投影 | `readMastery`、批改后计算并提交 mastery、repository 表读写／CAS／回读 | 完整移除；新事务只投影答案／反馈／job 与不可变回执，仍在同一事务核验身份、来源与版本 |
| 计算 | `cloud/grader.ts` 的 `schedule`：正确→掌握、部分正确→模糊、错误→未掌握，以及 1/3/7/14/30 天和连续正确推导 | 删除函数、导出、两条调用链和模型输入中的上次档位；不在其它函数中复刻算法 |
| 追问依赖 | 私人追问候选联结 mastery 表；本地／legacy 追问按档位准入、排序和指纹 | 改用已有当次批改证据、可用的小问和通过回执，不作长期能力判断。独立反馈按不可变 `grade.complete` 事件顺序选择；恢复旧练习不能重新激活已被新反馈取代的漏点 |
| 本地适配／快照 | `build/local-workbench.mjs` 读取 tracker 档位、累计课程彩条；`handler` 叠加新档位、间隔 | 停止读取／汇总／计算。现有最近复习与下次日期仅作为历史进度保留，未重新推算 |
| 导出／更正 | `pull-reviews` 的档位、连续正确导出和 JSON；`correctReview` 接受指标／派生日期更正 | 当前导出剔除旧指标，更正白名单不再包含掌握度、连续正确、last、next；判定、实质性错误及下次题干更正保留 |
| 旧数据响应 | 本人快照（含 legacy 账号入口）、历史报告仍可能含旧指标字段 | 只在响应投影的已知 DTO 位置剔除，不改存储原文，不递归改写答案或正常 score；旧存储模式在只读适配层映射为 recall |
| 模拟数据与导入差异 | account-preview／task-export 的假指标、发布差异里比对 mastery | 删除假指标生成与比对；不会用“熟练”等词换皮 |
| 任务 | 旧掌握度独立任务 | 未发现单独 cron／后台掌握度任务；公用 grade 队列、费用结算、历史同步和备份保留，完成批改不再生成 mastery |
| 专属测试／持续检查 | mastery CAS、顺序读取、额外读回、旧后台指标竞态夹具 | 删除只属于已退役模块的测试和失效夹具；混合测试只删指标部分，保留账号隔离、答案、回执、撤回、取消与费用断言。作答浏览器测试更名为 recall，新增退役回归并纳入 browser runner |
| 当前文档 | 网站指南仍宣称会更新旧指标；旧实施记录包含旧接口 | 更新 README、AGENTS 网站规则和 system-guide；规则文件先原样快照。旧实施文档只追加退役说明，历史证据、CHANGELOG、日志和学习记录不改写 |

### 保留项及理由

- **用户数据与生产数据库**：旧 `private_learning_mastery` 表、所有既有行、`private_learning_operations.evidence` 中的旧字段、学习快照、原答、反馈和费用回执保留。没有不可逆数据步骤是退役的前提。
- **迁移／备份结构**：已登记的 `0009-private-learning.sql`、只供本地验证使用的历史 schema proposal、生产备份投影和表清单保留原样。它们用于恢复旧数据库及验证数据未被删除，不是启用掌握度的运行时调用。
- **历史 v1 事务**：数据库约束要求 evidence.version=1，所以新会话事务继续使用 v1 envelope，但不再写 mastery 字段。只读 parser 允许旧字段并忽略它，保留严格的会话、回执和身份验证。旧回执可正常读取，原字节不更改。
- **旧书签**：GET `/practice/mastery` 仅 308 到 `/practice/recall`，保留原查询参数；前端规范化旧模式／历史筛选值，生成的新链接不含旧模块路径。不是一个仍提供指标的别名页面。
- **共享学习功能**：题目、稳定 ID、来源证据、版本、草稿、批改 verdict/errorKind、score、要点、缺漏、历史原文、归档／恢复、学习进度、旧复习日期、账号隔离、预算和审计均保留。补练仍需要对当前小问纠错，而非被视为独立能力提升。
- **本地独立学习记录**：Git 课程 tracker、Notion 摘要以及本地人工学习流程不同于网站代码模块；不因词匹配删除课程资料、用户原答或其历史字段。网站导出不再要求据新批改重建旧档位。原有学习材料中的“掌握”自然用语不作词汇清洗。
- **历史文档与示例**：`Versions/`、日志、既有 evidence、CHANGELOG、旧发布分支出处和原型 HTML 保留。原型 README 标记为旧设计／已退役，不能重新用作当前入口。生产模型提示中“引导纠错不能证明独立掌握”的约束是正常批改边界，保留。

### 残留检索的解释

当前运行代码剩余 `mastery` 词仅限旧书签重定向、存储模式解析、旧字段剔除、旧 v1 evidence 兼容以及备份／迁移历史结构。`app/` 没有 mastery 标识、掌握度文案、指标 state 或网络调用；没有 `schedule` 导出或客户端 `mastery()`。旧表的 SELECT／INSERT／UPDATE 在产品学习服务中不存在；测试仅在可丢弃本地数据库中检查该表保持原样。

## 影响面与风险

普通回忆仍独立作答并查看当次反馈；追问依据来自实际批改证据。旧掌握度表不再承担追问索引，现改为一条本人范围内的 SQL 读取现有会话／不可变回执；已验证同来源多个候选只进行一次候选查询与一次元数据解析，未做生产规模压测，不宣称成本下降。

旧本地复习日期没有被重算；不能承诺以后自动生成新的复习间隔。这是删除旧算法的结果，本次没有拿其它指标填补该空缺。旧客户端需要刷新以使用新契约，不恢复旧掌握度 POST。

父线程架构审计指出：后台每轮只处理最早两条 queued／validated，来源撤回时 validated 的后续答案投影可能持续失败并占据候选。这是静态风险，未证明生产故障。本次去除了掌握度 CAS 造成的一类投影争用，**没有修复队列调度或来源失效阻塞风险**。原来源／身份校验、validated 的持久输出和费用状态、禁止自动重发均保留。新增测试注入 `grade.complete` 冲突，确认 validated 结果／delivery=returned 仍在、答案尚未投影，恢复后只投影一次且模型发送／预占均只有一次。

## 与并行 UI 分支的局部整合建议（未执行整合）

只读抓取并比较 `codex/history-status-20261021` 的 `b3f26ac`；没有 cherry-pick、merge 或整分支覆盖。

| 共享文件 | 应保留与局部处理 |
|---|---|
| `PrivateLearningPanel.tsx` | 保留 UI 分支 `learningHistoryStatusLabels`、卡片状态／控件／时间格式和按钮映射；保留本分支彻底删除 mastery state、异步读取与展示，使用 RecallAnswerPage。UI 新增 `entry.mode === "mastery"` 须改成 `recall`，不能从其整文件还原旧读指标代码 |
| `SavedPracticeDialog.tsx` | 保留 UI 的“针对性补练／回忆作答”和状态区分；仅将它新增的 mastery 模式条件改成 recall；不还原“掌握检测”文案 |
| `domain.ts`、`client.ts` | 保留 UI 新 `LearningHistoryStatus`、summary.status 与状态一致性校验；同时保留本分支删除 Mastery 类型／读取 API 和存储模式兼容解析 |
| `repository.ts`、`service.ts` | UI 仅增加 history snapshot.status 和 summary.status 传递，应用这些小块即可；不能用 UI 分支旧 repository 覆盖本分支无掌握度表读写／新追问查询的版本 |
| `scripts/browser-regression.mjs`、`tests/regression-selectors.mjs` | 本分支增加 recall-completion、recall-question-navigation、retired-mastery-ui 三项；UI 分支另加 learning-history-summary，最终应保留四项并按最终列表核对数量（基线40，两分支合计44），保留旧测试相对顺序 |
| `stage3-learning-client.mjs` 与相关浏览器测试 | 保留 UI 新状态断言和原答／报告行为；保留本分支删除的专属指标测试、recall 模式和新选择器。UI 专属 `learning-records.css`、history-status.ts 等新增文件本分支未导入 |

这张表是后续整合指引，不是合并或部署授权；整合后仍须重测受影响状态契约，不能直接复用两个分支各自的通过数。

## 验证结果与限制

详见 [合成验证证据](evidence/mastery-retirement-20261021/README.md)，其日志与截图只对应本候选工作树，没有生产验收含义。

- 核心 Node 组 **225/225**：回忆、历史、账号历史隔离、草稿、取消／归档、客户端／repository／service、退役专属检查等。
- 扩展真实本地 D1／HTTP 与严格模型输出组 **357/357**：保持答案、费用、来源撤回／ABA 保护及补练语义，模型均合成。正确运行配置下网络测试外部尝试与完成均为0。
- 账号／快照组 **65/65**；额外末轮选择器、规则、导出及退役回归见证据日志。
- 浏览器：独立作答完成、20题导航、批改报告的320／390／1280宽度检查通过；退役检查在390／1280验证课程、回忆、历史无指标文案／汇总条、无旧API请求、无横向溢出；旧书签308且保留psid。均为合成环境。后续追加身份限制后，交互退役复验改用隔离合成 `provest`，服务端角色核实为 `platform_owner`；该结果不作为普通用户隔离证明，之前的合成 admin 证据保留原身份。
- TypeScript、Prettier、构建、diff检查通过；ESLint无 error，现有 warning 单独记录，不写成零警告。
- **保留的基线失败**：`tests/production-runtime.mjs` 的 `Worker maintenance uses the real signed legacy role verifier`，预期200实际503。候选与基线独立检出均为11/12，基线SHA如上。该测试及维护恢复逻辑不在本次修改范围，未放宽断言／权限使其绿灯。
- 未完成全仓／完整 CI 或线上用户验收；一次全仓并发命令未取得结束结果，未计为通过。没有复用并行 UI 分支的124项作为本候选证据。

初轮失败包括旧指标／间隔预期、测试选择器列表位置和合成网络配置，已按实际退役行为修订并复验；没有恢复旧算法以迎合旧断言。`audit-usage` 的“缺用量仍批改”夹具原用“不会”，会走确定性短路而不调用模型；改成普通合成回答以真正覆盖用量缺失，未改产品批改逻辑。

## 独立设计交付

[新掌握度只读构思](mastery-future-design-20261021.md) 分析证据条件、粒度、冷启动、不确定性和三种备选，推荐先人工验证证据卡／时间线。它未实现、未接入、未启用，不能以本次代码删除作为上线依据。
