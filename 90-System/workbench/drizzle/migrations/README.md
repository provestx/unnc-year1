# D1 迁移目录

Drizzle 的新迁移生成目录为此目录。现有线上数据库已有表，且目前 `db/schema.ts` 为空；当前的空 Drizzle 元数据不是线上结构的基线。

在确认线上结构及现有迁移记录，并建立匹配的 Drizzle 基线之前，不要从空 schema 生成现有表的 `CREATE TABLE`，也不要将 `cloud/migrations/` 中的历史文件直接复制到此目录后对生产重放。迁移目录目前不含可执行 SQL，发布命令尚未接入 D1 自动迁移。
