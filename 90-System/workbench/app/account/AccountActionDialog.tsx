"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { PROTECTED_RESET_USERNAMES } from "@/lib/protected-reset-usernames.mjs";
import { isStudyOrigin } from "@/lib/study-sites.mjs";
import "../short-form-cards.css";

const actions = {
  binding: {
    title: "验证邮箱",
    description: "用当前密码请求验证码，再输入邮件中的 6 位数字。",
    path: "/auth/email-binding",
  },
  invite: {
    title: "指定邮箱邀请",
    description: "创建一次性注册链接，仅限指定邮箱使用。请私下发给受邀人。",
    path: "/auth/email-invites",
  },
  reset: {
    title: "密码重置",
    description:
      "请先通过可靠的联系方式核实账号本人身份。学生邮箱未经验证，仅供参考。",
    path: "/auth/reset-accounts",
  },
};
type Action = keyof typeof actions;
type Session = { account: { id: string }; csrfToken: string };
type Props = { action: Action; session: Session };
const targetSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1).max(64),
  studentEmail: z.string().nullish(),
  role: z.string().optional(),
});
type Target = z.infer<typeof targetSchema>;
type Invitation = { label: string; id?: string };
type Result = { url: string; expires?: number };
class SessionChanged extends Error {}
class RateLimited extends Error {}

async function request(
  path: string,
  signal: AbortSignal,
  body?: URLSearchParams,
  csrf?: string,
) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    body,
    credentials: "same-origin",
    mode: "same-origin",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "same-origin",
    headers: csrf
      ? { "X-Workbench-CSRF": csrf, Accept: "application/json" }
      : undefined,
    signal,
  });
  if (response.status === 401 || response.status === 403)
    throw new SessionChanged();
  if (response.status === 429) throw new RateLimited();
  if (!response.ok) throw Error();
  return response;
}
async function validate({ action, session }: Props, signal: AbortSignal) {
  const me = z
    .object({
      account: z.object({
        id: z.string().min(1),
        canResetPasswords: z.boolean().optional(),
      }),
      csrfToken: z.string().min(1),
      emailInvitesAvailable: z.boolean().optional(),
      emailMockAvailable: z.boolean().optional(),
      verifiedEmail: z.string().nullish(),
    })
    .parse(await (await request("/auth/me", signal)).json());
  if (
    me?.account?.id !== session.account.id ||
    me?.csrfToken !== session.csrfToken ||
    (action === "reset"
      ? me.account.canResetPasswords
      : action === "invite"
        ? me.emailInvitesAvailable
        : me.emailMockAvailable) !== true
  )
    throw new SessionChanged();
  return me;
}
function checkedLink(value: string, kind: "invite" | "reset") {
  const url = new URL(value, location.origin);
  const invite = kind === "invite";
  if (
    (url.origin !== location.origin &&
      !(invite && isStudyOrigin(url.origin))) ||
    url.username ||
    url.password ||
    url.search ||
    url.pathname !== (invite ? "/auth/invitation" : "/auth/reset") ||
    !(invite ? /^#invite=[a-f0-9]{64}$/ : /^#token=[a-f0-9]{64}$/).test(
      url.hash,
    )
  )
    throw Error();
  return url.href;
}
// Read only the expected controls. Server markup and scripts never enter the live document.
async function readEmailForm(response: Response, action: Action, csrf: string) {
  if (!response.headers.get("content-type")?.includes("text/html"))
    throw Error();
  const doc = new DOMParser().parseFromString(
    await response.text(),
    "text/html",
  );
  const form = doc.querySelector(
    action === "invite"
      ? "main form.invite-form"
      : 'main form[action="/auth/email-binding"]',
  );
  if (
    form?.querySelector<HTMLInputElement>(
      'input[type="hidden"][name="csrfToken"]',
    )?.value !== csrf
  )
    throw new SessionChanged();
  const message =
    doc.querySelector('main > p[role="status"]')?.textContent?.trim() ?? "";
  const issued =
    doc.querySelector<HTMLTextAreaElement>("main #inviteLink")?.value;
  const invitations = Array.from(
    doc.querySelectorAll("main ul.invite-list > li"),
    (row) => {
      const id = row.querySelector<HTMLInputElement>('input[name="id"]')?.value;
      return {
        label: row.firstChild?.textContent?.trim() ?? "",
        id: id && z.string().uuid().safeParse(id).success ? id : undefined,
      };
    },
  );
  return { message, invitations, issued };
}
export function AccountActionDialog({
  children,
  session,
  action,
}: Props & { children: ReactElement }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      {open && (
        <AccountForm
          key={JSON.stringify([action, session.account.id, session.csrfToken])}
          action={action}
          session={session}
        />
      )}
    </Dialog>
  );
}

