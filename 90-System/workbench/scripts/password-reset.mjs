import { primaryOrigin } from "../lib/study-sites.mjs";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import { PROTECTED_RESET_USERNAMES } from "../cloud/password-reset.mjs";

export const DEFAULT_ORIGIN = primaryOrigin;
const PROTECTED = new Set(PROTECTED_RESET_USERNAMES);
const HEX_TOKEN = /^[a-f0-9]{64}$/;
const HELP = `用法：node scripts/password-reset.mjs [--origin HTTPS源地址]

默认地址：${DEFAULT_ORIGIN}
仅接受 --help 和非敏感的 --origin；隔离测试可用 http://localhost:端口、
http://127.0.0.1:端口 或 http://[::1]:端口。地址必须是源地址，不含路径、查询或片段。
必须在真实交互终端运行。provest 密码及本人新密码只在终端隐蔽输入，
不得放在参数、环境变量、管道、聊天或日志中。先核实身份并确认账号 ID，
再由账号本人输入两遍新密码；输入 RESET 才提交，其他输入取消。
provest、destiny、destinyrr、admin、preview 等受保护账号不能通过此工具重置。
服务端安装重置功能后才能使用；只使用已有 provest 密码重置权限，不需要云端凭据。
`;

class SafeError extends Error {
  constructor(message, cancelled = false) {
    super(message);
    this.cancelled = cancelled;
  }
}
const cancelled = () => new SafeError("操作已取消。", true);
const invalidInput = () =>
  new SafeError("输入无效；请逐项输入并单独按回车，不要粘贴多行。操作已停止。");

export function validateOrigin(value) {
  try {
    if (
      typeof value !== "string" ||
      value !== value.trim() ||
      /[\s?#@\\]/.test(value)
    )
      throw new Error();
    const url = new URL(value);
    const canonical = value === url.origin || value === url.origin + "/";
    if (
      !canonical ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        ))
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new SafeError(
      "地址无效：需要 HTTPS 源地址，或隔离测试的精确本机 HTTP 源地址。",
    );
  }
}

export function parseArguments(argv) {
  if (argv.length === 1 && argv[0] === "--help") return { help: true };
  if (argv.length === 0) return { origin: DEFAULT_ORIGIN };
  if (argv.length === 2 && argv[0] === "--origin")
    return { origin: validateOrigin(argv[1]) };
  throw new SafeError(
    "参数无效：仅支持 --help 或 --origin 源地址。敏感输入必须通过交互终端。",
  );
}

