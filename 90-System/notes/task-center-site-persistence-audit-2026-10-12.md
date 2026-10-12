<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 任务中心网站持久化修复：审计与接续说明

状态：网站任务持久化修复及合成验证已完成；未合并或部署。最初的截图下载受代理 403 阻塞；父线程已实际识图并提供准确文字证据，随后明确解除本环境截图下载前置条件，未再尝试该下载。

- 授权：修复现有任务页并以合成数据测试、保存可恢复成果；不合并、不部署。统一上传、AI 分类、新后台仍仅供审阅。
- 基线：`5160ed7d9fd22d496c1b64164247ddafa09916df`（远端 main）。
- 独立分支：`codex/task-center-site-persistence`。
- 截图：Library `libfile_050afadadeec8191a18d7ac21551a11b`；返回文件 ID `file_00000000ea5081f5ac3db9b7e03c4958`，文件名 `image(20261012-091543).png`，136605 bytes，元数据尺寸 1734×438。
- 当前环境使用最新 Library 技能与其 materialize helper；重取下载信息、常规/扩展网络权限重试均未下载成功。HEAD 诊断为 `Tunnel connection failed: 403 Forbidden`。没有自动审批拒绝，失败发生在下载代理。
- 当前工具无对话重命名能力。

## 已验证根因

`cloud/handler.ts` 的 `/api/local/tasks/operations` 调用 `queueTask` 并返回 HTTP 202，只有 D1 操作排队，尚未产生最终任务状态。`cloud/tasks.ts:queueTask` 要求已有任务具备 Notion 回读版本，旧 snapshot 缺版本会被拒绝；重新打开还会被旧 `task_checks` 待同步记录阻止。`lib/tasks.mjs:taskView` 保留 Notion 缓存的 completed，操作目标单独显示 desiredCompleted；确认依赖 Notion 回读。

`app/tasks-view.tsx` 仍自动调用 `/tasks/pull`，提交后调用 `/tasks/sync`，课程选项依赖 Notion relation ID，内嵌正文弹窗调用 `/tasks/body`。因此不能只删警告或把排队状态改成“已保存”。

一致修复还应覆盖：

- `app/page.tsx:checkTask`：首页先 optimistic 更新 webChecked，再走 operations/sync，旧任务回退到 check；TaskRow 仍显示待同步 Notion。
- `app/workbench-views.tsx:SyncView`：仍有 notion-refresh 调用、Notion 队列和确认规则。
- `app/courses-view.tsx`：课程任务归属说明与筛选依赖 relation。
- `cloud/handler.ts` 的数据叠加与任务详情：网站任务状态不能再被旧 Notion 缓存覆盖；admin 详情的 ensureAdminTaskContent 仍可能外读 Notion，需移除网页按需调用。

`cloud/task-details.ts` 已支持只读、按账号读取 account_task_content；可保留已有正文与来源链接，不必外读 Notion。

## 已核实权限

可信服务端身份 admin 才能持久写入；可信 admin 内容键为 `legacy:admin`。普通 user 的所有 mutation 在 `cloud/accounts.ts:userRequest` 返回 403，只读其 user_workbench_snapshots/user_files/account_task_content；preview 只在页面内存体验，不能写库。不能从 provest/destiny 用户名推定角色，也不顺带开放普通账号权限。若父线程要求普通账号也新增持久化，须另报具体权限方案。

## 初次审计提出的最小方案

可复用已存在的 workbench_snapshot 表，独立 `site-tasks:legacy:admin` 行保存网站任务，独立 `site-task-op:legacy:admin:<UUID>` 行保存幂等回执；不覆盖 personal 原快照，不修改旧队列表或真实账号数据。实施前需核对既有发布和备份检查对新增行的兼容性；不改另一发布分支的脚本或工作流。

首次写入从已存在的 D1 快照和缓存兼容读取任务，保留稳定 ID、来源、旧正文与课程；为无版本旧任务生成网站版本，不外读 Notion。网站状态优先于旧缓存。旧 pending 操作与 task_checks 保留为历史意图，不能自动认定完成或丢弃旧新建草稿。

保存用一个 D1 batch 原子完成 CAS 状态更新与条件回执插入；必须检查真实成功及回读匹配回执才返回 saved。相同 UUID、相同请求重放返回原回执；相同 UUID、不同内容拒绝；版本过期返回 409、不覆盖新状态。整行 CAS 可能让不同任务的并发编辑产生可恢复冲突；若改用新表，必须说明迁移与恢复边界，不执行破坏性迁移。

页面新增、编辑、完成、重开均走该网站持久化路径，保存失败保留表单，响应丢失以同一 UUID 重试；不能只写浏览器状态或把 202 队列响应显示为成功。来源链接保留追溯用途。本地到 Notion 的现有流程不改，不恢复本地自动写网站。

## 合成测试清单

1. D1 保存/事务失败：错误如实返回、回滚完整；页面无成功状态，编辑器保留输入。
2. 新建、编辑、重新 GET、浏览器刷新、重新登录：结果来自实际持久化。
3. 同 UUID 重试、并发重复：只保存一次；不同内容复用 UUID 返回冲突。
4. 两个合成账号、伪造 owner/role、preview：跨账号读取与写入拒绝，普通账号现有权限不放宽。
5. 完成、重开、刷新：保持最新状态；旧完成请求不能覆盖后续重开。
6. 旧 snapshot、cache、task_checks、pending operations：保留内容、来源与历史意图，无假确认。
7. 浏览器拦截网络：任务页、首页 CRUD 不触发 pull/sync/check/body/notion-refresh 或外部 Notion。

旧 `tests/tasks-and-archives.mjs` 的 Notion 回读测试可保留为旧后台兼容测试；网站持久化另建测试，不改测试去认可排队等于保存。

## 初次审计验证与后续结果

首次只读审计时尚未修改代码，没有真实账号/Notion/D1 写入，没有合并或部署。审计定位完整调用链。首次尝试运行 `node --test tests/task-details.mjs tests/tasks-and-archives.mjs` 被现有 node_modules 与基线不一致阻塞（无法解析 @noble/hashes），尚未执行到测试断言。首次 npm ci 的默认缓存目录不可写，改用 /tmp 下缓存后成功安装 792 个包，未改 package.json 或 lockfile。

随后同一测试命令通过：51 tests、51 pass、0 fail，耗时 23.65 秒。测试使用既有合成账号、SQLite/D1 适配器及模拟 Notion 响应；没有真实 Notion 请求。这是基线回归证据，包含“confirmation requires Notion reread”的旧行为断言，不是网站持久化修复验收。完整输出在本环境 `/tmp/unnc-task-baseline-tests.log`。`git diff --check` 通过。

接续结果：网站保存使用独立状态与幂等回执，首页和任务中心共用完整回执校验；旧数据、来源及禁写权限保留。存储范围由服务端明确传入，当前 admin 使用兼容适配，新任务稳定 ID 不依赖 Notion。持久化补测 20/20、浏览器 32 项、类型、lint（无错误）、格式与构建检查通过；全量 Node 的 457 项结果中仅文档一项需修正，随后文档 3/3 补测通过，新增作用域 2 项由上述持久化补测覆盖。未变化检查复用。没有真实数据写入、结构迁移、权限扩展、生产合并或部署。
