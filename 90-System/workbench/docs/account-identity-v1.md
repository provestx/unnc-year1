<!-- 总纲：这个项目的一切进步要为了做到更好的人文关怀。 -->

# v1.0 账号规范名与显示名：独立模块及生产审阅方案

本分支从只读核实的远端 `codex/stage2-contracts` 提交 `7c07584ea07ef8df1668df4d770363a256f33384` 建立；已核对指定文档提交 `a634853b3ed36462c2a0cd1440d03d97a1857500` 和代码提交 `4d163fae1325d8c17827b1b143b18d94ada5f65c`。基线新增的预算与对象回收代码未改。本文件和模块仅提交审阅，不执行生产账号核查、改名、权限写入、迁移、合并或部署。

## 目标与已实现的边界

| 稳定身份 | 目标登录规范名 | 目标显示名 | 权限目标 |
| --- | --- | --- | --- |
| 旧 Secret admin，源码身份 `legacy:admin` | `provest` | `Provest` | 唯一平台 owner，现契约接入受阻，见下 |
| 经另行核实的原普通 provest 的原 UUID | `provestx` | `Provestx` | 保留原普通账号授权，不授 owner |
| 用户指定 destinyrr 的原 UUID，须另行核实 | `destinyrr` | `⁺destinyRR₊` | 保留原授权；唯一特殊显示名例外 |

没有查真实 UUID，也没有读取 Secret 值、密码哈希、邮箱或生产账号。测试中的 `1111…`、`2222…`、`3333…` 全部是合成标识，不能复制到真实配置。姓名、登录名和显示名不是身份归属或 owner 的证据。

`lib/access/username.ts` 保持原函数签名，改为只折叠 ASCII A–Z，只保留原 ASCII 外围空白兼容；不对 Unicode 大小写或空白做归一化。因此 `Keeper` 不再变成 `keeper`，NBSP、全角字、零宽字符和装饰符不会被剥掉后匹配。已存在普通登录的 ASCII 大小写兼容保留；注册仍检查原始输入的 5–15 ASCII 字母、数字、下划线。

`lib/access/identity-names.ts` 是无 I/O、无权限授予的独立模块，复用既有 UUID 校验、注册和 profile 校验：

- `canonicalLoginUsername(raw)` 只返回合法的 1–32 ASCII 历史登录规范名，非法输入返回 `null`；没有显示名反查、Unicode 去符号、NFKC 或模糊匹配。
- `createIdentityNamePolicy({formerProvestAccountId, destinyAccountId})` 只接受两个不同且显式提供的 UUID，不自动查用户、不猜 ID、不接受客户端配置。它复制并冻结绑定；真实性仍须由可信服务端证据核验。
- `policy.resolve({accountId, usernameNormalized, usernameDisplay})` 的输入是服务端读取的原登录/profile 元数据；正常显示沿用 ASCII profile 和同名校验。只有绑定的 destiny UUID **且**登录为 `destinyrr` 才投影为 `⁺destinyRR₊`。其他 ID 同名不会得到例外，提交装饰后的名称作登录或存储 profile 仍拒绝。原 ASCII profile 可保持不变，避免放宽真实 0006 的 CHECK。
- `policy.registrationNames(raw)` 复用原注册限制并预留 `provest` 给固定旧身份；普通 `provestx`/`destinyrr` 的重复名仍由数据库 NOCASE UNIQUE 裁决。这一预留函数尚未挂载现有注册入口。
- `policy.plan(rows)` 接收已经核实、包含有关占用者的有限元数据快照，返回按稳定 UUID 修改原普通 provest 的 before/after、固定旧身份目标名和 destiny 显示投影。只改普通账号到 `provestx / Provestx`，不改 destiny 登录/profile、不创建 admin 的 UUID、不读写密码或权限。缺 ID、绑定与当前登录不符、重复快照或其他 ID 占用目标名均拒绝。
- `already-applied` 仅表示快照中的普通改名目标已满足，不表示 owner/登录别名切换、授权审计或生产操作已经完成。模块不包含生产执行器或持久幂等回执。

## Secret admin 的代码核验与明确的接口缺口

