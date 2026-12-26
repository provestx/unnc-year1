# D1 迁移目录

Drizzle 的新迁移生成目录为此目录。现有线上数据库已有表，且目前 `db/schema.ts` 为空；当前的空 Drizzle 元数据不是线上结构的基线。

2026-11-04 只读核查确认生产库使用 `workbench_migration_journal`，已记录至 `0023`，当时没有 Wrangler 的 `d1_migrations` 表。此目录仅放新的前向 SQL；不要将 `cloud/migrations/` 中的历史文件复制到此目录重放。发布时 Wrangler 按文件顺序应用此目录中尚未执行的 SQL。

在建立与现有线上结构匹配的 Drizzle schema 和快照之前，不要从当前空 schema 生成现有表的 `CREATE TABLE`。

## 考试模块

`0026-exams.sql` 依赖现有的 `auth_users` 和 `course_catalog`。它新增 `exam_batches`、`exam_steps`、`exam_attempts` 及课程索引 `exam_course`，保留历史数据和原迁移账本。编号避开了既有的大文件和仪表盘迁移。

`0027-exam-ocr-pages.sql` 依赖 `auth_users` 和 `material_versions`。它按账号、资料版本、原件标识和页码保存考试选页识别结果。领取期间保留租约和过期时间，完成时清空二者。空字符串表示已识别的空白页。读取前仍须核对本人的有效上传回执和资料状态。此迁移不改动已有考试、归档识别结果或账号清理流程。

经授权的 `deploy:quick` 在上传代码前通过 Wrangler 应用本目录的待执行迁移，按文件名在 `d1_migrations` 记账。已应用的文件名和内容应保持不变。回退代码时保留考试表及已生成的资料。

本地运行 `node --test tests/exam-migration.mjs` 可在隔离的合成账号库上核验新建、旧库升级和再次执行。原生浏览器测试通过 `native` 计划加载同一份 SQL。
