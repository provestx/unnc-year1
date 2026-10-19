<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 云端整合交接 · 2026-10-19

仓库 `provestx/unnc-year1`，基线 main `b1fe724991e26e4b133b144542d5557f4daba7e5`；统一分支 `codex/materials-responsive-actions-20261019`，PR150。开发、构建、Chromium 与 GitHub 操作均在云端执行，没有使用 Mac 或复制会话凭据。

- 已合入资料列表分支 `b085e52c8f8d5cf45cade8490251b04bbc55f530` 与独立报告 PR149 `ef17cd34ca2f518da24a2a65abf0ff9e16edb2d6`。每页 10 条、底部数字分页、资料操作卡、按资料过滤、报告返回路径保留。
- 用户明确的“历史上传记录”浏览界面移除，原数据保留。资料页继续提供占用名额、待核对、继续处理和确认归档入口。UNKNOWN 或执行中不冒充归档，不自动删除旧记录。
- 旧手动上传的继续处理使用 `/intake/enqueue` 原子保存幂等操作及当前课程/授权同意，再唤醒现有持久后台调度器；页面不承担后续模型请求。响应不确定时按账号与 intake 在 sessionStorage 单独保留原操作，24 小时/20 项上限，用户明确点击才核对，不自动重放；不放入确认结果缓存。已有草稿、UNKNOWN、执行中和已有自动队列不能借此重发。
- 确认结果缓存按账号隔离，30 分钟 TTL，最多 20 项，单项 UTF-8 64 KiB、合计 512 KiB；存储关闭或超限时退回正常读取。凭据字段拒绝持久化。任务/课程外壳不存问题、作答、会话正文或凭据；报告 DTO 不存来源正文。登出/身份失效清理缓存与待核对操作。缓存不能授予写权限或宣称未确认操作成功。
- 已加载的课程、资料、报告、追问查询保留内容及位置，确认变更后按依赖静默 GET；同键读取合并。查询版本阻止写前/登出/删除前的迟到读取重新填入缓存。删除关联数据会清除设备与页面缓存；权限撤销的报告也清除缓存。GET 失败保留原内容并提示，不能自动重发写入或 AI。
- 追问按题目、作答、反馈、继续四步呈现；本人草稿按账号和 session 保留并有边界，保存确认后才清除。任务操作立即显示待确认状态，匹配回执后才显示完成；失败保留输入并可核对同一操作。

## 实际验证范围

全部为合成材料/隔离存储，无真实 AI、无生产账号数据改写。

- 真实 React/Chromium：资料组件 8 项；完整 Workbench 4 项（含 user/owner、320/390/1280、数字分页与切页返回）；追问 12 项及导航；独立报告 320/390/1280、21 次 GET/0 写入；任务 8 组（实际隔离 Worker/D1）；待核对/名额列表；旧资料受理响应丢失后同操作核对、关闭浏览器再由后台继续并归档。
- Node：缓存隔离、TTL、UTF-8 容量、GET 合并、失败保留、删除/登出竞态；原生 SQLite/D1 后台继续、幂等与 UNKNOWN/草稿/课程拒绝；实际配置模型 HTTP 合同；路由选择器及固定来源发布边界。
- 新鲜 Worker 构建及隔离 shell HTTP GET/HEAD、匿名登录边界已验证。TypeScript、格式及 lint 检查；lint 有既有 warning，无 error。
- PR149 的真实 CI 失败及本地整合夹具修复见 [CI 经验记录](ci-lessons.md)。最终 PR150 的精确 HEAD、关联检查 run、通过数量和合并 SHA 必须由 GitHub 回读；旧通过数不可替代新 HEAD。
- 额外运行的旧 `task-details.mjs` 在首个 `.account-today .task-row` 选择器停止，截图显示实际三条任务已经呈现为新界面；该旧测试未通过，不能计为详情全覆盖。当前任务保存/完成等由 `site-tasks.mjs` 8 组真实 Worker 检查验证，不据此宣称全站回归。

## 发布与真实用户验收

本地构建或合并不等于上线。保留维护状态；发布沿现有 `publish-site.yml`，branch `main`、`unvalidated_timeout_ui=true`、`unvalidated_draft409=false`、`ai_smoke=false`。当前没有可调用的 workflow dispatch 动作，不复制凭据或绕过旧拒绝；发布需沿已有获准入口执行并回读实际部署。

provestx 用户原件验收仍单独待办，不能用合成测试或 provest 的成功代替。原 PNG intake `189a011e-b486-476d-a70f-c454da53e9a2` 仍需只读核对，不重放、取消或删除；原 PDF intake `87cf4eef-2aa6-4ccf-90a5-a97e4f9a3198` 不重新上传。原件不提交仓库。此前 ACTIVE_INTAKES 生产 SQL 拒绝保持，不换路读取。10 月 19 日 16:00 UTC 后不沿用当天真实 AI 授权；本批无真实 AI 调用。

截图：[资料操作卡](../tests/evidence/material-library-list/full-workbench/course-material-card-390.png)、[数字分页](../tests/evidence/material-library-list/full-workbench/numeric-pagination-workbench-390.png)、[报告](evidence/grading-report-20261019/report-390.png)。追问实际截图另位于云端 `/tmp/unnc-followup-ui-evidence-integrated/`，未冒称已保存到 Library。
