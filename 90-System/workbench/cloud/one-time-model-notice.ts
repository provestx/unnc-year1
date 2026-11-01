// One fixed notice. The recipient snapshot is pinned before activation.
import {
  tokenHash,
  csrfToken,
  mutationOrigin,
  validAccountCsrf,
  type AccountEnv,
  type Identity,
} from "./accounts";
import { commitSiteWrites } from "./access/site-writes";

const SUBJECT = "致内测用户们的一封信";
const BODY = `致各位亲爱的内测用户们，

今天，UNNC Study 的批改模型正式从 DeepSeek 切换为 OpenAI GPT‑6 系列。

对一个网站来说，这是一次批改模型的重大迭代；对我来说，这是在现实和经济的压力面前，仍然决定继续往前走的一步。

前期大家遇到的不便我都深切体会过，点不动的按钮、失败的批改、反复出现的问题，都消耗了大量的时间和耐心。这些不能用一句“这只是半成品”带过，是我没有做好。

谢谢大家的每一条反馈。你们指出的每一个问题，都让我看清这个网站离真正好用还有多远，也让我知道，这条路上并不只有我一个人。我几乎每一天都为unncstudy工作到凌晨，长长的日志堆成山。

因为我不想让这个网站的终点，只是勉强能用或者只能我用。我想把它做成一个值得信任而且能真正帮大家学习的地方。虽然这个目标还没有实现，但我愿意继续为它花时间、付出代价、承担做得不够好的责任。

新模型不是终点，更不是所有问题的答案。该修的地方我会继续修，大家的反馈我会继续听。已有的作答和报告都会保留，大家在网站上走的每一步都算数。

从2026.9.12开始，我们走过的路还不长，而且我觉得前面的路也不会轻松。但2026.11.1，这个网站还没有关停，还没有放弃，还没有到做不下去我崩溃不干的地步。

谢谢各位UNNCStudy内测用户的一路支持，大家都是我一个个拉进来的，今后主页还永远会保留内测用户专属称号标识。
今后在UNNC的日子，我们也一起同行吧。

UNNCStudy by Provest

Halloween,2026`;
const CONTENT_HASH =
  "d1bde71314903b9ba88d6e9129ce2a6a98b3142289b70965633708d7e3bd095d";
// SHA-256 of sorted, deduplicated lower-case addresses encoded as compact JSON.
const SNAPSHOT_HASH =
  "3c6d1737590ea10d3e644fca3ce66c8f54b7b62ae36e7291a8cde19145bf4617";
const MANIFEST_ID = "one-time-notice:2026-11-model-change";
const RECIPIENT_PREFIX = MANIFEST_ID + ":recipient:";
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
type Manifest = {
  version: 1;
  contentHash: string;
  snapshotHash: string;
  recipients: string[];
  closed: boolean;
  summary?: { total: number; accepted: number; unknown: number };
};

