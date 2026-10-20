import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  createTerminalIO,
  main,
  parseArguments,
  runPasswordReset,
  validateOrigin,
} from "../scripts/password-reset.mjs";

// All identities and secrets here are synthetic. fetch is always injected.
const ORIGIN = "https://synthetic-reset.invalid";
const ID = "00000000-0000-4000-8000-000000000001";
const USERNAME = "synthetic_01";
const ADMIN_PASSWORD = "Synthetic-admin-password";
const PASSWORD = "Synthetic-new-password";
const CSRF = "a".repeat(64);
const FORM = "b".repeat(64);
const SESSION = "Synthetic-session-token";
const ACCOUNT = {
  id: ID,
  username: USERNAME,
  studentEmail: "synthetic@example.invalid",
  createdAt: 0,
};
const SECRETS = [
  ADMIN_PASSWORD,
  PASSWORD,
  CSRF,
  FORM,
  SESSION,
  "$scrypt$synthetic-hash",
];
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
function fixture({
  answers,
  accounts = [ACCOUNT],
  overrides = {},
  origin = ORIGIN,
} = {}) {
  const queue = answers || [
    ADMIN_PASSWORD,
    "1",
    "VERIFIED",
    `${ID} ${USERNAME}`,
    PASSWORD,
    PASSWORD,
    "RESET",
  ];
  let output = "",
    closed = 0;
  const prompts = [],
    calls = [];
  const io = {
    isTTY: true,
    write: (text) => {
      output += text;
    },
    readLine: async (prompt) => {
      prompts.push({ prompt, hidden: false });
      assert.ok(
        queue.length,
        "every visible prompt requires a separately supplied answer",
      );
      return queue.shift();
    },
    readHidden: async (prompt) => {
      prompts.push({ prompt, hidden: true });
      assert.ok(
        queue.length,
        "every hidden prompt requires a separately supplied answer",
      );
      return queue.shift();
    },
    close: () => {
      closed++;
    },
  };
  const fetch = async (url, options) => {
    assert.equal(new URL(url).origin, origin);
    assert.equal(options.redirect, "manual");
    assert.equal(options.cache, "no-store");
    const path = new URL(url).pathname;
    const method = options.method;
    calls.push({ path, method, headers: options.headers, body: options.body });
    if (overrides[method + " " + path])
      return overrides[method + " " + path](options);
    const prefix = origin.startsWith("https:")
      ? "__Host-workbench"
      : "workbench-local";
    const attributes = `; Path=/; HttpOnly; ${origin.startsWith("https:") ? "Secure; " : ""}SameSite=Strict`;
    if (path === "/auth/login" && method === "GET")
      return new Response(
        `<form><input type="hidden" name="csrfToken" value="${FORM}"></form>`,
        { headers: { "Set-Cookie": `${prefix}-csrf=${FORM}${attributes}` } },
      );
    if (path === "/auth/login" && method === "POST") {
      assert.equal(options.body.get("username"), "provest");
      assert.equal(options.body.get("password"), ADMIN_PASSWORD);
      assert.equal(options.body.get("csrfToken"), FORM);
      assert.equal(options.headers.Cookie, `${prefix}-csrf=${FORM}`);
      assert.equal(options.headers.Origin, origin);
      assert.equal(options.headers["Sec-Fetch-Site"], "same-origin");
      return new Response(null, {
        status: 303,
        headers: {
          Location: "/",
          "Set-Cookie": `${prefix}=${SESSION}${attributes}`,
        },
      });
    }
    assert.equal(options.headers.Cookie, `${prefix}=${SESSION}`);
    if (path === "/auth/me")
      return json({
        account: {
          role: "user",
          username: "provest",
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          canResetPasswords: true,
        },
        csrfToken: CSRF,
      });
    if (path === "/auth/reset-accounts")
      return json({ accounts, csrfToken: CSRF });
    if (path === "/auth/password-reset") {
      assert.equal(options.headers["X-Workbench-CSRF"], CSRF);
      assert.equal(options.headers.Origin, origin);
      assert.equal(options.headers["Sec-Fetch-Site"], "same-origin");
      assert.equal(
        options.headers["Content-Type"],
        "application/x-www-form-urlencoded",
      );
      assert.deepEqual(
        [...options.body.keys()],
        ["id", "username", "password", "confirmPassword"],
      );
      assert.equal(options.body.get("id"), ID);
      assert.equal(options.body.get("username"), USERNAME);
      assert.equal(options.body.get("password"), PASSWORD);
      assert.equal(options.body.get("confirmPassword"), PASSWORD);
      return json({ ok: true });
    }
    if (path === "/auth/logout") {
      assert.equal(options.headers["X-Workbench-CSRF"], CSRF);
      assert.equal(options.headers.Origin, origin);
      return new Response(null, { status: 303 });
    }
    assert.fail("unexpected route");
  };
  return {
    io,
    fetch,
    origin,
    calls,
    prompts,
    get output() {
      return output;
    },
    get closed() {
      return closed;
    },
    async run() {
      return runPasswordReset({ io, fetch, origin });
    },
  };
}
function assertNoSecrets(output) {
  for (const secret of SECRETS)
    assert.equal(
      output.includes(secret),
      false,
      "terminal output excludes synthetic credentials, tokens and hashes",
    );
}
function assertNoReset(f) {
  assert.equal(
    f.calls.some((call) => call.path === "/auth/password-reset"),
    false,
  );
  assert.equal(f.calls.at(-1).path, "/auth/logout");
  assert.equal(f.closed, 1);
  assertNoSecrets(f.output);
}

