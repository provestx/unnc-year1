import {
  revalidateAcceptedLearning,
  acceptedLearningChecks,
} from "../learning/background-authority";
import {
  STAGE2_ROUTES,
  isLegacyOwnerPrincipal,
  CONTRACT_VERSION,
  uuid,
  type Capability,
  type ContractError,
  type IdentityPort,
  type RouteSpec,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  validAccountCsrf,
  mutationOrigin,
  resolveAccountIdentity,
  identityAuthorityRow,
  tokenHash,
  type AccountEnv,
  type Identity,
} from "../accounts";
import {
  AccessError,
  assertAccessReadActive,
  readAccountAuthority,
  rememberAccountAuthorityRow,
  type AccountPrincipal,
} from "./grants";
import { accountLifecycleChecks } from "./account-lifecycle";
import {
  assertMaintenanceOpen,
  hasReleaseMaintenance,
  maintenanceOpenChecks,
  maintenanceSnapshot,
} from "./release-maintenance";
import {
  readLegacyOwnerBinding,
  principalFromLegacyOwner,
  legacyOwnerBindingChecks,
  LegacyOwnerError,
  type LegacyOwnerPrincipal,
} from "./legacy-owner";
export { AccessError } from "./grants";
export type { AccountPrincipal } from "./grants";