源码 `cloud/accounts.ts` 的 `legacyPasswordMatches` 使用 `LOGIN_PASSWORD_HASH` 验证 admin，成功创建 `role='admin', user_id=null` 的会话；`identify` 将其解析为 `legacy:admin`。这是源码路径核验，未读取真实 Secret 是否存在或其值。原签名会话也保留该固定身份。旧认证 hash、会话签名 Secret 和旧私人 scope 都应原样保留。

当前 `TrustedPrincipal` 的 `legacy_admin` 是 `accountId=null`、显示字段字面量 `admin`、能力空集；`readAccountAuthority` 只接受 UUID-backed `auth_users.role='user'`。实际 0006 的 `platform_owner.user_id`、授权/审计 actor 等外键均指向 `auth_users.id`。旧会话又禁止 admin 带 UUID。把 `legacy:admin` 塞进 owner FK 会失败，给原普通 provest 赋 owner 会改变另一稳定身份，注册一个代替 admin 的 UUID 会新建重复账号。现有 `account_legacy_owner_map` 仅处理有来源/时间证据的历史记录读取，不能作为 owner 或登录桥接。

**本分支没有改公共接口。主协调需先审阅以下精确接缝，才能完成旧身份作为 owner 的目标：**

1. 名称接入属于内部参数：向 `accounts.identify` 和 `grants.readAccountAuthority` 提供可信 `NamePolicy.resolve(record)`，调用时传真实稳定 ID、登录规范名和 profile；任免目标查询复用 `readAccountAuthority` 后同步获得展示名。注册原入口在最终数据库写前使用 `NamePolicy.registrationNames`。姓名 policy 不参与 capability 计算。
2. 旧登录别名接入：`accountAuth` 必须把已启用的 ASCII `provest` 精确绑定到 `legacy:admin` 的原 Secret 验证路径，成功仍签发 `role=admin,user_id=null`；普通 `provestx` 仍按原 UUID/password hash 查询。绑定启用前若数据库仍存在任何普通 `provest`，必须拒绝切换。旧 `admin` 入口是否保留作有期限的恢复别名须明确写入最终方案；不能回退查另一账号密码。
3. 若 owner 必须由原 Secret 固定身份直接行使，公共 principal 需能表达有 owner 能力、版本和显示名的固定主体，例如新增 `kind='legacy_owner', accountId=null, dataOwner='legacy:admin'`，而非伪造 account UUID。owner 的唯一信任存储也需能表达 `subject={kind:'legacy_admin',stableId:'legacy:admin'}`，且与 native UUID owner **共用一个全局单例**。现 `platform_owner.user_id` 和 `AccountPrincipal` 无法表达此主体。
4. `AccessIdentityPort.revalidate`、`createGrantManager` 的 actor 类型/校验、授权 SQL gate、任免/重置保护和审计 actor 存储须随这个稳定主体方案共同审阅；不能只加新 principal 或改显示字段就绕过现 UUID guard/FK。目标普通用户仍严格 UUID，平台管理不自动取得其他用户私人数据。旧学习写入仍保持原 admin-only 边界，显示投影不解锁旧路由。

这里仅报告所需接口。公共契约、授权表、迁移和入口没有自行扩改。除非另有可信证据证明已有 native UUID 与旧 admin 属于同一主体并明确批准链接，不建议 UUID 桥接；尤其不能把原普通 provest 或 destinyrr 因名字关联为 owner。

## 生产核查、原子顺序、幂等与恢复方案（待批准）

最终核查只读取必要的身份元数据，不取密码哈希、reset token、原件、答案或正文。由安全的已认证会话和用户已指定身份确认取得两个现存 UUID，再精确读取这些 ID、`provest/provestx/destinyrr` 的 NOCASE 占用者及目标 ASCII profile 的占用者；记录证据引用和绑定版本。发现不存在、归属不符、多个候选或原始名不符立即停止，不注册、不猜 UUID、不移交密码。