test("owner-confirmed reset uses authenticated, origin-bound POST and logs out", async () => {
  const f = fixture();
  assert.deepEqual(await f.run(), { status: "success", exitCode: 0 });
  assert.deepEqual(
    f.calls.map((call) => call.method + " " + call.path),
    [
      "GET /auth/login",
      "POST /auth/login",
      "GET /auth/me",
      "GET /auth/reset-accounts",
      "POST /auth/password-reset",
      "POST /auth/logout",
    ],
  );
  assert.deepEqual(
    f.prompts.map((prompt) => prompt.hidden),
    [true, false, false, false, true, true, false],
  );
  assert.ok(f.output.includes(ID));
  assert.ok(f.output.includes("邮箱（未经验证）"));
  assert.ok(f.output.includes("密码重置成功"));
  assertNoSecrets(f.output);
  assert.equal(f.closed, 1);
});

test("exact loopback synthetic preview uses only local cookie names", async () => {
  const f = fixture({ origin: "http://127.0.0.1:43119" });
  assert.equal((await f.run()).status, "success");
  assertNoSecrets(f.output);
});

test("existing short and long ordinary usernames remain selectable", async () => {
  for (const username of ["s", "synthetic_legacy_username_32char"]) {
    const f = fixture({
      accounts: [{ ...ACCOUNT, username }],
      answers: [
        ADMIN_PASSWORD,
        "1",
        "VERIFIED",
        `${ID} ${username}`,
        PASSWORD,
        PASSWORD,
        "RESET",
      ],
      overrides: {
        "POST /auth/password-reset": (options) => {
          assert.equal(options.body.get("username"), username);
          assert.equal(options.body.get("id"), ID);
          return json({ ok: true });
        },
      },
    });
    assert.equal((await f.run()).status, "success");
    assertNoSecrets(f.output);
  }
});

test("legal registration email symbols do not prevent safe account selection", async () => {
  const studentEmail = "synthetic!#$%&'*+/=?^`{|}~@example.invalid";
  const f = fixture({ accounts: [{ ...ACCOUNT, studentEmail }] });
  assert.equal((await f.run()).status, "success");
  assert.ok(f.output.includes(studentEmail));
  assertNoSecrets(f.output);
});

