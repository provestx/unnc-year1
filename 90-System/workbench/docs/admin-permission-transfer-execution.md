<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# 已批准的旧 admin 会话与重置链接撤销

执行者：父线程指定的唯一当地 D1 操作任务。云端集成任务不并发写生产。数据库为 `unncstudy-personal`。用户已批准范围；本步骤不删除测试账号、学习资料、owner、grants、账号或审计，不变更任何 Secret。

2026-10-20 09:08:54 UTC 父线程回报：唯一活动 `provest` 的 UUID 与唯一 owner 一致，为 `1d85b241-3c48-4282-88e8-83e24fa950e0`，revision `native-provest-v1`；legacy owner/enrollment 均为 0。每次写入仍用同一精确绑定做守卫。若不符立即停止，不创建或覆盖 owner。

## 顺序与 schema

1. 先合并并发布统一代码，回读线上 commit，保持原维护状态。新代码拒绝旧 admin 的所有管理入口，并在生产原生账号模式拒绝历史签名 cookie；新 admin 密码登录仍可得到无管理能力的 v2 空壳。密码重置入口只依服务端 `canResetPasswords`；用既有 provest 会话只读确认该标志为 true 以及维护管理可读，不签发真实链接、不改真实密码、不做任免或正文读取。
2. 再执行下方只读前查。记录 D1 时间 `cutoff_ms`、精确 owner、各计数；确认 `binding_ok=1`。截止时间固定后不得在重试时换成新的时间。若 binding 不符或不能确认已部署新代码，停止并报告。截止时间之后的记录不扩大到本次删除范围，另行核对其来源。
3. 把两条撤销 SQL 中的 `CUT_OFF_MS` 替换为前查得到的整数。先撤销该截止时间前所有未消费重置链接，再撤销截止时间前 NULL-user admin 的 v2 会话。逐条记录 `changes()`，任一失败报告已完成的部分。不要在 D1 Console 中假定两次独立提交是同一事务，也不要使用禁用外键或清空表的替代路径。
4. 用同一个截止时间后查，确认两类旧记录与对应 enrollment 均为 0，owner/账号/审计仍在；保留 SQL 回执的计数和时间，不导出 token_hash、密码哈希或 cookie。若响应丢失先只读核实，不能把未知结果写成成功。

`auth_password_reset_tokens` 没有 `used_at` 字段：成功使用会在既有原子事务中删除行，因此表中的行是尚未消费的票据，含已过期但尚未清理的行。`created_at/expires_at` 都是毫秒整数（migration 0005）；会话时间亦为毫秒整数（migration 0002）。`legacy_owner_sessions.token_hash` 引用 `auth_sessions.token_hash ON DELETE CASCADE`（migration 0010），关联 enrollment 随旧会话删除，无需另删 owner 或审计。

## 只读前查

```sql
SELECT
 CAST(strftime('%s','now') AS INTEGER)*1000
   +CAST(substr(strftime('%f','now'),4,3) AS INTEGER) AS cutoff_ms,
 EXISTS (
   SELECT 1 FROM platform_owner o JOIN auth_users u ON u.id=o.user_id
   WHERE o.singleton=1 AND o.user_id='1d85b241-3c48-4282-88e8-83e24fa950e0'
     AND o.revision='native-provest-v1' AND u.role='user'
     AND u.username='provest' COLLATE BINARY
     AND (SELECT COUNT(*) FROM auth_users WHERE username='provest' COLLATE NOCASE)=1
     AND (SELECT COUNT(*) FROM platform_owner)=1
     AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner)
     AND NOT EXISTS(SELECT 1 FROM account_lifecycle l
       WHERE l.user_id=u.id AND l.state<>'active')
 ) AS binding_ok,
 (SELECT COUNT(*) FROM auth_sessions WHERE user_id IS NULL AND role='admin') AS admin_sessions,
 (SELECT COUNT(*) FROM legacy_owner_sessions e JOIN auth_sessions s ON s.token_hash=e.token_hash
   WHERE s.user_id IS NULL AND s.role='admin') AS admin_enrollments,
 (SELECT COUNT(*) FROM auth_password_reset_tokens) AS unused_reset_tokens,
 (SELECT COUNT(*) FROM auth_users) AS accounts,
 (SELECT COUNT(*) FROM account_admin_audit) AS native_audit_rows,
 (SELECT COUNT(*) FROM legacy_owner_audit) AS legacy_audit_rows;
```

