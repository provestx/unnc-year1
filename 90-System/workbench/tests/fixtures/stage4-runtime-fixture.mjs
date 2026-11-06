// Explicit disposable synthetic identities; real public auth and local D1.
import { stage3Fixture, ALICE, BOB } from "./stage3-runtime-fixture.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
export { ALICE, BOB } from "./stage3-runtime-fixture.mjs";
export const SYNTHETIC_PASSWORDS = Object.freeze({
  owner: "SYNTHETIC_OWNER_PASSWORD_ONLY",
  alice: "SYNTHETIC_ALICE_PASSWORD_ONLY",
  bob: "SYNTHETIC_BOB_PASSWORD_ONLY",
});
export async function stage4Fixture(t, options = {}) {
  const origin = options.origin ?? "http://127.0.0.1";
  let clock = null;
  const ownerBridge = {
    mode: "isolated-development",
    bindingRevision: "owner-" + crypto.randomUUID(),
    formerProvestAccountId: ALICE,
    destinyAccountId: BOB,
    evidenceRef: "synthetic:stage4-verified-stable-identities",
  };
  let activation;
  const f = await stage3Fixture(t, {
    ...options,
    origin,
    ownerPreview: false,
    runtimeOptions: {
      legacyOwnerBridge: ownerBridge,
      accountLifecycle: { syntheticAccountIds: [ALICE, BOB] },
      ...options.runtimeOptions,
    },
    moduleOptions: {
      materialLifecycle: { now: () => (clock ? new Date(clock) : new Date()) },
    },
    async beforeRuntime({ env, DB, run, api }) {
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await DB.prepare(sql).run();
      env.LOGIN_PASSWORD_HASH = await api.tokenHash(SYNTHETIC_PASSWORDS.owner);
      await run(
        "UPDATE auth_users SET username='provest',password_hash=? WHERE id=?",
        await api.hashPassword(SYNTHETIC_PASSWORDS.alice),
        ALICE,
      );
      await run(
        "UPDATE account_profiles SET display_username='Provest' WHERE user_id=?",
        ALICE,
      );
      await run(
        "UPDATE auth_users SET password_hash=? WHERE id=?",
        await api.hashPassword(SYNTHETIC_PASSWORDS.bob),
        BOB,
      );
      api.bindLegacyOwnerBridge(DB, ownerBridge);
      const beforeActivation = await options.beforeActivation?.({
        DB,
        run,
        api,
      });
      activation = await api.activateLegacyOwnerBridge(DB, {
        operationId: crypto.randomUUID(),
        expectedFormerLogin: "provest",
        expectedFormerDisplay:
          beforeActivation?.expectedFormerDisplay === undefined
            ? "Provest"
            : beforeActivation.expectedFormerDisplay,
        expectedDestinyDisplay:
          beforeActivation?.expectedDestinyDisplay === undefined
            ? "Destinyrr"
            : beforeActivation.expectedDestinyDisplay,
      });
      await options.beforeRuntime?.({ env, DB, run, api });
    },
  });
  async function login(username, password) {
    let loginEmail = username;
    if (options.emailLogin && username.toLowerCase() !== "provest") {
      const user = await f.DB.prepare(
        "SELECT student_email FROM auth_users WHERE lower(username)=?",
      )
        .bind(username.toLowerCase())
        .first();
      loginEmail = user?.student_email ?? username;
    }
    const page = await f.api.cloudRequest(
      new Request(origin + "/auth/login"),
      f.env,
    );
    const html = await page.text();
    if (page.status !== 200)
      throw Error("Synthetic login form unavailable: " + page.status);
    const nonce = html.match(/name="csrfToken" value="([^"]+)"/)?.[1];
    if (!nonce) throw Error("Synthetic login form nonce missing");
    const formCookie = page.headers.get("Set-Cookie").split(";")[0];
    const response = await f.api.cloudRequest(
      new Request(origin + "/auth/login", {
        method: "POST",
        headers: {
          Cookie: formCookie,
          Origin: origin,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          ...(options.emailLogin ? { loginEmail } : { username }),
          password,
          csrfToken: nonce,
          returnTo: "/",
        }),
      }),
      f.env,
    );
    const rawCookie =
      response.headers
        .get("Set-Cookie")
        ?.match(/workbench-local=v2\.[a-f0-9]{64}/)?.[0] ?? null;
    const token = rawCookie?.split("=")[1];
    return {
      response,
      rawCookie,
      csrfToken: token ? await f.api.tokenHash("csrf:" + token) : null,
    };
  }
  const owner = await login("provest", SYNTHETIC_PASSWORDS.owner);
  if (owner.response.status !== 303 || !owner.rawCookie)
    throw Error("Synthetic owner login failed: " + owner.response.status);
  async function request(actor, route, opts = {}) {
    if (typeof actor !== "string" || !actor.startsWith("workbench-local="))
      return f.request(actor, route, opts);
    const token = actor.slice("workbench-local=".length);
    return f.request(ALICE, route, {
      ...opts,
      headers: {
        Cookie: actor,
        ...(opts.method === "POST"
          ? { "X-Workbench-CSRF": await f.api.tokenHash("csrf:" + token) }
          : {}),
        ...opts.headers,
      },
    });
  }
  return {
    ...f,
    get sendCount() {
      return f.sendCount;
    },
    activation,
    ownerBridge,
    login,
    request,
    call: async (actor, route, opts) =>
      f.api.cloudRequest(await request(actor, route, opts), f.env),
    passwords: SYNTHETIC_PASSWORDS,
    ownerToken: owner.rawCookie.split("=")[1],
    ownerCookie: owner.rawCookie,
    lifecycleClock: (value) => {
      clock = value === null ? null : new Date(value).toISOString();
    },
  };
}