for (const [name, answers] of [
  ["blank target", [ADMIN_PASSWORD, ""]],
  ["out-of-list target", [ADMIN_PASSWORD, "2"]],
  ["identity not verified", [ADMIN_PASSWORD, "1", ""]],
  [
    "wrong stable ID",
    [ADMIN_PASSWORD, "1", "VERIFIED", `${ID.slice(0, -1)}2 ${USERNAME}`],
  ],
  ["wrong username", [ADMIN_PASSWORD, "1", "VERIFIED", `${ID} someone_else`]],
  [
    "blank final confirmation",
    [
      ADMIN_PASSWORD,
      "1",
      "VERIFIED",
      `${ID} ${USERNAME}`,
      PASSWORD,
      PASSWORD,
      "",
    ],
  ],
]) {
  test(`${name} cancels before mutation and ends administrator session`, async () => {
    const f = fixture({ answers });
    assert.equal((await f.run()).status, "cancelled");
    assertNoReset(f);
  });
}

test("password mismatch stops before submission", async () => {
  const f = fixture({
    answers: [
      ADMIN_PASSWORD,
      "1",
      "VERIFIED",
      `${ID} ${USERNAME}`,
      PASSWORD,
      "Synthetic-other-password",
    ],
  });
  assert.equal((await f.run()).status, "failed");
  assert.ok(f.output.includes("两次密码不一致"));
  assertNoReset(f);
});
for (const [name, password] of [
  ["too short", "short"],
  ["too long", "x".repeat(129)],
  ["non-ASCII", "Password中文"],
  ["newline", "Password\nline"],
  ["tab", "Password\tline"],
]) {
  test(`${name} password never reaches mutation`, async () => {
    const f = fixture({
      answers: [ADMIN_PASSWORD, "1", "VERIFIED", `${ID} ${USERNAME}`, password],
    });
    assert.equal((await f.run()).status, "failed");
    assertNoReset(f);
  });
}

test("reserved roles cannot be selected even if included by a faulty server", async () => {
  const accounts = ["admin", "preview"].map((username) => ({
    ...ACCOUNT,
    username,
  }));
  const f = fixture({ accounts, answers: [ADMIN_PASSWORD] });
  assert.equal((await f.run()).status, "cancelled");
  assert.equal(f.prompts.length, 1);
  assertNoReset(f);
});

for (const accounts of [
  [{ ...ACCOUNT, studentEmail: "malicious\u001b[31m@example.invalid" }],
  [{ ...ACCOUNT, id: "bad\nID" }],
  [ACCOUNT, ACCOUNT],
  [{ ...ACCOUNT, role: "admin" }],
]) {
  test("malformed, duplicate or non-user account response fails closed", async () => {
    const f = fixture({ accounts, answers: [ADMIN_PASSWORD] });
    assert.equal((await f.run()).status, "failed");
    assertNoReset(f);
  });
}

test("server must confirm provest reset permission; a normal account cannot list or reset", async () => {
  const f = fixture({
    overrides: {
      "GET /auth/me": () =>
        json({
          account: { role: "user", username: USERNAME },
          csrfToken: CSRF,
        }),
    },
  });
  assert.equal((await f.run()).status, "failed");
  assert.equal(
    f.calls.some((call) => call.path === "/auth/reset-accounts"),
    false,
  );
  assertNoReset(f);
});

test("CLI refuses admin and provestx even when a response claims reset permission", async () => {
  for (const username of ["admin", "provestx"]) {
    const f = fixture({
      overrides: {
        "GET /auth/me": () =>
          json({
            account: { role: "admin", username, canResetPasswords: true },
            csrfToken: CSRF,
          }),
      },
    });
    assert.equal((await f.run()).status, "failed");
    assert.equal(
      f.calls.some((call) => call.path === "/auth/reset-accounts"),
      false,
    );
    assertNoReset(f);
  }
});