// One raw-mode listener remains active throughout the run. Input arriving
// between prompts is rejected, rather than queued into a later confirmation.
export function createTerminalIO({
  input = process.stdin,
  output = process.stdout,
  signals = process,
} = {}) {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function")
    throw new SafeError("需要真实交互终端；不接受管道、文件重定向或后台输入。");
  const wasRaw = Boolean(input.isRaw);
  const wasFlowing = input.readableFlowing === true;
  const controller = new AbortController();
  const decoder = new StringDecoder("utf8");
  let active = null;
  let closed = false;
  let stopped = null;
  const write = (value) => output.write(value);
  const stop = (error) => {
    stopped ||= error;
    controller.abort();
    if (active) {
      const pending = active;
      active = null;
      pending.value = "";
      pending.reject(stopped);
    }
  };
  const onSignal = () => stop(cancelled());
  const onError = () => stop(new SafeError("终端输入中断；操作已停止。"));
  const onData = (chunk) => {
    if (closed || stopped) return;
    const data = typeof chunk === "string" ? chunk : decoder.write(chunk);
    if (!data) return;
    if (data.includes("\u0003") || data.includes("\u0004")) {
      stop(cancelled());
      return;
    }
    if (!active) {
      stop(invalidInput());
      return;
    }
    // A pasted chunk ending in Enter cannot silently accept an answer. Also
    // reject bracketed paste/escape sequences and multiple line terminators.
    if (/[\r\n]/.test(data)) {
      if (!/^(?:\r\n|\r|\n)$/.test(data)) {
        stop(invalidInput());
        return;
      }
      const pending = active;
      active = null;
      write("\n");
      const answer = pending.value;
      pending.value = "";
      pending.resolve(answer);
      return;
    }
    for (const char of data) {
      if (char === "\u007f" || char === "\b") {
        if (active.value.length) {
          active.value = active.value.slice(0, -1);
          if (!active.hidden) write("\b \b");
        }
      } else if (
        /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(char)
      ) {
        stop(invalidInput());
        return;
      } else {
        if (active.value.length >= active.limit) {
          stop(invalidInput());
          return;
        }
        active.value += char;
        if (!active.hidden) write(char);
      }
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    if (active) {
      active.value = "";
      active.reject(cancelled());
      active = null;
    }
    input.removeListener("data", onData);
    input.removeListener("error", onError);
    input.removeListener("end", onError);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
      signals.removeListener(signal, onSignal);
    signals.removeListener("exit", close);
    try {
      input.setRawMode(wasRaw);
    } finally {
      // A fresh TTY has readableFlowing=null rather than an explicit pause.
      // Resuming it must not keep stdin's handle alive after the CLI ends.
      if (!wasFlowing) input.pause();
      write("\u001b[?2004l");
    }
  };
  const read = (prompt, hidden, limit) => {
    if (closed || stopped) return Promise.reject(stopped || cancelled());
    if (active) return Promise.reject(invalidInput());
    return new Promise((resolve, reject) => {
      active = { resolve, reject, hidden, limit, value: "" };
      write(prompt);
    });
  };
  try {
    input.setRawMode(true);
    input.on("data", onData);
    input.on("error", onError);
    input.on("end", onError);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
      signals.on(signal, onSignal);
    signals.on("exit", close);
    write("\u001b[?2004h");
    input.resume();
  } catch {
    close();
    throw new SafeError("无法开启隐蔽终端输入；操作已停止。");
  }
  return {
    isTTY: true,
    signal: controller.signal,
    write,
    readLine: (prompt) => read(prompt, false, 200),
    readHidden: (prompt) => read(prompt, true, 256),
    close,
  };
}

function cookieFrom(response, name, secure) {
  const raw =
    response.headers.getSetCookie?.() ??
    (response.headers.get("set-cookie") || "").split(/,(?=\s*[\w-]+=)/);
  const matches = raw.filter((line) => line.trim().startsWith(name + "="));
  if (matches.length !== 1) throw new SafeError("认证响应无效；操作已停止。");
  const parts = matches[0]
    .trim()
    .split(";")
    .map((part) => part.trim());
  const value = parts.shift().slice(name.length + 1);
  if (
    !/^[A-Za-z0-9._-]{1,2048}$/.test(value) ||
    !parts.some((part) => /^Path=\/$/i.test(part)) ||
    !parts.some((part) => /^HttpOnly$/i.test(part)) ||
    !parts.some((part) => /^SameSite=Strict$/i.test(part)) ||
    parts.some((part) => /^Domain=/i.test(part)) ||
    (secure && !parts.some((part) => /^Secure$/i.test(part)))
  )
    throw new SafeError("认证响应无效；操作已停止。");
  return `${name}=${value}`;
}

async function limitedText(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) throw new SafeError("服务响应无效；操作已停止。");
  const decoder = new TextDecoder();
  let text = "",
    count = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > limit) {
        await reader.cancel();
        throw new SafeError("服务响应无效；操作已停止。");
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}
async function json(response, limit = 262144) {
  try {
    return JSON.parse(await limitedText(response, limit));
  } catch {
    throw new SafeError("服务响应无效；操作已停止。");
  }
}
function loginCsrf(html) {
  const tokens = [];
  for (const tag of html.match(/<input\b[^>]*>/gi) || []) {
    const attrs = new Map();
    for (const match of tag.matchAll(
      /([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
    )) {
      const key = match[1].toLowerCase();
      if (attrs.has(key)) throw new SafeError("认证页面无效；操作已停止。");
      attrs.set(key, match[2] ?? match[3]);
    }
    if (attrs.get("name") === "csrfToken" && attrs.get("type") === "hidden")
      tokens.push(attrs.get("value"));
  }
  if (tokens.length !== 1 || !HEX_TOKEN.test(tokens[0]))
    throw new SafeError("认证页面无效；操作已停止。");
  return tokens[0];
}
function resetAccounts(data) {
  if (
    !Array.isArray(data?.accounts) ||
    data.accounts.length > 1000 ||
    !HEX_TOKEN.test(data.csrfToken)
  )
    throw new SafeError("账号列表无效；操作已停止。");
  const ids = new Set();
  const names = new Set();
  return data.accounts.filter((account) => {
    if (
      typeof account?.username === "string" &&
      PROTECTED.has(account.username.toLowerCase())
    )
      return false;
    if (
      typeof account?.id !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        account.id,
      ) ||
      typeof account.username !== "string" ||
      !/^[a-z0-9_]{1,32}$/.test(account.username) ||
      (account.role !== undefined && account.role !== "user") ||
      (account.studentEmail != null &&
        (typeof account.studentEmail !== "string" ||
          account.studentEmail.length > 254 ||
          !/^[\x20-\x7e]*$/.test(account.studentEmail))) ||
      ids.has(account.id.toLowerCase()) ||
      names.has(account.username)
    )
      throw new SafeError("账号列表无效；操作已停止。");
    ids.add(account.id.toLowerCase());
    names.add(account.username);
    return true;
  });
}

export async function runPasswordReset({
  io,
  fetch = globalThis.fetch,
  origin = DEFAULT_ORIGIN,
}) {
  let session = "",
    sessionCsrf = "",
    adminPassword = "",
    password = "",
    confirmation = "";
  let submissionStarted = false;
  let result;
  const request = async (
    path,
    { method = "GET", body, csrf, cookie, cleanup = false } = {},
  ) => {
    const headers = {
      Accept: "application/json, text/html",
      "Cache-Control": "no-store",
    };
    if (cookie) headers.Cookie = cookie;
    if (method === "POST") {
      headers.Origin = origin;
      headers["Sec-Fetch-Site"] = "same-origin";
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      if (csrf) headers["X-Workbench-CSRF"] = csrf;
    }
    const timeout = AbortSignal.timeout(cleanup ? 5000 : 15000);
    const signal =
      !cleanup && io?.signal ? AbortSignal.any([io.signal, timeout]) : timeout;
    const response = await fetch(origin + path, {
      method,
      headers,
      body,
      signal,
      redirect: "manual",
      cache: "no-store",
    });
    if (response.url && new URL(response.url).origin !== origin)
      throw new SafeError("服务响应来源无效；操作已停止。");
    return response;
  };
  try {
    origin = validateOrigin(origin);
    if (!io?.isTTY)
      throw new SafeError(
        "需要真实交互终端；不接受管道、文件重定向或后台输入。",
      );
    io.write(
      `密码重置工具 · ${origin}\n操作账号：provest\n密码输入不会显示。请勿录屏或共享终端。\n`,
    );
    adminPassword = await io.readHidden("provest 密码：");
    if (
      !adminPassword ||
      adminPassword.length > 256 ||
      /[\r\n\u0000-\u001f\u007f-\u009f]/.test(adminPassword)
    )
      throw invalidInput();
    const secure = origin.startsWith("https:");
    const prefix = secure ? "__Host-workbench" : "workbench-local";
    const page = await request("/auth/login");
    if (page.status !== 200)
      throw new SafeError("无法获取登录页面；请确认服务已安装重置功能。");
    const formCookie = cookieFrom(page, prefix + "-csrf", secure);
    const token = loginCsrf(await limitedText(page, 65536));
    if (formCookie.slice(formCookie.indexOf("=") + 1) !== token)
      throw new SafeError("认证页面无效；操作已停止。");
    const login = await request("/auth/login", {
      method: "POST",
      cookie: formCookie,
      body: new URLSearchParams({
        username: "provest",
        password: adminPassword,
        csrfToken: token,
      }),
    });
    adminPassword = "";
    if (login.status !== 303)
      throw new SafeError("provest 登录失败；请重新运行工具核对凭据。");
    session = cookieFrom(login, prefix, secure);
    const meResponse = await request("/auth/me", { cookie: session });
    if (meResponse.status !== 200)
      throw new SafeError("provest 会话验证失败；操作已停止。");
    const me = await json(meResponse, 8192);
    if (HEX_TOKEN.test(me.csrfToken)) sessionCsrf = me.csrfToken;
    if (
      me?.account?.canResetPasswords !== true ||
      (me.account.usernameNormalized ?? me.account.username).toLowerCase() !==
        "provest" ||
      !sessionCsrf
    )
      throw new SafeError(
        "需要服务端确认的 provest 密码重置权限；操作已停止。",
      );
    const accountsResponse = await request("/auth/reset-accounts", {
      cookie: session,
    });
    if (accountsResponse.status !== 200)
      throw new SafeError("无法获取可重置账号；请确认权限及服务版本。");
    const data = await json(accountsResponse);
    const accounts = resetAccounts(data);
    if (data.csrfToken !== sessionCsrf)
      throw new SafeError("会话校验失败；操作已停止。");
    if (!accounts.length) throw new SafeError("没有可重置的普通账号。", true);
    io.write("\n可重置的普通账号（邮箱未经验证，只作参考）：\n");
    accounts.forEach((account, index) => {
      io.write(
        `${index + 1}. ${account.username}\n   ID：${account.id}\n   邮箱：${account.studentEmail || "未填写"}\n`,
      );
    });
    const selection = await io.readLine("选择序号（直接回车取消）：");
    if (
      !/^[1-9][0-9]{0,3}$/.test(selection) ||
      !accounts[Number(selection) - 1]
    )
      throw cancelled();
    const target = accounts[Number(selection) - 1];
    io.write(
      `\n目标：${target.username}\nID：${target.id}\n邮箱（未经验证）：${target.studentEmail || "未填写"}\n`,
    );
    if (
      (await io.readLine(
        "管理员已独立核实账号本人身份？输入 VERIFIED 继续：",
      )) !== "VERIFIED"
    )
      throw cancelled();
    if (
      (await io.readLine("请原样输入目标 ID、一个空格、用户名以确认：")) !==
      `${target.id} ${target.username}`
    )
      throw new SafeError("目标确认不一致；未提交重置。", true);
    io.write("请由账号本人接管键盘。新密码须为 8–128 个可打印 ASCII 字符。\n");
    password = await io.readHidden("本人输入新密码：");
    if (!/^[\x20-\x7e]{8,128}$/.test(password))
      throw new SafeError("新密码格式无效；未提交重置。");
    confirmation = await io.readHidden("本人再次输入新密码：");
    if (confirmation !== password)
      throw new SafeError("两次密码不一致；未提交重置。");
    io.write("提交后将原子替换密码哈希，并撤销该账号全部旧会话及重置链接。\n");
    if (
      (await io.readLine("本人确认提交？输入 RESET（直接回车取消）：")) !==
      "RESET"
    )
      throw cancelled();
    submissionStarted = true;
    const response = await request("/auth/password-reset", {
      method: "POST",
      cookie: session,
      csrf: sessionCsrf,
      body: new URLSearchParams({
        id: target.id,
        username: target.username,
        password,
        confirmPassword: confirmation,
      }),
    });
    password = "";
    confirmation = "";
    if (response.status !== 200 || (await json(response, 8192))?.ok !== true)
      throw new SafeError(
        "服务未确认重置结果；请通过网页核验，不要假定提交成功或重复提交。",
      );
    io.write("密码重置成功；该账号旧会话及重置链接已撤销。\n");
    result = { status: "success", exitCode: 0 };
  } catch (error) {
    const message =
      error instanceof SafeError
        ? error.message
        : submissionStarted
          ? "服务未确认重置结果；请通过网页核验，不要假定提交成功或重复提交。"
          : "操作失败；请核对连接、权限及服务版本后重新运行。";
    io?.write?.(message + "\n");
    result = {
      status:
        error instanceof SafeError && error.cancelled ? "cancelled" : "failed",
      exitCode: error instanceof SafeError && error.cancelled ? 0 : 1,
    };
  } finally {
    adminPassword = "";
    password = "";
    confirmation = "";
    if (session && sessionCsrf) {
      try {
        const response = await request("/auth/logout", {
          method: "POST",
          cookie: session,
          csrf: sessionCsrf,
          cleanup: true,
        });
        if (response.status !== 303) throw new Error();
      } catch {
        io?.write?.("管理员退出未获服务确认；请在网页中退出管理员会话。\n");
      }
    } else if (session) {
      io?.write?.("管理员退出未获服务确认；请在网页中退出管理员会话。\n");
    }
    session = "";
    sessionCsrf = "";
    io?.close?.();
  }
  return result;
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  ioFactory = createTerminalIO,
  fetch = globalThis.fetch,
  write = (message) => process.stdout.write(message),
} = {}) {
  try {
    const options = parseArguments(argv);
    if (options.help) {
      write(HELP);
      return 0;
    }
    if (
      Object.keys(env).some((key) =>
        /^(?:(?:UNNC_(?:RESET|PASSWORD_RESET)|PASSWORD_RESET|WORKBENCH)(?:_[A-Z]+)*_(?:PASSWORD|TOKEN|USERNAME|SESSION|SECRET)|ADMIN_PASSWORD|RESET_PASSWORD|RESET_TOKEN)$/i.test(
          key,
        ),
      ) ||
      env.NODE_DEBUG
    )
      throw new SafeError(
        "不接受凭据环境变量或网络调试日志；请移除后在交互终端运行。",
      );
    const io = ioFactory();
    return (await runPasswordReset({ io, fetch, origin: options.origin }))
      .exitCode;
  } catch (error) {
    write(
      (error instanceof SafeError
        ? error.message
        : "工具无法启动；请核对 Node 版本及交互终端。") + "\n",
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await main();