用实际 `CUT_OFF_MS` 记录截止之后的行数；它们不在本次旧记录撤销范围，不能算作旧记录已撤销的数量：

```sql
SELECT
 (SELECT COUNT(*) FROM auth_sessions WHERE user_id IS NULL AND role='admin'
   AND created_at>CUT_OFF_MS) AS later_admin_sessions,
 (SELECT COUNT(*) FROM auth_password_reset_tokens WHERE created_at>CUT_OFF_MS) AS later_reset_tokens;
```

## 有界撤销（仅唯一 D1 执行者）

`CUT_OFF_MS` 是待替换的占位标识，未替换会报错。两条 SQL 都以当前 owner 绑定作守卫；守卫变动不会撤权，只会拒绝清理。守卫变动时不能把 0 行误认为已成功清理。

```sql
DELETE FROM auth_password_reset_tokens
WHERE created_at<=CUT_OFF_MS
  AND EXISTS (
    SELECT 1 FROM platform_owner o JOIN auth_users u ON u.id=o.user_id
    WHERE o.singleton=1 AND o.user_id='1d85b241-3c48-4282-88e8-83e24fa950e0'
      AND o.revision='native-provest-v1' AND u.role='user'
      AND u.username='provest' COLLATE BINARY
      AND (SELECT COUNT(*) FROM auth_users WHERE username='provest' COLLATE NOCASE)=1
      AND (SELECT COUNT(*) FROM platform_owner)=1
      AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner)
      AND NOT EXISTS(SELECT 1 FROM account_lifecycle l
        WHERE l.user_id=u.id AND l.state<>'active')
  );
SELECT changes() AS revoked_reset_tokens;
```

```sql
DELETE FROM auth_sessions
WHERE user_id IS NULL AND role='admin' AND created_at<=CUT_OFF_MS
  AND EXISTS (
    SELECT 1 FROM platform_owner o JOIN auth_users u ON u.id=o.user_id
    WHERE o.singleton=1 AND o.user_id='1d85b241-3c48-4282-88e8-83e24fa950e0'
      AND o.revision='native-provest-v1' AND u.role='user'
      AND u.username='provest' COLLATE BINARY
      AND (SELECT COUNT(*) FROM auth_users WHERE username='provest' COLLATE NOCASE)=1
      AND (SELECT COUNT(*) FROM platform_owner)=1
      AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner)
      AND NOT EXISTS(SELECT 1 FROM account_lifecycle l
        WHERE l.user_id=u.id AND l.state<>'active')
  );
SELECT changes() AS revoked_admin_sessions;
```

## 只读后查与幂等性

重复前查确认 `binding_ok=1`、owner 与账号/审计保留，再用同一截止时间执行：

```sql
SELECT
 (SELECT COUNT(*) FROM auth_sessions WHERE user_id IS NULL AND role='admin'
   AND created_at<=CUT_OFF_MS) AS old_admin_sessions_remaining,
 (SELECT COUNT(*) FROM legacy_owner_sessions e JOIN auth_sessions s ON s.token_hash=e.token_hash
   WHERE s.user_id IS NULL AND s.role='admin' AND s.created_at<=CUT_OFF_MS) AS old_enrollments_remaining,
 (SELECT COUNT(*) FROM auth_password_reset_tokens WHERE created_at<=CUT_OFF_MS) AS old_reset_tokens_remaining,
 (SELECT COUNT(*) FROM platform_owner WHERE singleton=1
   AND user_id='1d85b241-3c48-4282-88e8-83e24fa950e0'
   AND revision='native-provest-v1') AS original_owner_retained;
```

固定截止时间使重试只作用于同一批旧记录：成功后再执行变化为 0，不触及后来新发链接或新空壳登录。前后计数遇到合法并发活动应记录差异，不能宣称所有全表计数恒定。两条 DELETE 均没有账号、owner、grants、学习数据或审计表目标；不清理费用、模型调用或 UNKNOWN。

代码上线、签名旧会话失效、旧 v2 行撤销、未消费链接撤销是四个分别核验的结果。未获得实际回读前，一律报告尚未执行或待核实。
