// One fixed notice. The recipient snapshot is pinned before activation.
import {
  tokenHash,
  csrfToken,
  mutationOrigin,
  equalToken,
  formBody,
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
const OPERATION_PREFIX = MANIFEST_ID + ":operation:";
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
  const csrf = await csrfToken(identity);
  const reply = (data: Record<string, unknown>, status = 200) => {
    if (request.method === "POST") {
      const messages: Record<string, string> = {
        accepted: "邮件已由 Cloudflare 接受，不代表送达。",
        unknown: "发送结果未知，不自动重发。",
        "all-claimed": "所有收件人均已处理。",
        "not-claimed": "未占用地址，请查看状态。",
      };
      const message =
        typeof data.error === "string"
          ? data.error
          : typeof data.state === "string"
            ? (messages[data.state] ?? "操作完成。")
            : data.prepared === true
              ? "批次已准备。"
              : data.prepared === false
                ? "批次已存在，请查看状态。"
                : data.markedUnknown === true
                  ? "超时请求已标记为未知。"
                  : data.closed === true
                    ? "批次已关闭。"
                    : "操作完成。";
      return new Response(null, {
        status: 303,
        headers: {
          Location:
            "/auth/model-change-notice?result=" + encodeURIComponent(message),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    }
    const escape = (value: string) =>
      value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const labels: Record<string, string> = {
      contentHash: "内容哈希",
      snapshotHash: "名单哈希",
      recipientCount: "收件数",
      noEmail: "无邮箱账号",
      placeholders: "占位邮箱账号",
      pinned: "名单已核对",
      prepared: "批次已准备",
      state: "操作结果",
      total: "总数",
      accepted: "已接受",
      unknown: "结果未知",
      sending: "发送中",
      pending: "待发送",
      markedUnknown: "已标记未知",
      closed: "批次已关闭",
      summary: "结果汇总",
      error: "提示",
      notice: "操作提示",
    };
    const values: Record<string, string> = {
      accepted: "已由 Cloudflare 接受",
      unknown: "结果未知，不自动重发",
      sending: "发送中",
      "all-claimed": "全部已处理",
      "not-claimed": "未占用，请查看状态",
      true: "是",
      false: "否",
    };
    const display = (value: unknown): string => {
      if (value && typeof value === "object")
        return Object.entries(value)
          .map(([key, item]) => `${labels[key] ?? key}：${display(item)}`)
          .join("；");
      const text = String(value ?? "");
      return values[text] ?? text;
    };
    const details = Object.entries(data)
      .map(
        ([key, value]) =>
          `<li>${escape(labels[key] ?? key)}：${escape(display(value))}</li>`,
      )
      .join("");
    const operation = crypto.randomUUID();
    const buttons =
      data.closed === true
        ? ""
        : `<form method="post" action="/auth/model-change-notice"><input type="hidden" name="csrfToken" value="${csrf}"><input type="hidden" name="operation" value="${operation}"><button name="action" value="prepare">准备固定批次</button><button name="action" value="send">发送下一封</button><button name="action" value="status">查看发送状态</button><button name="action" value="settle-stuck">将超时请求标记为未知</button><button name="action" value="close">关闭批次</button></form>`;
    return new Response(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>一次性通知</title><style>body{font:16px system-ui;line-height:1.6;margin:2rem auto;max-width:48rem;padding:0 1rem}button{display:block;margin:1rem 0;padding:.8rem 1rem}li{overflow-wrap:anywhere}</style><main><h1>一次性模型变更通知</h1><p>固定主题：致内测用户们的一封信。每次发送一封；接受不代表送达。结果未知不会自动重发。</p><ul>${details}</ul>${buttons}<a href="/">返回工作台</a></main></html>`,
      {
        status,
        headers: {
          "Content-Type": "text/html;charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        },
      },
    );
  };
  if ((await tokenHash(SUBJECT + "\n" + BODY)) !== CONTENT_HASH)
    return reply({ error: "内容不匹配" }, 503);
  if (request.method === "GET") {
    const notice =
      new URL(request.url).searchParams.get("result")?.slice(0, 100) || "";
    if (/^[a-f0-9]{64}$/.test(SNAPSHOT_HASH)) {
      const saved = await manifest(env.DB);
      if (saved?.value.closed)
        return reply({ closed: true, summary: saved.value.summary, notice });
      if (saved) {
        const states = await status(env.DB);
        const expectedIds = new Set(
          await Promise.all(saved.value.recipients.map(recipientId)),
        );
        if ([...states.keys()].some((id) => !expectedIds.has(id)))
          return reply({ error: "批次记录不匹配" }, 503);
        const accepted = [...states.values()].filter(
          (value) => value.state === "accepted",
        ).length;
        const unknown = [...states.values()].filter(
          (value) => value.state === "unknown",
        ).length;
        const sending = [...states.values()].filter(
          (value) => value.state === "sending",
        ).length;
        return reply({
          pinned: true,
          total: saved.value.recipients.length,
          accepted,
          unknown,
          sending,
          pending: saved.value.recipients.length - states.size,
          notice,
        });
      }
    }
    const snap = await candidates(env.DB);
    return reply({
      notice,
      contentHash: CONTENT_HASH,
      snapshotHash: snap.hash,
      recipientCount: snap.recipients.length,
      noEmail: snap.noEmail,
      placeholders: snap.placeholders,
      pinned: !!SNAPSHOT_HASH && SNAPSHOT_HASH === snap.hash,
    });
  }
  if (request.method !== "POST") return reply({ error: "请求方法不允许" }, 405);
  await mutationOrigin(request);
  const form = await formBody(request);
  if (!equalToken(form.get("csrfToken") || "", csrf))
    return reply({ error: "页面已过期" }, 403);
  if (!/^[a-f0-9]{64}$/.test(SNAPSHOT_HASH))
    return reply({ error: "收件快照尚未固定" }, 503);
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
  const action = form.get("action");
  if (action === "prepare") {
    const snap = await candidates(env.DB);
    if (snap.hash !== SNAPSHOT_HASH || !snap.recipients.length)
      return reply({ error: "收件快照不匹配" }, 409);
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
    return reply({ prepared: Number(result[1]?.meta?.changes) === 1 });
  }
  const current = await manifest(env.DB);
  if (!current || current.value.closed)
    return reply({ error: "批次不可用或已关闭" }, 409);
  const states = await status(env.DB);
  const expectedIds = new Set(
    await Promise.all(current.value.recipients.map(recipientId)),
  );
  if ([...states.keys()].some((id) => !expectedIds.has(id)))
    return reply({ error: "批次记录不匹配" }, 503);
  if (action === "send") {
    const operation = form.get("operation") || "";
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(operation))
      return reply({ error: "页面已过期，请重新打开。" }, 403);
    const operationId = OPERATION_PREFIX + operation;
    if (!env.EMAIL || env.EMAIL_FROM !== "noreply@unncstudy.online")
      return reply({ error: "发信绑定不可用" }, 503);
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
          "SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id=?) THEN 1 ELSE json('notice-operation-already-used') END",
        ).bind(operationId),
        env.DB.prepare(
          "INSERT INTO task_sync_state(id,payload) VALUES(?,?)",
        ).bind(
          operationId,
          JSON.stringify({
            contentHash: CONTENT_HASH,
            snapshotHash: SNAPSHOT_HASH,
          }),
        ),
        env.DB.prepare(
          `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) ON CONFLICT(id) DO NOTHING`,
        ).bind(id, initial, MANIFEST_ID, current.raw),
        env.DB.prepare(
          "SELECT CASE WHEN EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) THEN 1 ELSE json('notice-claim-failed') END",
        ).bind(id, initial),
      ]);
      if (Number(claim[3]?.meta?.changes) !== 1)
        return reply({ state: "not-claimed" }, 409);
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
        return reply({ state: "unknown" }, 503);
      return reply({ state: outcome });
    }
    return reply({ state: "all-claimed" });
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
    return reply({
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
    if (!entry) return reply({ error: "没有可标记为未知的过期请求" }, 409);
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
    return reply({ markedUnknown: Number(result[1]?.meta?.changes) === 1 });
  }
  if (action === "close") {
    if (
      states.size !== current.value.recipients.length ||
      [...states.values()].some((value) => value.state === "sending")
    )
      return reply({ error: "仍有未处理或未确认的请求" }, 409);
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
    return reply({ closed: Number(result[1]?.meta?.changes) === 1, summary });
  }
  return reply({ error: "请求方法不允许" }, 405);
}
