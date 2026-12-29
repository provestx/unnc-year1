# SaliStudy — 线上网站工程仓库

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

SaliStudy 主入口为 **https://salistudy.com**，保留 https://unncstudy.online 兼容旧书签和已有会话。
项目规则唯一入口：[AGENTS.md](AGENTS.md) ｜ 使用与生命周期指南：[system-guide.md](system-guide.md) ｜ 视觉设计契约：[DESIGN.md](90-System/workbench/DESIGN.md)

本仓库已收敛为以**线上网站工程**为核心的标准结构。真实运行与发布根目录位于 **`90-System/workbench/`**，基于 **Next.js / React + Vite（vinext）+ Cloudflare Workers + D1 + R2**。

---

## 目录边界

| 路径 | 职责 | 状态 |
| :--- | :--- | :--- |
| `90-System/workbench/` | 线上网站应用源码、构建配置、D1 迁移、测试与发布脚本 | **现行生产主工程** |
| `90-System/cloud-backup/` | 发布并发租约（`lease.mjs`，被 `deploy-quick.mjs` 引用）与云端备用辅助 | 现行保留 |
| `.github/workflows/` | 保留 `publish-site.yml`、`workbench-regression.yml`、`workbench-format.yml`、`emergency-rollback.yml`、`codex-study-backup.yml` | [网站工程仅发布使用 CI](AGENTS.md#不可逾越的高压线) |
| `金句.md` | 网站构建期虚拟模块 `virtual:study-quotes` 读取的公开文案源 | 现行保留 |
| `90-System/workbench/docs/` | 网站设计、契约、CI 经验（`ci-lessons.md`）及 `evidence/**/*.md` 文字验证记录 | 完整保留 |
| `90-System/workbench/CHANGELOG.md` | 网站版本与演进文字记录 | 完整保留 |
| `90-System/Versions/` | 规则与指南修改前只读快照 | 只读封存 |

> 早期个人学习仓原件目录（`10-Semester-1/`、`20-Admin/`）已按确认从工作树移除，历史对象仍保留在 Git 提交记录中；历史离线备份投影层（B4）及已退役草稿/重复文件、一次性工作流与大体积非文字证据附件均已清理。

---

## 标准工程命令

所有开发、检查、构建与发布命令均在 **`90-System/workbench/`** 下执行（Node.js `>= 22.13.0`）：

```bash
# 1. 安装锁定依赖
npm run install:ci

# 2. 本地开发
npm run dev

# 3. 静态检查与格式化
npm run lint
npm run format:check
npm exec tsc -- --noEmit

# 4. 生产构建（Cloudflare Worker）
CLOUDFLARE_DEPLOY=1 npm run build

# 5. 受影响回归测试（按 package.json scripts 按需选择）
npm run test:release-preflight
npm run test:recall

# 6. 普通代码按 AGENTS.md 的持续授权发布（构建、保留资产部署、首页 HTTP 200 检查）
# 如有待执行的 D1 迁移，须先核实对应授权。
npm run deploy:quick
```

---

## 目标产品架构（UNNC 一站式平台）

1. **公共只读层（访客免登录可用）**  
   独立目录与轻量路由（如 `app/hub/`），承接 UNNC 常用入口与实用小模块。纯前端计算、状态存 `localStorage`，不读取隐私 Cookie、不触碰 D1 个人数据与 AI 额度。
2. **个人学习工作台层（登录账号严格隔离）**  
   现有主线：`今天` → `课程与资料` → `任务中心` → `回忆练习` → `练习记录`。服务端会话鉴权、多账号隔离、管理员读正文强制审计与 DeepSeek 题额/费用护栏保持不变。

## 工程红线

- 新增公共资料与实用小模块**一律独立建目录并按需懒加载**，禁止继续向 `app/page.tsx` 与 `globals.css` / `warm-study-atelier.css` 堆叠状态与全局样式。
- 新模块严格消费 [design-tokens.css](90-System/workbench/app/design-tokens.css) 的 **Warm Academic Blue** 变量。
- 单 PR 闭环，不在代码中硬编码任何 Git SHA / Patch Hash，不新增 GitHub Actions 工作流，不留存一次性排错脚本。
