# S-037 验证结果

受测代码对应提交 `89517f7cea8be4f9d1c971308a7d9b0399ce975d`；本说明提交仅新增文档。

- `npm exec tsc -- --noEmit`：通过，退出码 0，无输出。
- `node --test tests/material-understanding.mjs`：11 项通过。Node v24.19.0，使用本地合成 fixture，并非真实 Worker/D1。
- `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium node --test tests/browser/material-understanding.mjs`：通过；390px 合成页面覆盖追问、小测补答、响应丢失恢复、无横向溢出。首次未指定可执行文件时缺少 Playwright 下载的 Chromium；另一次因旧按钮文案测试超时，更新测试后通过。
- `CLOUDFLARE_DEPLOY=1 npm run build`：通过。提示部分 chunk 超过 500 kB，以及部分路由无法静态分类。
- `node --test tests/preview-account.mjs`：7 通过、3 失败；三个失败项期望旧练习接口返回 200，实际返回 410 LEGACY_FEATURE_RETIRED。未更改旧接口。
- `git diff --check bd804cf663c4b4038640e8f6faad558c1760cbe5`：通过。
- 未做 preview 网络抓包、真实 Worker/D1 和独立审查。

本文件以上结果对应原受测提交，不代表后续整合候选已验收。2026-10-30 用户将范围收敛为注册用户，取消访客／preview 体验；后续候选、修复及测试须按实际提交另行报告。
