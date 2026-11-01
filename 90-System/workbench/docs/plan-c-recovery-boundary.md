# Plan C recovery boundary (local development only)

`plan-c-synthetic-restore.mjs` is a synthetic rehearsal, not a production
restore or approval mechanism. Its 0015 path checks the exact 0015 schema and
projection, copies it into an in-memory database, applies the SHA-256 pinned
0016 migration, verifies the resulting exact 0016 projection, and merges only
learning data with a separately sealed synthetic current identity. Both source
proofs are rechecked before committing the isolated target. The receipt always
says `grantsProductionAdmission: false`.

The generic D1 backup adapter restores an entire image, including identity and
credentials. Its exact-restore proof has a different purpose and must never be
used as evidence that a Plan C target is safe to serve. Do not connect such a
target to a Worker or switch traffic to it. The current 1.1 Worker calls
`ensureConfiguredProductionRuntime`; the reviewed admission machinery is not
installed by that entrypoint. The backup guard is not by itself proof that all
account and external writers are frozen. There is currently no production Plan C
executor, authoritative current identity source plus end-to-end writer fence,
independent merged-target verifier, or enforceable cutover admission in that
path. Therefore this branch cannot authorize or execute production recovery.
Do not interpret a synthetic receipt, a caller assertion, a database name, or an
ordinary exact-restore receipt as any of those missing proofs.

Before an implementation can use production resources, separately authorized
read-only preflight must identify the live D1 binding and all writers (including
account endpoints, scheduled work, queues and operator access), their current
schema and asset bindings, a current identity source and its freshness, the
backup version and integrity, and whether account IDs and owner mappings remain
consistent. Establish a verifiable fence covering those writers, independently
verify the merged database and asset graph while that fence remains active, and
bind those results to the exact source, target, revision, maintenance state and
cutover operation. Approval and actual changes to maintenance, bindings,
migration, deployment, secret configuration, sending, or traffic each remain
outside this local task. If current identity freshness or account mapping
cannot be established, stop and use the separately authorized manual identity
recovery procedure; neither an old password nor an old unverified email is
identity evidence.
