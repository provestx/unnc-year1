# Codex 代码质量审查（v0.4.3）· 2026-10-11

范围：`main`（`644a786`），工作台 v0.4.3（含内测账号注册 `cloud/accounts.ts`）。审查对话：Claude 2026-10-11-2。只读审查，未改代码。前一轮审查见 `90-System/notes/codex-code-review-2026-10-11.md`，其中 3 项均已修复。

基线检查（应用目录 `90-System/workbench/`）：`tsc --noEmit` 通过；`npm run lint` 0 错误、5 警告；`prettier --check` 通过；`node --test tests/*.mjs` 248/248 通过。

账号隔离结论：普通账号读取按账号 ID 限定，写请求一律 403；`scripts/pull-reviews.mjs` 只入账 `admin`／`personal`。AGENTS.md 工具与资料分工第 10 条未被绕过。

## 1. 格式检查不拦发布，lint 不在 CI

- 现象：格式检查在独立工作流 `.github/workflows/workbench-format.yml`（`npm run format:check`）；发布工作流 `.github/workflows/publish-site.yml` 只运行 `node --test tests/*.mjs` 和 `tsc --noEmit`，不依赖格式检查结果，也不跑 `npm run lint`。
- 更正（同日）：初稿写“CI 不检查格式”，遗漏了 `workbench-format.yml`，已改。
- 影响：格式检查失败时网站仍会发布；lint 问题不会被拦下。
- 建议：在 `publish-site.yml` 测试步骤加 `npm run format:check` 和 `npm run lint`。
- 风险：低，改两行。

## 2. 同一实例上并发登录，后一个返回“登录服务繁忙”

- 位置：`cloud/accounts.ts` 第 70–81 行，模块级 `hashing` 标志，同时只允许一次 scrypt 计算。
- 影响：同一 Worker 实例上两个普通账号同时登录时，后者收到 429。内测人少时影响小，用户增多后会频繁出现。admin／preview 使用 SHA-256，不受影响。
- 附带：scrypt 参数 N=32768、r=8、p=3，每次约 32 MB 内存和较多 CPU；当前 Cloudflare 套餐下的实际耗时未实测【待核实】。
- 建议：改为排队等待（或短时重试），并在线上实测一次登录耗时后再定参数。

## 3. admin 和 preview 的密码仍为无盐 SHA-256

- 现象：普通账号已用加盐 scrypt；admin、preview 仍用 `tokenHash`（单次 SHA-256）与 `LOGIN_PASSWORD_HASH`／`PREVIEW_PASSWORD_HASH` 比较（比较已改为恒定时间）。
- 关联：S-019（登录安全：密码摘要改 PBKDF2，加“退出所有设备”）。
- 建议：随 S-019 一并升级，改 Secret 格式时保留回退，防止 admin 被锁在门外。

## 4. 以后开放上传时，大文件会存不进去

- 现象：普通账号资料以 base64 存在 D1 `user_files.content_base64`，代码允许约 14 MB；D1 单行上限约 2 MB【待核实】。
- 影响：目前普通账号不能上传，暂不受影响；开放上传后，较大的 PDF 会写入失败。
- 建议：开放上传前改存 R2，D1 只存索引（与 `90-System/notes/productization-plan-2026-10-09.md` 的规划一致）。