test("static reset error output never prints remote error bodies or network exceptions", async () => {
  for (const respond of [
    () => json({ error: SECRETS.join(" ") }, 503),
    () => {
      throw new Error(SECRETS.join(" "));
    },
    () => json({ ok: true, details: SECRETS.join(" ") }, 500),
  ]) {
    const f = fixture({ overrides: { "POST /auth/password-reset": respond } });
    assert.equal((await f.run()).status, "failed");
    assert.ok(f.output.includes("服务未确认重置结果"));
    assert.equal(f.calls.at(-1).path, "/auth/logout");
    assertNoSecrets(f.output);
  }
});

test("failed logout emits a fixed message without remote diagnostics", async () => {
  const f = fixture({
    overrides: {
      "POST /auth/logout": () => {
        throw new Error(SECRETS.join(" "));
      },
    },
  });
  assert.equal((await f.run()).status, "success");
  assert.ok(f.output.includes("管理员退出未获服务确认"));
  assertNoSecrets(f.output);
  assert.equal(f.closed, 1);
});

test("an unavailable post-login CSRF leaves a clear, fixed cleanup status", async () => {
  const f = fixture({
    overrides: {
      "GET /auth/me": () => {
        throw new Error(SECRETS.join(" "));
      },
    },
  });
  assert.equal((await f.run()).status, "failed");
  assert.ok(f.output.includes("管理员退出未获服务确认"));
  assertNoSecrets(f.output);
  assert.equal(f.closed, 1);
});

test("login redirects stay manual; duplicate, insecure or mismatched cookie nonce fails closed", async () => {
  const malformed = [
    `${FORM}; Path=/; HttpOnly; SameSite=Strict`,
    `${FORM}; Path=/; HttpOnly; Secure; SameSite=Strict; Domain=synthetic-reset.invalid`,
    `${CSRF}; Path=/; HttpOnly; Secure; SameSite=Strict`,
  ];
  for (const value of malformed) {
    const f = fixture({
      overrides: {
        "GET /auth/login": () =>
          new Response(
            `<input type="hidden" name="csrfToken" value="${FORM}">`,
            { headers: { "Set-Cookie": `__Host-workbench-csrf=${value}` } },
          ),
      },
    });
    assert.equal((await f.run()).status, "failed");
    assert.equal(f.calls.length, 1);
    assertNoSecrets(f.output);
  }
  const f = fixture({
    overrides: {
      "GET /auth/login": () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://elsewhere.invalid/" },
        }),
    },
  });
  assert.equal((await f.run()).status, "failed");
  assert.equal(f.calls.length, 1);
});

test("only canonical HTTPS origins and exact loopback HTTP origins are accepted", () => {
  for (const value of [
    ORIGIN,
    ORIGIN + "/",
    "http://localhost:43210",
    "http://127.0.0.1:43210",
    "http://[::1]:43210",
  ])
    assert.equal(validateOrigin(value), value.replace(/\/$/, ""));
  for (const value of [
    "http://remote.invalid",
    "https://user:pass@example.invalid",
    "https://@example.invalid",
    ORIGIN + "/auth/login",
    ORIGIN + "?",
    ORIGIN + "?token=secret",
    ORIGIN + "#",
    " " + ORIGIN,
    "https://example.invalid\\path",
    "http://127.1:43210",
    "http://2130706433:43210",
    "http://localhost.evil.invalid:43210",
    "file:///tmp/reset",
  ])
    assert.throws(() => validateOrigin(value));
});

