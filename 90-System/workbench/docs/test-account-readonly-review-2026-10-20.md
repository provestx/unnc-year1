<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 测试账号只读核查（2026-10-20）

尚无可直接执行清理的生产账号清单。本轮仅检查仓库，没有查询或修改生产 D1、账号、正文或费用记录。`provest`、`provestx` 明确排除。

父线程另于 09:08:54 UTC 完成了权限移交所需的 provest/owner 身份只读核验；那不是测试账号存在性或关联数据查询，本报告的生产候选状态仍未核实。

两条 SELECT 已在按全部仓库迁移建立的一次性 SQLite 库上执行，并用合成 `release_smoke` 回执确认匹配结果与关联计数可返回。生产 D1 查询未执行：本云端没有 Cloudflare/D1 连接器，`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID` 环境凭据均未提供；这不是数据库返回空记录，也不是生产查询通过。

## 已确认的名字与证据

| 名字 | 仓库能证明的范围 | 来源 |
| --- | --- | --- |
| `alice_demo`、`bob_demo` | 隔离本地预览/测试种子，不代表生产存在或同名生产账号属于测试 | `docs/account-preview.md:4`，`scripts/account-preview.mjs:256`，`tests/fixtures/stage2-runtime-fixture.mjs:165` |
| `owner_demo` | 可选本地 ownerPreview 种子 | 同一 runtime fixture |
| `other_user` | 本地 D1 发布脚本测试种子 | `tests/release-smoke-account.mjs:1,97` |
| `release_smoke` | 发布冒烟脚本固定名字，脚本可用于生产；目前是否存在、由谁创建尚未核对 | `scripts/release-smoke-account.mjs:7,104` |

冒烟脚本在创建前保存 `release:smoke-created` 回执，拒绝接管无回执的同名账号；回执包含 UUID、创建时间、原名和完整墓碑名字。清理后改成随机墓碑名字并停用登录，保留 UUID 和历史数据，随后删除创建回执。仓库没有可确认的完整墓碑名字，不能凭 `smk_` 前缀认定测试账号。快照项目名 `发布冒烟专用账号` 仅用于定位候选，单独不足以授权清理。

## 用户在 D1 手动执行的最小 SELECT

数据库：`unncstudy-personal`（DB binding）。第一条仅定位候选并核对当前创建回执，不返回邮件、密码哈希或令牌。若回执不匹配/已不存在，需要发布记录或备份证据；不能把候选直接当成清理清单。

```sql
SELECT u.username, u.id AS account_id,
       COALESCE(l.state, 'active') AS account_state,
       EXISTS (
         SELECT 1 FROM task_sync_state r
         WHERE r.id = 'release:smoke-created'
           AND json_extract(r.payload, '$.accountId') = u.id
           AND json_extract(r.payload, '$.createdAt') = u.created_at
           AND json_extract(r.payload, '$.username') = 'release_smoke'
           AND u.username IN (
             json_extract(r.payload, '$.username'),
             json_extract(r.payload, '$.tombstone')
           )
       ) AS creation_receipt_matches
FROM auth_users u
LEFT JOIN account_lifecycle l ON l.user_id = u.id
WHERE lower(u.username) NOT IN ('provestx', 'provest')
  AND (
    u.username = 'release_smoke' COLLATE NOCASE
    OR EXISTS (
      SELECT 1 FROM user_workbench_snapshots s
      WHERE s.user_id = u.id
        AND json_extract(s.payload, '$.project') = '发布冒烟专用账号'
    )
  )
ORDER BY u.created_at;
```

第二条默认只查固定名字。若第一条找到其他候选，需先确认来源，再将 `IN ('release_smoke')` 换成那些**完整名字**，不得使用前缀匹配。这是影响评估的核心计数，不是删除计划或完整删除依赖清单。

```sql
SELECT u.username,
 (SELECT count(*) FROM auth_sessions WHERE user_id=u.id) AS sessions,
 (SELECT count(*) FROM material_intakes WHERE owner_id=u.id) AS intakes,
 (SELECT count(*) FROM material_originals WHERE owner_id=u.id) AS originals,
 (SELECT count(*) FROM material_upload_receipts WHERE owner_id=u.id) AS receipts,
 (SELECT count(*) FROM private_learning_sessions WHERE owner_id=u.id) AS practice_reports,
 (SELECT count(*) FROM private_learning_operations WHERE owner_id=u.id) AS immutable_operations,
 (SELECT count(*) FROM private_learning_model_calls WHERE owner_id=u.id) AS learning_calls,
 (SELECT count(*) FROM ai_daily_usage
   WHERE principal_key IN (u.id,'native:'||u.id)) AS usage_rows,
 (SELECT count(*) FROM ai_daily_usage
   WHERE principal_key IN (u.id,'native:'||u.id)
     AND state IN ('prepared','reserved','sent','unknown')) AS unsettled_usage,
 (SELECT count(*) FROM task_sync_state
   WHERE id='site-tasks:'||u.id
      OR id LIKE 'site-task-op:'||u.id||':%') AS task_state_rows,
 ((SELECT count(*) FROM platform_owner WHERE user_id=u.id)
  +(SELECT count(*) FROM account_legacy_owner_map WHERE account_id=u.id)
  +(SELECT count(*) FROM platform_legacy_owner
    WHERE former_account_id=u.id OR destiny_account_id=u.id)
  +(SELECT count(*) FROM account_capability_grants
    WHERE user_id=u.id AND revoked_at IS NULL
      AND (capability LIKE 'business:%' OR capability LIKE 'platform:%')))
 AS privileged_links
FROM auth_users u
WHERE u.username IN ('release_smoke')
  AND lower(u.username) NOT IN ('provestx','provest');
```

## 影响与恢复边界

- 直接删除账号会触发部分课程快照、用户文件、会话、重置令牌的级联删除；另有 profile、grant、owner、审计与业务外键会拒绝删除。不可通过关闭约束规避。
- 原件、上传回执、intake、草稿/题目关联、练习与报告需要逐项核对。共享 material_versions、题目不能按上传者一并删除。任务还有 `site-tasks:<UUID>`、`site-task-op:<UUID>:` 等文本键，不会随账号级联消失。
- `private_learning_operations` 以及 owner 转移审计有不可修改/删除触发器；历史模型调用、发送不确定状态与费用凭据须保留。`ai_daily_usage.principal_key` 是文本键，生产常见 `native:<UUID>`，旧测试亦有纯 UUID，不能依赖外键清理，更不能推断可退费。
- 已有冒烟退休逻辑仅可处理其可信回执对应的普通账号，并拒绝任何管理/legacy owner 关联。它保留账号 UUID、数据与审计。通用账号生命周期模块明确没有 HTTP 清理入口，不适合未经核对扩展成生产批量删除。
- 没有账号回收站或单账号一键恢复；资料回收站不能恢复已删账号或费用历史。整库备份存在也不等于已验证单账号可逆恢复。任何后续操作都应先形成精确清单、依赖与备份恢复方案，再由用户确定范围。

源码依据：`cloud/migrations/0002-isolated-account-preview.sql`、`0005-password-reset.sql`、`0006-stage2-identity-audit.sql`、`0007-stage2-materials.sql`、`0008-stage2-intake-sharing.sql`、`0009-private-learning.sql`、`0010-owner-material-lifecycle.sql`、`0012-ai-daily-usage.sql`，`cloud/site-tasks.ts:47`，`cloud/production-model-ports.ts:276`，`cloud/access/account-lifecycle.ts:76`，`tests/release-smoke-account.mjs:173`。
