# SaliStudy

<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

[打开 SaliStudy](https://salistudy.com/) · [UNNC 工具箱](https://salistudy.com/hub) · [查看线上版本](https://salistudy.com/api/public/app-version)

SaliStudy 面向 UNNC 学生，提供课程资料整理、回忆练习、批改和个人任务管理。电脑和手机使用同一个网站。访客可以直接使用工具箱。

**从旧站访问**  [unncstudy.online](https://unncstudy.online/) 和 [an.unncstudy.online](https://an.unncstudy.online/) 保留原入口，不自动跳到新域。在 `salistudy.com` 首次使用时请用原账号重新登录。课程和已保存的学习记录沿用原数据。请在原标签页完成未提交的草稿、上传和文件管理。

[使用指南](system-guide.md) · [工程规则](AGENTS.md) · [开发与验证](90-System/workbench/README.md) · [部署与维护](90-System/workbench/docs/site-configuration.md) · [设计规范](90-System/workbench/DESIGN.md)

网站工程位于 [90-System/workbench](90-System/workbench/)，使用 React、Next.js、Vite（vinext）、Cloudflare Workers、D1 和 R2。仓库仍为 `provestx/unnc-year1`，现有克隆地址、自动化和资源绑定继续有效。

## 目录边界

| 路径 | 职责 | 状态 |
| :--- | :--- | :--- |
| `90-System/workbench/` | 线上网站应用源码、构建配置、D1 迁移、测试与发布脚本 | **现行生产主工程** |
| [90-System/inscpvp](90-System/inscpvp/) | [文件服务](https://salistudy.com/public/inscpvp/)的独立 Worker 和路由配置 | 主站发版不部署此服务 |
| `90-System/cloud-backup/` | 发布并发租约（`lease.mjs`，被 `deploy-quick.mjs` 引用）与云端备用辅助 | 现行保留 |
| [.github/workflows](.github/workflows/) | 普通网站发布使用 [Publish site](.github/workflows/publish-site.yml) 的 `code` 模式 | [CI 仅用于发布](AGENTS.md#不可逾越的高压线) |
| `金句.md` | 网站构建期虚拟模块 `virtual:study-quotes` 读取的公开文案源 | 现行保留 |
| `90-System/workbench/docs/` | 网站设计、契约、CI 经验（`ci-lessons.md`）及 `evidence/**/*.md` 文字验证记录 | 完整保留 |
| `90-System/workbench/CHANGELOG.md` | 网站版本与演进文字记录 | 完整保留 |
| `90-System/Versions/` | 规则与指南修改前只读快照 | 只读封存 |

> 早期个人学习仓原件目录（`10-Semester-1/`、`20-Admin/`）已按确认从工作树移除，历史对象仍保留在 Git 提交记录中；历史离线备份投影层（B4）及已退役草稿/重复文件、一次性工作流与大体积非文字证据附件均已清理。

---

## 开发与核对

在仓库根目录进入工作台，使用 Node.js 22.13.0 或更高版本。正式发布工作流使用 Node.js 24。

```bash
cd 90-System/workbench
npm run install:ci
npm run dev
```

在工作台目录运行与改动相关的检查。以下命令只做本地验证和匿名版本回读。

```bash
npm run test:release-docs
node --test tests/study-sites.mjs tests/deploy-quick.mjs
node scripts/verify-study-origins.mjs
```

普通代码合并后按[发布与验收规则](AGENTS.md#发布与验收)单独发布。合并本身不会更新线上 Worker。纯说明和不影响运行的元数据合并后即交付，线上提交号可与最新 `main` 不同。

## 网站功能

- **公共工具箱** 位于 `app/hub/`，提供校园导航和实用工具。学校名称与校邮规则保留 UNNC 的原有含义。
- **个人学习工作台** 通过服务端会话隔离账号。用户可以建立课程、上传资料、核对识别草稿并完成练习。管理员读取作答须留审计。DeepSeek 提供识别与批改服务。

## 工程红线

- 新增公共资料与实用小模块**一律独立建目录并按需懒加载**，禁止继续向 `app/page.tsx` 与 `globals.css` / `warm-study-atelier.css` 堆叠状态与全局样式。
- 新模块严格消费 [design-tokens.css](90-System/workbench/app/design-tokens.css) 的 **Warm Academic Blue** 变量。
- 单 PR 闭环，不在代码中硬编码任何 Git SHA / Patch Hash，不新增 GitHub Actions 工作流，不留存一次性排错脚本。
