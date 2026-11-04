# D1 迁移目录

Drizzle 的新迁移生成目录为此目录。现有线上数据库已有表，且目前 `db/schema.ts` 为空；当前的空 Drizzle 元数据不是线上结构的基线。

2026-11-04 只读核查确认生产库使用 `workbench_migration_journal`，已记录至 `0023`，当时没有 Wrangler 的 `d1_migrations` 表。此目录仅放新的前向 SQL；不要将 `cloud/migrations/` 中的历史文件复制到此目录重放。发布时 Wrangler 按文件顺序应用此目录中尚未执行的 SQL。

在建立与现有线上结构匹配的 Drizzle schema 和快照之前，不要从当前空 schema 生成现有表的 `CREATE TABLE`。目录目前不含可执行 SQL。
