<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 两项练习修复云端发布 · v0.5.10

用户于 2026-10-11 17:12:11 UTC 明确授权“全部帮我做直到发布”，范围为反复离开确认、完整练习读取卡死与其独立 CI。本次全部在保存的云环境完成，Mac 关闭期间不参与执行。

## 提交与合并

- 主线基线：`46a2644ee9d4d10683554a593f5409080b0150cd`。
- 离开确认修复：`00a54cdc39f820469380f276b7e8ab44754bfdcc`。
- 15 秒总读取上限、恢复与迟到失效：`8ed87d615eef6e9ee09eb2acc093c22dce76e75c`。
- 独立回归 CI：`816860770a2f28ec0dbd94d240f1981316835233`。
- 最终发布准备：`82fb3a3385b477e7375f6f67c0ae32f623f94428`，补 v0.5.10 CHANGELOG/README、注册五类断言逐项脱敏诊断及拒绝/日志测试。
- 合并前再次回读远端 main 与修复分支，main 未变化；以预期旧 SHA 和 `force:false` 快进，保留完整 CI 验证的同一 SHA。未改写已推送历史，未覆盖其他任务。

## 实际验证

| 检查 | 结果 |
| --- | --- |
| 原独立 CI [38158421443](https://github.com/provestx/unnc-year1/actions/runs/38158421443) | 8168607，success，375 Node 测试通过 |
| 最终独立 CI [38159191920](https://github.com/provestx/unnc-year1/actions/runs/38159191920) | 82fb3a3，success；Node 376/376，失败/取消/跳过均 0 |
| 最终 CI 安装/类型/格式/lint/Worker 构建 | 全通过；788 packages，lint 0 错误、5 条既有警告 |
| 最终 CI 浏览器 | 14 脚本，159/159；无 FAIL/SKIP 输出 |
| 云工作区补充验证 | npm 11.9.0 清洁安装退出 0；Node 376/376；类型、格式、lint、差异检查通过 |

14 个浏览器脚本分别为：workbench 20、practice-refresh 10、practice-read-timeout 7、practice-close-confirmation 4、tasks-and-archives 10、navigation 12、navigation-guard 12、practice-delete 9、privacy 4、multiuser-accounts 20、course-history 14、task-details 14、session-revalidation 7、password-reset 16。

12 个脚本 stdout 明示 pageErrors=0；另两个 session-revalidation/password-reset 的零页面错误断言通过。外联为 0 的显式 stdout 证据限于 workbench、practice-refresh、practice-read-timeout、practice-close-confirmation 和 navigation-guard，不扩展为所有脚本都具有同一断言。

独立 CI 只有 contents:read，checkout 不持久化凭据，不引用生产 Secrets、不部署。发布沿用未改动的 publish-site.yml；新增诊断保留注册状态、精确构建、required、minlength=8、无隔离预览五类条件与后续 Cookie 检查，日志仅状态码及布尔值。

## npm 安装脚本警告

CI 实际环境为 Node 24.21.0、npm 11.19.0。npm ci 未传 --ignore-scripts，退出 0；安装后提示六个包的脚本未纳入 allowScripts：四个 esbuild 版本、unrs-resolver 和 workerd。没有改变或放宽任何安装策略。

按精确版本源码，[未匹配策略返回 null](https://github.com/npm/cli/blob/v11.19.0/workspaces/arborist/lib/script-allowed.js#L7)，[只有严格 false 才跳过执行](https://github.com/npm/cli/blob/v11.19.0/workspaces/arborist/lib/arborist/rebuild.js#L202)；[strict 默认 false](https://github.com/npm/cli/blob/v11.19.0/workspaces/config/lib/definitions/definitions.js#L2375)，[未启用时预检返回](https://github.com/npm/cli/blob/v11.19.0/lib/utils/strict-allow-scripts-preflight.js#L17)。[对应警告是安装后的 log.warn](https://github.com/npm/cli/blob/v11.19.0/lib/utils/reify-output.js#L240)。原日志无 ESTRICTALLOWSCRIPTS/EALLOWSCRIPTS。

该版本[命令说明](https://github.com/npm/cli/blob/v11.19.0/docs/lib/content/commands/npm-install-scripts.md#L18)的“默认阻止”文案与执行源码矛盾，本次判断依据执行源码。警告不等于脚本被阻止；所需构建与本地 Worker/D1 产物已实际支持成功回归，但日志没有逐包生命周期执行记录，不能宣称逐项证实所有 postinstall 成功。

## 发布结果

既有自动发布 [38160228209](https://github.com/provestx/unnc-year1/actions/runs/38160228209) 已 success，发布源为 `82fb3a3385b477e7375f6f67c0ae32f623f94428`。发布前再次 Node 376/376、14 个隔离浏览器脚本 159/159 通过；D1 本人租约、最新 main 核对、增量迁移保护及最终释放均成功。

| 实际日志证据 | 北京时间 2026-10-12 |
| --- | --- |
| Worker 上传 | 01:50:16.827 |
| Worker 部署 | 01:50:24.755 |
| Worker 版本 UUID | `e8792db9-55a6-45e0-bc7e-5082005b2ba6` |
| 注册诊断 | 01:50:29.933，HTTP 200，五个检查全部 true |
| 完整线上版本/SHA 回读 | 01:50:30.583，`v0.5.10 / 82fb3a3385b477e7375f6f67c0ae32f623f94428` |
| 本人租约释放 | 01:50:31.352，`{"released":true}`，步骤 success |
| 发布 run 完成 | 01:50:35，success |

注册五项为 `status200`、`exactBuild`、`registrationPasswordRequired`、`passwordMinLength8`、`productionForm`。现有真实公开 GET 验收还确认：版本接口 JSON 与响应头均对应完整提交号；登录/注册/重置页 200；安全 Cookie 与重置隐私响应头通过；匿名历史接口 401；三个重置管理接口 401、只含固定错误且无额外账号内容或 Cookie；无效合成查询参数 400 且无回显。没有向注册或改密接口提交请求。

因此本次两项修复已上线并完成公开安全验收；没有剩余发布阻碍。发布后的结果记录只写 notes/Logs，不更改工作台发布源或触发再次部署。

## 覆盖限制

云环境对 unncstudy.online 的直接公开 GET 被域名代理 CONNECT 403 明确拒绝，已停止此路径，没有绕过。线上结果须据现有 GitHub 发布流水线的实际公开 GET 回读，不能称为本云环境直接浏览器验收。

练习弹框、15 秒恢复、迟到失效与 preview 隔离由最终提交的隔离合成 Worker/D1/浏览器回归覆盖；没有使用生产用户登录、答题或提交真实注册，没有创建账号、签发重置凭据或更改真实密码/会话/正式课程记录，没有配置 Secrets 或启用 Notion 持续连接。公开页面检查不能替代生产账号登录后的交互体验或真实模型批改。

历史发布 38148301259 的注册失败发生在上传之后，原日志只有合并错误，根因仍无法还原；本次逐项诊断保留全部断言，不把当前通过用于反推历史根因。
