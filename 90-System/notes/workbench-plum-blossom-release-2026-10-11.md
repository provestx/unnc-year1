# 金句发布证据 · 2026-10-11（北京时间）

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

## 结果与限制

已将正式 main 的金句“在坚冰还盖着北海的时候，我看到了怒放的梅花。”发布到 `https://unncstudy.online`。流水线 #52 于北京时间 2026-10-11 02:07:54 成功，版本仍为 v0.4.0；账号系统和新页面的独立本地原型不在发布范围。

隔离环境已验证金句显示，线上公开回读为登录 200／未登录历史 401。已登录页面的金句显示尚待父任务用原有授权会话核对；线上随机选三句，不保证每次显示本句。Notion 持续连接验证仍受凭据缺失限制。

## 范围与提交

- 原金句提交 `9a4db267f83a5abf05226b66ba100edbf4daee85` 使用 `[skip ci]`，未发布。相较上次部署 `9708b0e92c87a788f0164bb6529920d4624d2654`，main 只增两份发布证据更新和金句，无应用代码变化。
- 触发提交 `78a3bca550b168b686552200a8034e6cd6ca699a` 仅将新增句列表标记 `-` 改为 `*`；`parseQuotes` 结果相同，仍为三句。
- [PR #7](https://github.com/provestx/unnc-year1/pull/7) 合并 `574ded58a37969f17d709f980a76552f58c3167b`；[流水线 #52](https://github.com/provestx/unnc-year1/actions/runs/38074268561)，job `114277836730`。沿用完整回归、D1 共享租约、最新 main 检查及发布回读。

## 本地显示证据

`CLOUDFLARE_DEPLOY=1 npm run build` 成功。三句均在 `dist/client/_next/static/chunks/page-DmvcO-wh.js`，SHA-256 `d62861931051a9eb7a588424dac32f134f6ce58a984df2d13929b2ec57602e17`；这是本地产物路径／哈希，不代表线上资源。

实际构建 Worker＋固定 Miniflare/workerd＋合成 D1 在 1280px／390px 验证新句可见、无横向溢出、随后资料加载完成，页面错误为 0。仅隔离浏览器固定随机数选中新句，生产代码仍随机。

## 线上发布凭证

- job 于 `2026-10-10T18:07:54Z`（北京时间 2026-10-11 02:07:54）完成：128/128 单测、TypeScript、构建及 6 组 46 项隔离浏览器检查通过，0 页面错误；preview 三轮严格拒绝的 9 次写请求／4 次私人 GET 均完整 403，断言和超时未放宽。
- Cloudflare `05d28458-10d8-4e1e-a369-b3872a853b9b`，部署到 `unncstudy.online`。CI 上传 6 个新增／变化静态资源，含 `/_next/static/chunks/page-DAYs0UsJ.js`，与本地产物区分。
- `2026-10-10T18:07:51.1559939Z` 公开回读：`X-Workbench-Version: v0.4.0`、登录 200、未登录个人历史 401；租约／最新 main 核对成功，`2026-10-10T18:07:51.8137804Z` 返回 `released:true`。
- 沿用迁移 `0001`，SHA-256 `89e04694ef674363e3df0549660af64e2da071968a33730c0a80b8a9ab8e619a`，无新增表／索引；恢复书签 `00000097-00000006-00005100-ff627a42760ffbe10cfb8a17126ea384`。
- 迁移前后 `cloud_sessions=6`、`cloud_reviews=5`、`practice_archives=1`，`task_cache/task_versions/task_operations/task_sync_state` 均 0。后续快照导入只操作 `workbench_snapshot`；未另用真实身份读取发布后个人历史。
- 流水线记录 `NOTION_TOKEN` 名称 absent；未读取／修改真实 Secret 值、用户凭据、真实练习或扩大 Notion 授权。

线上前端资源受登录保护，执行环境无获准会话，网页读取工具也无法访问该域名。部署回执与公开版本回读不等于已登录显示验收；父任务可用既有授权会话核对 CI 资源中的完整金句，或重新加载观察随机金句。
