# 学习工作台全站代码审计 · 2026-10-11

范围：`main`（`a171cd1`，v0.5.6），应用目录 `90-System/workbench/`（`cloud/`、`lib/`、`app/`、`hooks/`、`build/`、`scripts/`，约 2.25 万行，不含界面组件库）、`.github/workflows/`、`90-System/cloud-backup/`。审计对话：Claude 2026-10-11-2。只读审计；唯一的实测用临时测试，跑完即删。

基线：`tsc --noEmit` 通过；`npm run lint` 0 错误、5 警告；`format:check` 通过；`node --test tests/*.mjs` 360/360 通过。

## 结论

没有发现能越权读写他人数据、绕过“仅 admin 结果可上云”或执行任意代码的漏洞。需要处理的是 1 个已实测确认的拒绝服务问题和 1 个待你确认的配置问题，其余为加固项。

## 问题（按严重程度）

### 1. 【中，已实测】任何人都能把 admin（或任一账号）锁在登录页外 —— 已修复（v0.5.7）

- 位置：`cloud/accounts.ts` `reserve()` 与登录流程。按用户名的登录额度（每 15 分钟 8 次）不区分来源，在校验密码之前扣减，而且 admin／preview 也走这条额度。
- 实测：临时测试从 8 个不同 IP 各输错一次 `admin` 密码后，用正确密码从另一个 IP 登录返回 429，需等 15 分钟。
- 影响：知道用户名的人每 15 分钟发 8 个请求，就能让 admin 持续无法重新登录；对普通账号同理（内测群里互相知道用户名）。已登录的会话不受影响，但 v2 会话闲置 1 天就会失效。
- 建议：
  - admin／preview 的密码校验只是一次 SHA-256，代价很低：先校验密码，正确就放行（仍受按 IP 额度约束），只有错误才扣按用户名的额度。
  - 普通账号：按“用户名＋IP”计 8 次（锁定只影响攻击者自己的 IP），另设按用户名的全网上限（如每 15 分钟 50 次）防分布式猜测。
- 风险：改动登录限流，需补测试：外部失败不锁正确密码、同 IP 暴力猜测仍被拦。

### 2. 【中，待你确认】受保护账号名单写的是 `destiny`，实际账号是 `destinyrr` —— 已修复（v0.5.8，用户确认保护 `destinyrr`）

- 位置：`cloud/password-reset.mjs` 第 12–22 行（`allowedUser`、`protectedNames`）。
- 现象：名单含 `provest`、`destiny`；D1 中实际账号为 `provest`、`destinyrr`。名单不覆盖 `destinyrr`，admin 重置页可以为它签发改密链接或直接改密。
- 待确认【待核实】：保护的本意是不是 `destinyrr`。如果是，名单改为 `destinyrr`（或同时保留两者），并补一项测试。

### 3. 【低】admin／preview 密码仍为无盐 SHA-256

- 位置：`cloud/accounts.ts` 登录分支，`LOGIN_PASSWORD_HASH`／`PREVIEW_PASSWORD_HASH`。普通账号已用加盐 scrypt。
- 关联 S-019。建议随 S-019 改为加盐慢哈希，Secret 换格式时保留回退，防止 admin 被锁在门外。

### 4. 【低】发布不检查格式和 lint

- `publish-site.yml` 只跑单测、类型检查和浏览器回归；格式检查在独立工作流，不拦发布；lint 不在任何工作流中。（同 `codex-code-review-v043-2026-10-11.md` 第 1 条，仍未处理。）
- 建议：在发布工作流测试步骤加 `npm run format:check` 和 `npm run lint`。

### 5. 【低】应用页面没有禁止被嵌入（frame-ancestors）

- `cloud/worker.ts` 给应用页面加了 `nosniff`、`no-store`，但没有 `Content-Security-Policy: frame-ancestors 'none'` 或 `X-Frame-Options`（登录、重置页有）。
- 会话 Cookie 是 `SameSite=Strict`，跨站嵌入时不会带上，点击劫持实际很难利用，属于加固项。
- 建议：在 `worker.ts` 统一加 `X-Frame-Options: DENY` 和 `frame-ancestors 'none'`。

### 6. 【低，已知并接受】preview 不限次模型批改

- 用户 10-10 明确开放。任何拿到 preview 密码的人都能持续消耗批改额度；preview 密码同为无盐 SHA-256。
- 可选：给 preview 批改加每日上限，或定期更换 preview 密码。

### 7. 【低】死代码 `app/chatgpt-auth.ts`

- 没有任何地方引用；它会信任请求头 `oai-authenticated-user-*` 里的身份，若将来被误用会造成伪造登录。
- 建议删除。

### 8. 【低，备用已关闭】Codex 备用工作流权限较大

- `codex-study-backup.yml` 默认关闭（`vars.CODEX_BACKUP_ENABLED`）。启用后，Codex 代理在 `contents: write` 下运行，持有 Notion、Cloudflare、Google 凭据，同时读取仓库里的外部内容（如课堂转录）。若外部内容里夹带指令，存在提示注入风险。
- 建议：启用前把凭据权限压到最小（Notion 只授权作业表和课后反馈，Cloudflare 只限 D1），并在提示词里明确外部内容只作数据。

### 9. 【低】Actions 按版本标签引用

- `actions/checkout@v4` 等按标签引用，标签可被移动。个人项目风险低；要更稳可固定到提交 SHA。

## 做得好的地方（已核对）

- 身份：服务端存储的不透明会话（`v2.`），HttpOnly／Secure／SameSite=Strict／`__Host-` 前缀；过期、闲置、角色一致性都校验；旧 HMAC Cookie 可吊销。
- 权限：普通账号所有写请求 403，读取按账号 ID 限定；preview 写请求在读取请求体前拒绝；入账脚本只认 admin／personal。
- CSRF：登录、注册、重置都用一次性表单令牌＋同源检查；admin 写操作要求同源和 CSRF 头。
- 密码重置：令牌只存哈希、只放在 URL 片段、15 分钟一次性；改密与撤销全部会话在同一事务内原子完成。
- 注入：SQL 全部参数化（含练习记录筛选）；页面没有直接写入 HTML 的地方，外部链接只允许 https，Markdown 不渲染原始 HTML，资料文件响应带 `sandbox` CSP。
- 发布：部署令牌只在需要的步骤出现，测试不过不部署，D1 写入有共享租约，迁移只有新增字段、没有删表或清数据。