function AccountForm({ action, session }: Props) {
  const { title, description, path } = actions[action];
  const {
    account: { id: owner },
    csrfToken,
  } = session;
  const [accounts, setAccounts] = useState<Target[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [selected, setSelected] = useState("");
  const [verified, setVerified] = useState(false);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [days, setDays] = useState("7");
  const [confirming, setConfirming] = useState(false);
  const [finished, setFinished] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState<
    "loading" | "ready" | "saving" | "error" | "suspended"
  >("loading");
  const [reload, setReload] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const password = useRef<HTMLInputElement>(null);
  const code = useRef<HTMLInputElement>(null);
  const link = useRef<HTMLTextAreaElement>(null);
  const target = accounts.find((item) => item.id === selected);
  const canIssue = Boolean(target && verified && username === target.username);
  function clearSelection() {
    setSelected("");
    setVerified(false);
    setUsername("");
    setResult(null);
  }
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(15000),
    ]);
    const scope = { action, session: { account: { id: owner }, csrfToken } };
    async function load() {
      await validate(scope, signal);
      const response = await request(path, signal);
      if (action === "reset") {
        const value = z
          .object({ csrfToken: z.string(), accounts: targetSchema.array() })
          .parse(await response.json());
        if (value.csrfToken !== csrfToken) throw new SessionChanged();
        const targets = value.accounts;
        await validate(scope, signal);
        if (controller.signal.aborted) return;
        setAccounts(
          targets.filter(
            (item) =>
              item.id !== owner &&
              (!item.role || item.role === "user") &&
              !PROTECTED_RESET_USERNAMES.includes(item.username.toLowerCase()),
          ),
        );
      } else {
        const value = await readEmailForm(response, action, csrfToken);
        if (controller.signal.aborted) return;
        setInvitations(value.invitations);
      }
      setStatus("ready");
    }
    void load().catch((error) => {
      if (controller.signal.aborted) return;
      setStatus("error");
      setNotice(
        error instanceof SessionChanged
          ? "登录或权限已变化，请重新登录。"
          : "暂时无法读取账号设置，请稍后重试。",
      );
    });
    function suspend() {
      controller.abort();
      pending.current?.abort();
      pending.current = null;
      setStatus("suspended");
      clearSelection();
      setAccounts([]);
      setInvitations([]);
      setNotice("");
    }
    function resume() {
      if (!controller.signal.aborted || document.hidden) return;
      setStatus("loading");
      setReload((n) => n + 1);
    }
    function visibility() {
      if (document.hidden) suspend();
      else resume();
    }
    const reset = action === "reset";
    if (reset) {
      window.addEventListener("blur", suspend);
      window.addEventListener("focus", resume);
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", resume);
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel("unnc-workbench-session-v1");
      channel.onmessage = ({ data }) => {
        if (
          data?.type === "session-ended" ||
          (data?.type === "account-changed" && data.id !== owner)
        )
          suspend();
      };
    } catch {
      /* The same-origin session is also checked on each write. */
    }
    return () => {
      controller.abort();
      pending.current?.abort();
      pending.current = null;
      channel?.close();
      window.removeEventListener("blur", suspend);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", resume);
    };
  }, [action, owner, csrfToken, path, reload]);
  async function submit(revokeId?: string) {
    if (
      pending.current ||
      status !== "ready" ||
      document.hidden ||
      (action === "reset" && !canIssue)
    )
      return;
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(30000),
    ]);
    setStatus("saving");
    setNotice("");
    setResult(null);
    try {
      await validate({ action, session }, signal);
      if (controller.signal.aborted) return;
      if (action === "reset" && target) {
        const body = new URLSearchParams({ id: target.id, username });
        const data = z
          .object({
            account: targetSchema,
            url: z.string(),
            expiresAt: z.number().finite(),
          })
          .parse(
            await (
              await request("/auth/reset-links", signal, body, csrfToken)
            ).json(),
          );
        await validate({ action, session }, signal);
        if (controller.signal.aborted) return;
        if (
          data?.account?.id !== target.id ||
          data.account.username !== target.username ||
          !Number.isFinite(data.expiresAt) ||
          data.expiresAt <= Date.now()
        )
          throw Error();
        setResult({
          url: checkedLink(data.url, "reset"),
          expires: data.expiresAt,
        });
        setNotice("链接已生成，请仅私下发给已核实身份的账号本人。");
      } else {
        const body = new URLSearchParams({ csrfToken });
        if (action === "invite") {
          if (revokeId) {
            body.set("action", "revoke");
            body.set("id", revokeId);
          } else {
            body.set("action", "issue");
            body.set("email", email);
            body.set("validDays", days);
          }
        } else {
          body.set("action", confirming ? "confirm" : "issue");
          if (confirming) body.set("code", code.current?.value ?? "");
          else {
            body.set("email", email);
            body.set("password", password.current?.value ?? "");
          }
        }
        const value = await readEmailForm(
          await request(path, signal, body),
          action,
          csrfToken,
        );
        const current = await validate({ action, session }, signal);
        if (controller.signal.aborted) return;
        if (action === "invite") {
          if (!revokeId)
            setResult({ url: checkedLink(value.issued ?? "", "invite") });
          setInvitations(value.invitations);
        } else if (confirming && value.message === "邮箱已验证。") {
          // Confirmation is bound to the session's pending challenge. Only
          // the refreshed account can identify which address was verified.
          if (
            typeof current.verifiedEmail !== "string" ||
            !current.verifiedEmail.trim()
          )
            throw Error();
          setEmail(current.verifiedEmail);
          setFinished(true);
          window.dispatchEvent(new Event("workbench-email-verified"));
          try {
            const channel = new BroadcastChannel("unnc-workbench-session-v1");
            channel.postMessage({ type: "email-verified" });
            channel.close();
          } catch {
            /* Other tabs check on resume. */
          }
        } else if (
          !confirming &&
          (value.message.startsWith("请求已提交") ||
            value.message.startsWith("发送结果未确认"))
        ) {
          setConfirming(true);
        }
        setNotice(value.message || "操作结果未确认，请重新核对。");
      }
      setStatus("ready");
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof SessionChanged) {
        setStatus("error");
        clearSelection();
        setAccounts([]);
        setInvitations([]);
        setNotice("登录或权限已变化，操作结果未确认。");
      } else {
        setStatus("ready");
        setNotice(
          error instanceof RateLimited
            ? "操作过于频繁，请稍后再试。"
            : "操作结果未确认，请先核对当前状态。",
        );
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (password.current) password.current.value = "";
        if (code.current) code.current.value = "";
      }
    }
  }
  async function copy(token = false) {
    if (!result || status !== "ready" || document.hidden) return;
    const text = token
      ? new URL(result.url).hash.slice("#invite=".length)
      : result.url;
    try {
      await navigator.clipboard.writeText(text);
      if (link.current?.value === result.url)
        setNotice(token ? "邀请码已复制。" : "链接已复制。");
    } catch {
      if (link.current?.value !== result.url) return;
      link.current.select();
      if (token)
        link.current.setSelectionRange(
          result.url.length - text.length,
          result.url.length,
        );
      setNotice("请手动复制选中的内容。");
    }
  }
  const saving = status === "saving";
  return (
    <DialogContent
      className="paper-workbench short-form-card course-manage-dialog"
      closeButtonLabel="关闭账号设置"
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {(status === "ready" || saving) && !finished && !result && (
        <form
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={saving} className="min-w-0">
            {action === "reset" ? (
              <>
                <label>
                  选择要重置的用户名
                  <select
                    required
                    value={selected}
                    onChange={(e) => {
                      clearSelection();
                      setSelected(e.target.value);
                      setNotice("");
                    }}
                  >
                    <option value="">
                      {accounts.length
                        ? "请选择用户名"
                        : "当前没有可重置的普通账号"}
                    </option>
                    {accounts.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.username}
                      </option>
                    ))}
                  </select>
                </label>
                {target && (
                  <>
                    <p>
                      学生邮箱（未验证） · {target.studentEmail || "未填写"}
                    </p>
                    <details>
                      <summary>查看内部账号编号</summary>
                      {target.id}
                    </details>
                    <label style={{ display: "flex", alignItems: "center" }}>
                      <input
                        type="checkbox"
                        style={{
                          width: 20,
                          height: 20,
                          minHeight: 20,
                          flexShrink: 0,
                        }}
                        required
                        checked={verified}
                        onChange={(e) => setVerified(e.target.checked)}
                      />
                      我已核实账号本人的身份，并确认要重置此账号的密码
                    </label>
                    <label>
                      再次输入用户名确认
                      <input
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        autoCapitalize="none"
                        spellCheck={false}
                        required
                        maxLength={64}
                      />
                    </label>
                  </>
                )}
              </>
            ) : (
              <>
                {!confirming && (
                  <label>
                    {action === "invite" ? "指定邮箱" : "邮箱"}
                    <input
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      maxLength={254}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                )}
                {action === "invite" ? (
                  <label>
                    有效期（天）
                    <input
                      type="number"
                      min={1}
                      max={30}
                      required
                      value={days}
                      onChange={(e) => setDays(e.target.value)}
                    />
                  </label>
                ) : confirming ? (
                  <label key="verification-code">
                    验证码
                    <input
                      ref={code}
                      required
                      maxLength={6}
                      pattern="[0-9]{6}"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                    />
                  </label>
                ) : (
                  <label key="current-password">
                    当前密码
                    <input
                      ref={password}
                      type="password"
                      required
                      autoComplete="current-password"
                      maxLength={128}
                    />
                  </label>
                )}
              </>
            )}
            <Button
              type="submit"
              disabled={saving || (action === "reset" && !canIssue)}
            >
              {saving
                ? "正在提交…"
                : action === "reset"
                  ? "生成一次性链接"
                  : action === "invite"
                    ? "创建单次邀请"
                    : confirming
                      ? "验证邮箱"
                      : "请求验证码"}
            </Button>
            {action === "binding" && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setConfirming(!confirming);
                  setNotice("");
                }}
              >
                {confirming ? "更改邮箱或重新请求" : "已有验证码"}
              </Button>
            )}
          </fieldset>
        </form>
      )}
      {finished && <p>已验证邮箱 · {email}</p>}
      {result && (
        <section className="grid gap-2">
          {result.expires && (
            <p>
              有效期至 {new Date(result.expires).toLocaleString("zh-CN")}
              ，只能使用一次。
            </p>
          )}
          <label>
            {action === "reset" ? "重置链接" : "邀请链接"}
            <textarea
              readOnly
              ref={link}
              value={result.url}
              rows={3}
              spellCheck={false}
              autoComplete="off"
              className="w-full break-all rounded-lg border p-2"
            />
          </label>
          <div className="short-form-actions">
            <Button type="button" onClick={() => void copy()}>
              复制链接
            </Button>
            {action === "invite" && (
              <Button
                type="button"
                variant="outline"
                onClick={() => void copy(true)}
              >
                复制邀请码
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                clearSelection();
                setNotice("");
                setEmail("");
              }}
            >
              完成
            </Button>
          </div>
        </section>
      )}
      <p role={status === "error" ? "alert" : "status"}>
        {status === "loading"
          ? "正在核对账号…"
          : status === "suspended"
            ? "返回页面后重新核对账号。"
            : notice}
      </p>
      {status === "error" && (
        <Button
          type="button"
          onClick={() => {
            setStatus("loading");
            setReload((n) => n + 1);
          }}
        >
          重新读取
        </Button>
      )}
      {action === "invite" && !result && invitations.length > 0 && (
        <details>
          <summary>近期邀请（{invitations.length}）</summary>
          <ul>
            {invitations.map(({ label, id }, i) => (
              <li
                key={id ?? i}
                className="flex items-center justify-between gap-2 border-b py-2 text-sm"
              >
                {label}
                {id && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => {
                      if (window.confirm("确认撤销邀请？" + label))
                        void submit(id);
                    }}
                  >
                    撤销
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </DialogContent>
  );
}