export type AccessIdentityPort = IdentityPort & {
  revalidateLegacyOwner(
    principal: TrustedPrincipal,
  ): Promise<LegacyOwnerPrincipal>;
  legacyOwnerTransactionChecks(
    principal: TrustedPrincipal,
  ): Promise<
    readonly { sql: string; bindings: readonly (string | number | null)[] }[]
  >;
  revalidateBusiness(
    principal: TrustedPrincipal,
    capability?: Capability,
  ): Promise<AccountPrincipal | LegacyOwnerPrincipal>;
  revalidate(
    principal: TrustedPrincipal,
    capability?: Capability,
    signal?: AbortSignal,
  ): Promise<AccountPrincipal>;
  transactionChecks(
    principal: TrustedPrincipal,
    signal?: AbortSignal,
  ): Promise<
    readonly {
      sql: string;
      bindings: readonly (string | number | null)[];
    }[]
  >;
};
type Context = { request: Request; identity: Identity };
type IdentityOptions = {
  readOnly?: boolean;
  legacyRole?: (
    request: Request,
    secret: string,
  ) => Promise<"admin" | "preview" | null>;
};
const MAX_JSON = 64 * 1024;
const MAX_UPLOAD = 21 * 1024 * 1024;
const MAX_CONFIRMATION = 2 * 1024 * 1024;
// The coordinator/B must use this same ceiling while counting actual bytes;
// a declared Content-Length is only a pre-body check, never a streaming limit.
export function stage2BodyLimit(route: RouteSpec): number {
  if (route.path === "/api/local/v2/intake/upload") return MAX_UPLOAD;
  if (route.path === "/api/local/v2/intake/large-part") return 5 * 1024 * 1024;
  if (route.path === "/api/local/v2/intake/confirm") return MAX_CONFIRMATION;
  return MAX_JSON;
}
export function stage2Route(request: Request): RouteSpec {
  const path = new URL(request.url).pathname;
  const route = STAGE2_ROUTES.find(
    (item) => item.path === path && item.method === request.method,
  );
  if (!route || path.includes("%")) throw new AccessError("NOT_FOUND", 404);
  return route;
}
export function checkBodyLimit(request: Request, limit: number) {
  const length = request.headers.get("Content-Length");
  if (length === null) return;
  if (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))
    throw new AccessError("INVALID_INPUT", 413);
  if (Number(length) > limit) throw new AccessError("INVALID_INPUT", 413);
}
export function accessErrorResponse(error: unknown): Response {
  const known =
    error instanceof AccessError
      ? error
      : new AccessError("UNAVAILABLE", 503, true);
  const body: ContractError = {
    contractVersion: CONTRACT_VERSION,
    error: {
      code: known.code,
      retryable: known.retryable,
      requestId: known.requestId,
    },
  };
  return Response.json(body, {
    status: known.status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function createIdentityPort(
  env: AccountEnv,
  options: IdentityOptions = {},
): AccessIdentityPort {
  // Tokens and original requests stay server-only. Client-constructed principal
  // objects (even a byte-for-byte copy) are not evidence of authentication.
  const contexts = new WeakMap<TrustedPrincipal, Context>();
  const authenticate = async (
    request: Request,
    touchSession: boolean,
    signal?: AbortSignal,
  ) => {
    assertAccessReadActive(signal);
    try {
      return await resolveAccountIdentity(
        env,
        request,
        options.legacyRole ?? (async () => null),
        // resolve() immediately reads authoritative grants and the display
        // profile together. The intermediate identity needs only the stable
        // session/account fields; do not read the same profile separately.
        // Every revalidation still resolves the current session and authority.
        { touchSession, signal, readDisplayName: false, skipLifecycle: true },
      );
    } catch {
      throw new AccessError("UNAVAILABLE", 503, true);
    }
  };
  const resolve = async (
    request: Request,
    touchSession: boolean,
    signal?: AbortSignal,
  ) => {
    const identity = await authenticate(request, touchSession, signal);
    assertAccessReadActive(signal);
    if (!identity) return null;
    let principal: TrustedPrincipal;
    if (identity.role === "user") {
      const observed = identityAuthorityRow(identity);
      const account = observed
        ? await rememberAccountAuthorityRow(env.DB, identity.id, observed)
        : await readAccountAuthority(env.DB, identity.id, signal);
      assertAccessReadActive(signal);
      if (!account) return null;
      principal = Object.freeze({ ...account.principal });
    } else if (identity.role === "admin") {
      const binding =
        !identity.legacy && /^v2\.[a-f0-9]{64}$/.test(identity.token)
          ? await readLegacyOwnerBinding(env.DB)
          : null;
      assertAccessReadActive(signal);
      const enrolled = binding
        ? await env.DB.prepare(
            "SELECT binding_revision FROM legacy_owner_sessions WHERE token_hash=?",
          )
            .bind(await tokenHash(identity.token))
            .first<{ binding_revision: string }>()
        : null;
      assertAccessReadActive(signal);
      principal =
        binding && enrolled?.binding_revision === binding.bindingRevision
          ? principalFromLegacyOwner(binding)
          : Object.freeze({
              kind: "legacy_admin",
              accountId: null,
              dataOwner: "legacy:admin",
              username: "admin",
              role: "legacy_admin",
              capabilities: Object.freeze([] as const),
              grantRevision: null,
            });
    } else {
      principal = Object.freeze({
        kind: "preview",
        accountId: null,
        dataOwner: null,
        username: "preview",
        role: "preview",
        capabilities: Object.freeze([] as const),
        grantRevision: null,
      });
    }
    contexts.set(principal, { request, identity });
    return principal;
  };
  const port: AccessIdentityPort = {
    async revalidateLegacyOwner(principal) {
      const context = contexts.get(principal);
      if (
        !context ||
        !isLegacyOwnerPrincipal(principal) ||
        context.identity.role !== "admin" ||
        context.identity.legacy ||
        !/^v2\.[a-f0-9]{64}$/.test(context.identity.token)
      )
        throw new AccessError("FORBIDDEN");
      const fresh = await resolve(context.request, false);
      if (!fresh) throw new AccessError("AUTH_REQUIRED", 401);
      if (
        !isLegacyOwnerPrincipal(fresh) ||
        fresh.grantRevision !== principal.grantRevision
      )
        throw new AccessError("FORBIDDEN");
      const binding = await readLegacyOwnerBinding(env.DB);
      if (!binding) throw new AccessError("FORBIDDEN");
      return principalFromLegacyOwner(binding);
    },
    async revalidateBusiness(principal, capability) {
      if (!isLegacyOwnerPrincipal(principal))
        return port.revalidate(principal, capability);
      const fresh = await port.revalidateLegacyOwner(principal);
      if (
        capability &&
        !fresh.capabilities.includes(
          capability as (typeof fresh.capabilities)[number],
        )
      )
        throw new AccessError("FORBIDDEN");
      return fresh;
    },
    async legacyOwnerTransactionChecks(principal) {
      const context = contexts.get(principal);
      const fresh = await port.revalidateLegacyOwner(principal);
      const binding = await readLegacyOwnerBinding(env.DB);
      if (
        !context ||
        !binding ||
        fresh.grantRevision !== `lo:${binding.bindingRevision}`
      )
        throw new AccessError("FORBIDDEN");
      const now =
        "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
      return [
        ...(await maintenanceOpenChecks(env.DB)),
        {
          sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM auth_sessions s JOIN legacy_owner_sessions e ON e.token_hash=s.token_hash
        WHERE s.token_hash=? AND s.user_id IS NULL AND s.role='admin' AND e.binding_revision=? AND e.created_at=s.created_at
        AND s.expires_at>${now} AND s.last_seen_at>${now}-86400000 AND s.created_at<=${now}
        AND s.expires_at<=s.created_at+604800000) THEN 1 ELSE 0 END`,
          bindings: [
            await tokenHash(context.identity.token),
            binding.bindingRevision,
          ],
        },
        ...legacyOwnerBindingChecks(env.DB, binding),
      ];
    },
    async resolve(request) {
      try {
        return await resolve(
          request,
          !options.readOnly &&
            (!hasReleaseMaintenance(env.DB) ||
              (await maintenanceSnapshot(env.DB)).state === "open"),
        );
      } catch (error) {
        if (error instanceof LegacyOwnerError)
          throw new AccessError(error.code, error.status, error.retryable);
        throw error;
      }
    },
    async revalidate(principal, capability, signal) {
      assertAccessReadActive(signal);
      const accepted = await revalidateAcceptedLearning(
        env.DB,
        principal,
        capability,
        signal,
      );
      if (accepted) return accepted;
      const context = contexts.get(principal);
      if (!context || principal.kind !== "account")
        throw new AccessError("FORBIDDEN");
      const fresh = await resolve(context.request, false, signal);
      assertAccessReadActive(signal);
      if (!fresh) throw new AccessError("AUTH_REQUIRED", 401);
      if (
        fresh.kind !== "account" ||
        fresh.accountId !== principal.accountId ||
        fresh.dataOwner !== principal.accountId
      )
        throw new AccessError("FORBIDDEN");
      if (capability && !fresh.capabilities.includes(capability))
        throw new AccessError("FORBIDDEN");
      return fresh;
    },
    async transactionChecks(principal, signal) {
      assertAccessReadActive(signal);
      const accepted = await acceptedLearningChecks(env.DB, principal, signal);
      if (accepted) return accepted;
      const context = contexts.get(principal);
      const fresh = await port.revalidate(principal, undefined, signal);
      assertAccessReadActive(signal);
      if (
        !context ||
        context.identity.role !== "user" ||
        !/^v2\.[a-f0-9]{64}$/.test(context.identity.token) ||
        fresh.grantRevision !== principal.grantRevision
      )
        throw new AccessError("FORBIDDEN");
      // SQLite/D1 time is evaluated inside the write batch, after any await.
      const now =
        "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
      const maintenance = await maintenanceOpenChecks(env.DB);
      assertAccessReadActive(signal);
      const lifecycle = await accountLifecycleChecks(
        env.DB,
        fresh.accountId,
        signal,
      );
      assertAccessReadActive(signal);
      const digest = await tokenHash(context.identity.token);
      assertAccessReadActive(signal);
      return [
        ...maintenance,
        ...lifecycle,
        {
          sql: `SELECT CASE WHEN EXISTS(
          SELECT 1 FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id
          WHERE s.token_hash=? AND s.user_id=? AND s.role='user' AND u.role='user'
          AND s.expires_at>${now} AND s.last_seen_at>${now}-86400000
          AND s.created_at<=${now} AND s.expires_at<=s.created_at+604800000
          AND ('g:'||COALESCE((SELECT revision FROM account_grant_state WHERE user_id=u.id),'ungranted')
          ||'.o:'||COALESCE((SELECT revision FROM platform_owner WHERE singleton=1 AND user_id=u.id),'-'))=?
        ) THEN 1 ELSE 0 END`,
          bindings: [digest, fresh.accountId, fresh.grantRevision],
        },
      ];
    },
    async authorize(principal, route) {
      const context = contexts.get(principal);
      if (!context) throw new AccessError("FORBIDDEN");
      const actual = stage2Route(context.request);
      if (
        Object.keys(actual).some(
          (key) =>
            actual[key as keyof RouteSpec] !== route[key as keyof RouteSpec],
        )
      )
        throw new AccessError("FORBIDDEN");
      const maintenance =
        actual.path === "/api/local/v2/me"
          ? Promise.resolve()
          : assertMaintenanceOpen(env.DB);
      if (
        isLegacyOwnerPrincipal(principal) &&
        actual.path !== "/api/local/v2/me" &&
        !["platform", "audited-business"].includes(actual.scope)
      )
        throw new AccessError("FORBIDDEN");
      const [fresh] = await Promise.all([
        port.revalidateBusiness(
          principal,
          actual.capability === "authenticated" ? undefined : actual.capability,
        ),
        maintenance,
      ]);
      if (
        actual.path === "/api/local/v2/model-status" &&
        (fresh.kind !== "account" ||
          principal.kind !== "account" ||
          fresh.accountId !== principal.accountId ||
          fresh.dataOwner !== principal.dataOwner ||
          fresh.grantRevision !== principal.grantRevision)
      )
        throw new AccessError("FORBIDDEN");
      if (actual.method === "POST") {
        try {
          await mutationOrigin(context.request);
        } catch {
          throw new AccessError("FORBIDDEN");
        }
        if (!(await validAccountCsrf(context.request, context.identity)))
          throw new AccessError("FORBIDDEN");
        checkBodyLimit(context.request, stage2BodyLimit(actual));
      }
    },
    async taskScope(principal) {
      if (principal.kind === "account") {
        const fresh = await port.revalidate(principal);
        return { ownerId: fresh.accountId, source: "provided" };
      }
      // The legacy adapter is only for the unchanged old caller. authorize()
      // above rejects it on every v2 route, including ordinary task writes.
      const context = contexts.get(principal);
      if (!context || principal.kind !== "legacy_admin")
        throw new AccessError("FORBIDDEN");
      const fresh = await resolve(context.request, false);
      if (fresh?.kind !== "legacy_admin") throw new AccessError("FORBIDDEN");
      return { ownerId: "legacy:admin", source: "legacy-admin" };
    },
  };
  return port;
}

export async function authorizeStage2Request(
  request: Request,
  identity: AccessIdentityPort,
) {
  const route = stage2Route(request);
  const principal = await identity.resolve(request);
  if (!principal) throw new AccessError("AUTH_REQUIRED", 401);
  await identity.authorize(principal, route);
  return { route, principal: await identity.revalidate(principal) };
}

// No default account-to-legacy shortcut. Call only when reading a particular
// historical record with trusted writer metadata, never for new data writes.
export async function verifiedLegacyOwner(
  db: D1Database,
  identity: AccessIdentityPort,
  principal: TrustedPrincipal,
  record: {
    legacyScope: "admin" | "personal";
    writerSource: string;
    createdAt: string;
  },
): Promise<"legacy:admin" | null> {
  const fresh = await identity.revalidate(principal);
  try {
    const row = await db
      .prepare(
        "SELECT account_id,evidence_ref,revision,writer_source,valid_from,valid_until FROM account_legacy_owner_map WHERE legacy_scope=?",
      )
      .bind(record.legacyScope)
      .first<{
        account_id: string;
        evidence_ref: string;
        revision: string;
        writer_source: string;
        valid_from: string;
        valid_until: string;
      }>();
    if (!row) return null;
    if (
      !uuid.safeParse(row.account_id).success ||
      !row.evidence_ref ||
      !row.revision ||
      !row.writer_source ||
      !Number.isFinite(Date.parse(row.valid_from)) ||
      !Number.isFinite(Date.parse(row.valid_until)) ||
      Date.parse(row.valid_from) > Date.parse(row.valid_until)
    )
      throw new AccessError("UNAVAILABLE", 503, true);
    const time = Date.parse(record.createdAt);
    return row.account_id === fresh.accountId &&
      record.writerSource === row.writer_source &&
      Number.isFinite(time) &&
      time >= Date.parse(row.valid_from) &&
      time <= Date.parse(row.valid_until)
      ? "legacy:admin"
      : null;
  } catch (error) {
    if (error instanceof AccessError) throw error;
    throw new AccessError("UNAVAILABLE", 503, true);
  }
}