执行者须持原有 D1 共享租约，并对注册/改名和旧新登录建立短维护 fence。租约不能替代应用写入 fence。先安全备份及验证恢复；凭据保留在安全存储，不能写审阅 JSON/Git/日志。准备显式操作 ID、规范请求 hash（可复用 `accessRequestHash`）、旧值预条件、policy/owner 绑定版本、失败恢复点和审计摘要。最终具体身份绑定、DDL/配置/SHA/hash、窗口及回滚方案须经用户批准。

一个获准的数据库事务/batch 内依次：

1. 检查幂等操作 ID：相同 ID/hash 且完整回执/最终断言一致则返回原回执；同 ID 不同内容拒绝。不存在回执时，重新校验两个稳定 ID、登录/profile 旧值、目标占用和 owner 单例预条件。
2. 对经核实的原普通 provest 执行 `UPDATE auth_users SET username='provestx' WHERE id=:verifiedId AND username=:expectedLogin COLLATE BINARY`，并将同 ID profile 改为 `Provestx`。校验 profile 旧值包括缺行状态；CAS 零行或静默忽略必须使整个事务失败。不得先抢 `provest`，不得暂改 UUID、hash、role、外键或使用随机临时用户名。
3. destinyrr 保留原 ID、ASCII 登录、profile、hash及关联；将显示例外绑定保存在获准的可信 policy 版本中。当前严格 schema 不写装饰 Unicode。
4. 原普通占用释放后，保存获准的旧 Secret 登录映射和唯一 owner 稳定主体配置/版本；只绑定 `legacy:admin`，不新增账号，不批量改历史 personal 行。依最终接口方案保存必要的不可变审计和幂等回执。
5. 最后断言登录占用、profile、主体映射、唯一 owner、对应审计和回执全部一致。复用现有事务末端强制约束失败机制，让任何缺失/零行导致整批回滚；仅 `D1 batch success=true` 不足。响应丢失时回读原回执并用同操作 ID 重试。

Worker/Secret 配置和 D1 不是一个跨资源原子事务：维护 fence 内先提交已审阅映射与改名，再启用对应版本的登录 policy/owner adapter，回读验证后解除 fence；不能先启用 `provest` 别名而让旧普通同名还在。若必须改 Secret 的配置键，仅改变非秘密别名/绑定配置，不导出、重算或替换原 hash。

冲突时不覆盖占用者，不把改密作为恢复。事务提交前失败全部回滚；提交后出现部署或响应失败，以持久回执判定实际状态并重试对应版本。需恢复旧登录时，先 fence，再按已存 before/after 和版本 CAS 恢复普通原登录/profile及旧别名配置，确认 `provest` 未被其他身份取得；已产生新数据或外部配置变化时停止自动逆写，提交新的受审阅恢复计划。保留原稳定 ID、hash、会话关联、文件/课程/任务/练习关联及历史证据，不删除或重建账号。

## 验证范围和整合步骤

`tests/account-identity-names.mjs` 使用真实 `0002 + 0004 + 0006` DDL 的内存 SQLite 和合成元数据，验证 ASCII/Unicode 边界、单一稳定 ID 例外、注册预留、重复/错绑/冲突、计划重放、CAS 失败、真实 UNIQUE、后续失败/静默忽略回滚和不改 hash/会话/文件/快照。测试内的 transaction prototype 只验证所述协议的局部数据库性质，不是生产执行器或完整跨资源幂等验收。另保留反例：直接存 Unicode、把 `legacy:admin` 写入 UUID owner FK 均失败；名字本身不赋 owner。

受影响检查为新测试、既有 Stage2 身份 SQLite/D1、既有普通账号认证测试；类型、定向 ESLint/Prettier 和 diff 检查另外运行。实际结果和代码 SHA-256 见 `docs/evidence/account-identity-v1.json`。不重跑预算/对象回收或全库测试，不作真实账号已经改名的陈述。

整合者可从 Draft PR 评审/取本分支提交，先接入纯 policy 的可信参数和注册预留，再审阅 Secret owner 的公共接口与全局单例方案。接缝完成后，在最终固定 SHA 用合成 Secret、两个合成 UUID 和真实 DDL 做 HTTP/授权/恢复联合测试，再准备用户批准的生产计划。所有真实身份配置、生产改名、owner 写入、迁移和发布均留待最终批准。
