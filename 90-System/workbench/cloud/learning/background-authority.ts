import {
  uuid,
  type Capability,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  AccessError,
  readAccountAuthority,
  type AccountPrincipal,
} from "../access/grants";
import { accountLifecycleChecks } from "../access/account-lifecycle";
import {
  assertMaintenanceOpen,
  maintenanceOpenChecks,
} from "../access/release-maintenance";
import { D1LearningRepository } from "./repository";

type Binding = {
  db: D1Database;
  ownerId: string;
  sessionId: string;
  operationId: string;
  authorizationRevision: string;
};
const bindings = new WeakMap<object, Binding>();
const consentCheck = (b: Binding) => ({
  sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM private_learning_sessions s
    JOIN private_learning_operations o ON o.owner_id=s.owner_id AND o.session_id=s.session_id
    WHERE s.owner_id=? AND s.session_id=? AND s.state='active' AND json_extract(s.payload,'$.job.state')!='cancelled' AND o.route='grade' AND o.operation_id=?
    AND json_extract(s.payload,'$.job.operationId')=o.operation_id
    AND json_extract(s.payload,'$.source.fingerprint')=json_extract(o.evidence,'$.session.source.fingerprint')
    AND json_extract(s.payload,'$.job.requestHash')=json_extract(o.evidence,'$.session.job.requestHash')
    AND json_extract(s.payload,'$.job.answerIds')=json_extract(o.evidence,'$.session.job.answerIds')
    AND json_extract(s.payload,'$.job.authorizationRevision')=?
    AND json_extract(o.evidence,'$.session.job.operationId')=o.operation_id
    AND json_extract(o.evidence,'$.session.job.authorizationRevision')=?
    AND ('g:'||COALESCE((SELECT revision FROM account_grant_state WHERE user_id=s.owner_id),'ungranted')
      ||'.o:'||COALESCE((SELECT revision FROM platform_owner WHERE singleton=1 AND user_id=s.owner_id),'-'))=?
  ) THEN 1 ELSE 0 END`,
  bindings: [
    b.ownerId,
    b.sessionId,
    b.operationId,
    b.authorizationRevision,
    b.authorizationRevision,
    b.authorizationRevision,
  ],
});
async function current(b: Binding, signal?: AbortSignal) {
  if (signal?.aborted) throw new AccessError("UNAVAILABLE", 503, true);
  await assertMaintenanceOpen(b.db);
  const authority = await readAccountAuthority(b.db, b.ownerId, signal);
  if (
    !authority ||
    authority.principal.grantRevision !== b.authorizationRevision ||
    !["own:learning:read", "own:learning:write", "own:learning:grade"].every(
      (cap) => authority.principal.capabilities.includes(cap as Capability),
    )
  )
    throw new AccessError("FORBIDDEN");
  const check = consentCheck(b);
  const proof = await b.db
    .prepare(check.sql)
    .bind(...check.bindings)
    .first<Record<string, number>>();
  if (!proof || Object.values(proof)[0] !== 1 || signal?.aborted)
    throw new AccessError("FORBIDDEN");
  return authority.principal;
}
// Durable consent is the immutable, authenticated grade operation, not a queue
// payload or a fabricated account. No browser token/session credential is saved.
export async function acceptedLearningPrincipal(
  db: D1Database,
  sessionId: string,
  operationId: string,
): Promise<AccountPrincipal | null> {
  if (
    !uuid.safeParse(sessionId).success ||
    !uuid.safeParse(operationId).success
  )
    return null;
  const row = await db
    .prepare(
      "SELECT owner_id FROM private_learning_sessions WHERE session_id=?",
    )
    .bind(sessionId)
    .first<{ owner_id: string }>();
  if (!row) return null;
  const session = await new D1LearningRepository(db).session(
    row.owner_id,
    sessionId,
  );
  if (
    !session ||
    session.state !== "active" ||
    !session.job?.authorizationRevision ||
    session.job.operationId !== operationId ||
    !["queued", "validated"].includes(session.job.state)
  )
    return null;
  const bound: Binding = {
    db,
    ownerId: session.ownerId,
    sessionId,
    operationId,
    authorizationRevision: session.job.authorizationRevision,
  };
  const principal = Object.freeze({ ...(await current(bound)) });
  bindings.set(principal, bound);
  return principal;
}
export async function revalidateAcceptedLearning(
  db: D1Database,
  principal: TrustedPrincipal,
  capability?: Capability,
  signal?: AbortSignal,
): Promise<AccountPrincipal | null> {
  const bound = bindings.get(principal);
  if (!bound) return null;
  if (
    bound.db !== db ||
    (capability &&
      ![
        "own:learning:read",
        "own:learning:write",
        "own:learning:grade",
      ].includes(capability))
  )
    throw new AccessError("FORBIDDEN");
  await current(bound, signal);
  // Preserve the server-issued object when downstream source/model ports
  // revalidate the returned actor again. A copied/serialized actor stays denied.
  return principal as AccountPrincipal;
}
export async function acceptedLearningChecks(
  db: D1Database,
  principal: TrustedPrincipal,
  signal?: AbortSignal,
) {
  const bound = bindings.get(principal);
  if (!bound) return null;
  if (bound.db !== db) throw new AccessError("FORBIDDEN");
  await current(bound, signal);
  return [
    ...(await maintenanceOpenChecks(db)),
    ...(await accountLifecycleChecks(db, bound.ownerId, signal)),
    consentCheck(bound),
  ];
}