async function candidates(db: D1Database) {
  const result = await db
    .prepare(
      `SELECT
    COALESCE(NULLIF(TRIM(v.email),''),NULLIF(TRIM(u.student_email),'')) AS email
    FROM auth_users u LEFT JOIN verified_account_emails v ON v.user_id=u.id
    LEFT JOIN account_lifecycle l ON l.user_id=u.id
    WHERE COALESCE(l.state,'active')='active'
    AND u.username<>'release_smoke' COLLATE NOCASE
    AND NOT EXISTS(SELECT 1 FROM task_sync_state t WHERE t.id='release:smoke-created'
      AND CASE WHEN json_valid(t.payload) THEN json_extract(t.payload,'$.accountId')=u.id ELSE 0 END)`,
    )
    .all<{ email: string | null }>();
  if (!result.success || !Array.isArray(result.results))
    throw Error("SNAPSHOT_UNAVAILABLE");
  const present = result.results
    .map((row) => row.email)
    .filter((value): value is string => value !== null);
  const values = present.filter(
    (value) =>
      typeof value !== "string" ||
      !value.toLowerCase().endsWith("@example.edu"),
  );
  if (
    values.some(
      (value) =>
        typeof value !== "string" ||
        value.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
    )
  )
    throw Error("INVALID_EMAIL_IN_SNAPSHOT");
  const recipients = [
    ...new Set(values.map((value) => value.toLowerCase())),
  ].sort();
  return {
    recipients,
    hash: await tokenHash(JSON.stringify(recipients)),
    noEmail: result.results.length - present.length,
    placeholders: present.length - values.length,
  };
}
async function manifest(
  db: D1Database,
): Promise<{ raw: string; value: Manifest } | null> {
  const row = await db
    .prepare("SELECT payload FROM task_sync_state WHERE id=?")
    .bind(MANIFEST_ID)
    .first<{ payload: string }>();
  if (!row) return null;
  const value = JSON.parse(row.payload) as Manifest;
  if (
    value.version !== 1 ||
    value.contentHash !== CONTENT_HASH ||
    value.snapshotHash !== SNAPSHOT_HASH ||
    typeof value.closed !== "boolean" ||
    !Array.isArray(value.recipients) ||
    value.recipients.some((x) => typeof x !== "string") ||
    (!value.closed &&
      (await tokenHash(JSON.stringify(value.recipients))) !==
        value.snapshotHash) ||
    (value.closed && value.recipients.length !== 0)
  )
    throw Error("MANIFEST_INVALID");
  return { raw: row.payload, value };
}
async function recipientId(email: string) {
  return RECIPIENT_PREFIX + (await tokenHash(email));
}
async function status(db: D1Database) {
  const rows = await db
    .prepare("SELECT id,payload FROM task_sync_state WHERE id LIKE ?")
    .bind(RECIPIENT_PREFIX + "%")
    .all<{ id: string; payload: string }>();
  if (!rows.success || !Array.isArray(rows.results))
    throw Error("STATUS_UNAVAILABLE");
  const map = new Map<string, { state: string; started: number }>();
  for (const row of rows.results) {
    const value = JSON.parse(row.payload) as {
      state: string;
      started: number;
      contentHash: string;
      snapshotHash: string;
    };
    if (
      !/^[a-f0-9]{64}$/.test(row.id.slice(RECIPIENT_PREFIX.length)) ||
      !["sending", "accepted", "unknown"].includes(value.state) ||
      !Number.isSafeInteger(value.started) ||
      value.contentHash !== CONTENT_HASH ||
      value.snapshotHash !== SNAPSHOT_HASH
    )
      throw Error("STATUS_INVALID");
    map.set(row.id, value);
  }
  return map;
}
export async function oneTimeModelNotice(
  request: Request,
  env: AccountEnv,
  identity: Identity,
) {
  if (
    identity.legacy ||
    identity.role !== "user" ||
    !/^v2\.[a-f0-9]{64}$/.test(identity.token)
  )
    return json({ error: "无权使用" }, 403);
  const sessionHash = await tokenHash(identity.token);
  const authorized = await env.DB.prepare(
    `SELECT 1 AS ok FROM platform_owner o JOIN auth_users u ON u.id=o.user_id JOIN auth_sessions s ON s.user_id=u.id
    WHERE o.singleton=1 AND o.user_id=? AND u.role='user' AND s.role='user' AND s.token_hash=?
    AND s.created_at<=CAST(unixepoch('subsec')*1000 AS INTEGER) AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)
    AND s.last_seen_at>CAST(unixepoch('subsec')*1000 AS INTEGER)-86400000 AND s.expires_at<=s.created_at+604800000`,
  )
    .bind(identity.id, sessionHash)
    .first();
  if (!authorized) return json({ error: "无权使用" }, 403);
  if ((await tokenHash(SUBJECT + "\n" + BODY)) !== CONTENT_HASH)
    return json({ error: "内容不匹配" }, 503);
  if (request.method === "GET") {
    if (/^[a-f0-9]{64}$/.test(SNAPSHOT_HASH)) {
      const saved = await manifest(env.DB);
      if (saved?.value.closed)
        return json({ closed: true, summary: saved.value.summary });
    }
    const snap = await candidates(env.DB);
    return json({
      contentHash: CONTENT_HASH,
      snapshotHash: snap.hash,
      recipientCount: snap.recipients.length,
      noEmail: snap.noEmail,
      placeholders: snap.placeholders,
      pinned: !!SNAPSHOT_HASH && SNAPSHOT_HASH === snap.hash,
      csrfToken: await csrfToken(identity),
    });
  }
  if (request.method !== "POST") return json({ error: "请求方法不允许" }, 405);
  await mutationOrigin(request);
  if (!(await validAccountCsrf(request, identity)))
    return json({ error: "页面已过期" }, 403);
  if (!/^[a-f0-9]{64}$/.test(SNAPSHOT_HASH))
    return json({ error: "收件快照尚未固定" }, 503);
  const ownerGuard = () =>
    env.DB.prepare(
      `SELECT CASE WHEN EXISTS(
    SELECT 1 FROM platform_owner o JOIN auth_users u ON u.id=o.user_id
    JOIN auth_sessions s ON s.user_id=u.id WHERE o.singleton=1 AND o.user_id=?
    AND u.role='user' AND s.role='user' AND s.token_hash=?
    AND s.created_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)
    AND s.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)
    AND s.last_seen_at>CAST(unixepoch('subsec')*1000 AS INTEGER)-86400000
    AND s.expires_at<=s.created_at+604800000
  ) THEN 1 ELSE json('notice-owner-changed') END`,
    ).bind(identity.id, sessionHash);
  const action = new URL(request.url).searchParams.get("action");
  if (action === "prepare") {
    const snap = await candidates(env.DB);
    if (snap.hash !== SNAPSHOT_HASH || !snap.recipients.length)
      return json({ error: "收件快照不匹配" }, 409);
    const value: Manifest = {
      version: 1,
      contentHash: CONTENT_HASH,
      snapshotHash: SNAPSHOT_HASH,
      recipients: snap.recipients,
      closed: false,
    };
    const result = await commitSiteWrites(env.DB, [
      ownerGuard(),
      env.DB.prepare(
        "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
      ).bind(MANIFEST_ID, JSON.stringify(value)),
    ]);
    return json({ prepared: Number(result[1]?.meta?.changes) === 1 });
  }
  const current = await manifest(env.DB);
  if (!current || current.value.closed)
    return json({ error: "批次不可用或已关闭" }, 409);
  const states = await status(env.DB);
  const expectedIds = new Set(
    await Promise.all(current.value.recipients.map(recipientId)),
  );
  if ([...states.keys()].some((id) => !expectedIds.has(id)))
    return json({ error: "批次记录不匹配" }, 503);
  if (action === "send") {
    if (!env.EMAIL || env.EMAIL_FROM !== "noreply@unncstudy.online")
      return json({ error: "发信绑定不可用" }, 503);
    for (const email of current.value.recipients) {
      const id = await recipientId(email);
      if (states.has(id)) continue;
      const started = Date.now(),
        initial = JSON.stringify({
          state: "sending",
          started,
          contentHash: CONTENT_HASH,
          snapshotHash: SNAPSHOT_HASH,
        });
      const claim = await commitSiteWrites(env.DB, [
        ownerGuard(),
        env.DB.prepare(
          `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) ON CONFLICT(id) DO NOTHING`,
        ).bind(id, initial, MANIFEST_ID, current.raw),
      ]);
      if (Number(claim[1]?.meta?.changes) !== 1)
        return json({ state: "not-claimed" }, 409);
      let outcome = "unknown";
      try {
        await env.EMAIL.send({
          from: "noreply@unncstudy.online",
          to: email,
          subject: SUBJECT,
          text: BODY,
        });
        outcome = "accepted";
      } catch {
        /* An exception does not establish non-delivery. */
      }
      const saved = await commitSiteWrites(env.DB, [
        env.DB.prepare(
          "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?",
        ).bind(
          JSON.stringify({
            state: outcome,
            started,
            contentHash: CONTENT_HASH,
            snapshotHash: SNAPSHOT_HASH,
          }),
          id,
          initial,
        ),
      ]);
      if (Number(saved[0]?.meta?.changes) !== 1)
        return json({ state: "unknown" }, 503);
      return json({ state: outcome });
    }
    return json({ state: "all-claimed" });
  }
  if (action === "status") {
    let accepted = 0,
      unknown = 0,
      sending = 0;
    for (const value of states.values()) {
      if (value.state === "accepted") accepted++;
      else if (value.state === "unknown") unknown++;
      else sending++;
    }
    return json({
      total: current.value.recipients.length,
      accepted,
      unknown,
      sending,
      pending: current.value.recipients.length - accepted - unknown - sending,
    });
  }
  if (action === "settle-stuck") {
    const entry = [...states.entries()].find(
      ([, value]) =>
        value.state === "sending" && value.started <= Date.now() - 600000,
    );
    if (!entry) return json({ error: "没有可标记为未知的过期请求" }, 409);
    const [id, value] = entry;
    const before = JSON.stringify({
      state: "sending",
      started: value.started,
      contentHash: CONTENT_HASH,
      snapshotHash: SNAPSHOT_HASH,
    });
    const after = JSON.stringify({
      state: "unknown",
      started: value.started,
      contentHash: CONTENT_HASH,
      snapshotHash: SNAPSHOT_HASH,
    });
    const result = await commitSiteWrites(env.DB, [
      ownerGuard(),
      env.DB.prepare(
        "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?",
      ).bind(after, id, before),
    ]);
    return json({ markedUnknown: Number(result[1]?.meta?.changes) === 1 });
  }
  if (action === "close") {
    if (
      states.size !== current.value.recipients.length ||
      [...states.values()].some((value) => value.state === "sending")
    )
      return json({ error: "仍有未处理或未确认的请求" }, 409);
    const summary = {
      total: current.value.recipients.length,
      accepted: [...states.values()].filter(
        (value) => value.state === "accepted",
      ).length,
      unknown: [...states.values()].filter((value) => value.state === "unknown")
        .length,
    };
    const next = JSON.stringify({
      ...current.value,
      recipients: [],
      closed: true,
      summary,
    });
    const result = await commitSiteWrites(env.DB, [
      ownerGuard(),
      env.DB.prepare(
        "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?",
      ).bind(next, MANIFEST_ID, current.raw),
    ]);
    return json({ closed: Number(result[1]?.meta?.changes) === 1, summary });
  }
  return json({ error: "请求方法不允许" }, 405);
}
