# L25 manual task–material unlink: candidate design (not implemented)

Baseline: lifecycle stage-one `6ef9a2e85c519b9e6f7933df7ddd0d2f898c471e`; production/main comparison `74a889a1a2a2e8e0f0468eab0af876daa0bda034`. This document is a design for review, not a migration, executable code, or a deployed change.

## Required semantics

Unlink removes only the owner's selected association, not extraction evidence, the material, the task, the original association row, or immutable receipts. It must update the shared-source task visibility, task detail and calendar projections together. Another active source keeps a task visible. Withdrawal and restoration of a material must preserve the selected association's independent active/unlinked state. Re-link must be possible. Retrying an uncertain operation must return the original result without reversing a later operation; current visibility is read separately.

## Proposed state and atomicity

Consider a separate owner/task/material keyed tombstone, with a composite foreign key to the retained `task_manual_material_links` row. Absence means selected; presence means unlinked. Unlink inserts it; a later explicit re-link removes it, preserving the original link and receipts. Use distinct immutable operation receipts with owner, operation ID, canonical task ID, material ID, action and request hash. Both actions require transaction-time principal checks, expected task snapshot, observed tombstone state and an operation receipt guard in the same D1 transaction. If the observed state changed concurrently, return a conflict; never infer the latest state from an old receipt. Validate exact request on replay and separately read current projection. Avoid recording material names or task content in client persistence.

This is a candidate, not a finalized schema: ensure the exact tombstone shape and operation receipt storage are coordinated with the existing backup schema and any other lifecycle work. Inspect all current readers and writers again against the actual integration base before implementation.

## Mandatory readers and ordering

- `cloud/site-tasks.ts`: selected active-source count used by the task visibility overlay; the existing link writer must support re-linking and replay without undoing a later unlink.
- `cloud/task-details.ts`: selected material list and its `LIMIT 20` / `materialsLimited` calculation must filter tombstones before limiting; extracted links are independent.
- `cloud/learning/calendar-provenance.ts`: selected sources, bounds and active-first selection must use the same filtered state.
- `cloud/production-backup-projection.ts`, restore tooling and schema verification: strictly validate the additive table and immutable operation records, retain original link and existing receipt constraints, and reject mismatched owner/task/material. Backups must preserve both records and tombstones.
- Access and route layers must retain owner scoping and transaction-time checks. UI must distinguish the original operation receipt from the current state; no action on extracted-only sources.

Roll out strict backup/restore compatibility before introducing any new schema or receipt kind. Add the schema without writing tombstones; deploy every compatible reader and writer, drain old in-flight Worker requests, then enable unlink writes. Once any tombstone exists, rollback must retain readers that honor it and writers that preserve it. Old clients may continue using the new Worker but must not silently report an old replay as the current association state. Production execution is centrally coordinated.

## Verification required before claiming implementation

Isolated tests: unlink/re-link/retry with reordered responses; two concurrent opposite operations; old link-receipt replay after unlink; identical operation ID with altered request; owner and principal revocation; extracted plus selected sources; material withdrawal and restore; more than 20 sources and calendar bounds; backup/restore with and without tombstones; older client against upgraded Worker; old Worker drain and rollback compatibility. No real AI or production records are needed. Existing tests cover none of this proposal merely by existing.