test("argv, credential environments and non-TTY input are rejected without network", async () => {
  let fetches = 0,
    factories = 0,
    output = "";
  const options = {
    fetch: async () => {
      fetches++;
      throw new Error();
    },
    write: (text) => {
      output += text;
    },
    ioFactory: () => {
      factories++;
      throw new Error();
    },
    env: {},
  };
  for (const argv of [
    ["--password", PASSWORD],
    ["--username", USERNAME],
    ["--token", CSRF],
    ["--origin", ORIGIN, "extra"],
    ["--help", PASSWORD],
  ]) {
    assert.equal(await main({ ...options, argv }), 1);
  }
  for (const env of [
    { WORKBENCH_ADMIN_PASSWORD: ADMIN_PASSWORD },
    { UNNC_PASSWORD_RESET_TOKEN: CSRF },
    { RESET_PASSWORD: PASSWORD },
    { NODE_DEBUG: "http" },
  ])
    assert.equal(await main({ ...options, argv: [], env }), 1);
  assert.equal(factories, 0);
  assert.equal(fetches, 0);
  assertNoSecrets(output);
  assert.throws(() => parseArguments(["--origin"]));
  const io = {
    isTTY: false,
    write: (text) => {
      output += text;
    },
    close: () => {},
  };
  assert.equal(
    (await runPasswordReset({ io, fetch: options.fetch })).status,
    "failed",
  );
  assert.equal(fetches, 0);
  assert.throws(() =>
    createTerminalIO({ input: new PassThrough(), output: new PassThrough() }),
  );
  const child = spawnSync(process.execPath, ["scripts/password-reset.mjs"], {
    cwd: new URL("..", import.meta.url),
    input: PASSWORD + "\n",
    encoding: "utf8",
    env: { PATH: process.env.PATH },
  });
  assert.equal(child.status, 1);
  assert.ok(child.stdout.includes("需要真实交互终端"));
  assertNoSecrets(child.stdout + child.stderr);
});

function terminal({ flowing } = {}) {
  const input = new PassThrough(),
    output = new PassThrough(),
    signals = new EventEmitter();
  if (flowing === true) input.resume();
  else if (flowing === false) input.pause();
  const originalFlow = input.readableFlowing;
  let text = "";
  const rawModes = [];
  input.isTTY = output.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (value) => {
    input.isRaw = value;
    rawModes.push(value);
  };
  output.on("data", (chunk) => {
    text += chunk.toString();
  });
  const io = createTerminalIO({ input, output, signals });
  const type = (value) => {
    for (const char of value) input.write(char);
  };
  return {
    io,
    input,
    signals,
    rawModes,
    originalFlow,
    type,
    get text() {
      return text;
    },
  };
}

test("closing a fresh null-flow TTY pauses stdin so the process can exit", () => {
  const t = terminal();
  assert.equal(t.originalFlow, null);
  assert.equal(t.input.readableFlowing, true);
  t.io.close();
  assert.equal(t.input.isPaused(), true);
  assert.equal(t.input.readableFlowing, false);
});

test("closing preserves previously flowing or explicitly paused input", () => {
  for (const flowing of [true, false]) {
    const t = terminal({ flowing });
    assert.equal(t.originalFlow, flowing);
    t.io.close();
    assert.equal(t.input.readableFlowing, flowing);
    assert.equal(t.input.isPaused(), !flowing);
  }
});

test("raw TTY hides password, supports backspace and restores mode and listeners", async () => {
  const t = terminal();
  const answer = t.io.readHidden("Hidden: ");
  t.type("Synthetic-secreX\u007ft");
  t.input.write("\r");
  assert.equal(await answer, "Synthetic-secret");
  assert.equal(t.text.includes("Synthetic-secret"), false);
  const visible = t.io.readLine("Confirm: ");
  t.type("VERIFY");
  t.input.write("\r");
  assert.equal(await visible, "VERIFY");
  assert.ok(t.text.includes("VERIFY"));
  t.io.close();
  t.io.close();
  assert.deepEqual(t.rawModes, [true, false]);
  assert.equal(t.input.listenerCount("data"), 0);
  assert.equal(t.signals.listenerCount("SIGINT"), 0);
  assert.ok(t.text.endsWith("\u001b[?2004l"));
});

test("the complete reset flow works through a raw TTY without displaying either password", async () => {
  const t = terminal();
  const f = fixture();
  const running = runPasswordReset({
    io: t.io,
    fetch: f.fetch,
    origin: ORIGIN,
  });
  const enter = async (prompt, answer) => {
    for (let attempt = 0; !t.text.includes(prompt) && attempt < 100; attempt++)
      await new Promise((resolve) => setImmediate(resolve));
    assert.ok(
      t.text.includes(prompt),
      "next prompt must appear before supplying its answer",
    );
    t.type(answer);
    t.input.write("\r");
  };
  await enter("provest 密码：", ADMIN_PASSWORD);
  await enter("选择序号", "1");
  await enter("输入 VERIFIED", "VERIFIED");
  await enter("请原样输入目标 ID", `${ID} ${USERNAME}`);
  await enter("本人输入新密码：", PASSWORD);
  await enter("本人再次输入新密码：", PASSWORD);
  await enter("输入 RESET", "RESET");
  assert.equal((await running).status, "success");
  assert.equal(f.calls.at(-1).path, "/auth/logout");
  assertNoSecrets(t.text);
  assert.deepEqual(t.rawModes, [true, false]);
});

for (const [name, chunk] of [
  ["pasted multiple lines", "Synthetic-secret\nRESET\n"],
  ["pasted line with Enter", "Synthetic-secret\n"],
  ["bracketed paste", "\u001b[200~Synthetic-secret\u001b[201~"],
  ["escape", "\u001b[A"],
  ["tab", "Synthetic\tsecret"],
  ["Ctrl-C", "\u0003"],
]) {
  test(`raw TTY rejects ${name} and restores the terminal`, async () => {
    const t = terminal();
    const answer = t.io.readHidden("Hidden: ");
    t.input.write(chunk);
    await assert.rejects(answer);
    assert.equal(t.io.signal.aborted, true);
    t.io.close();
    assert.deepEqual(t.rawModes, [true, false]);
    assert.equal(t.text.includes("Synthetic-secret"), false);
  });
}

test("queued data between prompts never auto-confirms the next step", async () => {
  const t = terminal();
  const answer = t.io.readHidden("Hidden: ");
  t.type("Synthetic-secret");
  t.input.write("\r");
  t.input.write("RESET");
  assert.equal(await answer, "Synthetic-secret");
  await assert.rejects(t.io.readLine("Commit: "));
  t.io.close();
  assert.deepEqual(t.rawModes, [true, false]);
  assert.equal(t.text.includes("Synthetic-secret"), false);
  assert.equal(t.text.includes("RESET"), false);
});

test("signal and terminal error paths restore raw mode and reject pending input", async () => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "error"]) {
    const t = terminal();
    const answer = t.io.readHidden("Hidden: ");
    t.type("Synthetic-secret");
    if (signal === "error") t.input.emit("error", new Error(SECRETS.join(" ")));
    else t.signals.emit(signal);
    await assert.rejects(answer);
    t.io.close();
    assert.deepEqual(t.rawModes, [true, false]);
    assert.equal(t.text.includes("Synthetic-secret"), false);
  }
});

test("standalone help needs no credentials or interactive terminal", async () => {
  let output = "",
    created = false;
  assert.equal(
    await main({
      argv: ["--help"],
      env: {},
      write: (value) => {
        output += value;
      },
      ioFactory: () => {
        created = true;
      },
    }),
    0,
  );
  assert.equal(created, false);
  assert.ok(output.includes("--origin"));
  assertNoSecrets(output);
});

test("CLI does not write files, run commands or access cloud administration credentials", async () => {
  const source = await readFile(
    new URL("../scripts/password-reset.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /node:(?:fs|child_process)|writeFile|appendFile|console\.|CLOUDFLARE_API_TOKEN|process\.env\.[A-Z_]+/,
  );
});
