import {
  materialNameMutationSchema,
  materialNameRequestHash,
  materialNameReceiptSchema,
  materialNameViewSchema,
  type MaterialNamePort,
} from "../../lib/materials/names";
import { uuid, type TrustedPrincipal } from "../../lib/stage2-contracts";
import { IntakeError } from "../../lib/intake/errors";
import type { AccessIdentityPort } from "../access/identity";
import { timeLearning } from "../learning/timing";
import { withLiveIdentityRead } from "../access/inflight-read";
const ownership = `FROM material_upload_receipts r
 JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id AND i.state='committed'
 JOIN material_originals o ON o.original_id=r.original_id AND o.intake_id=r.intake_id AND o.owner_id=r.owner_id
 WHERE r.owner_id=? AND r.version_id=? AND r.committed_at IS NOT NULL
 AND (r.revoked_at IS NULL OR EXISTS(SELECT 1 FROM material_lifecycle l WHERE l.owner_id=r.owner_id AND l.version_id=r.version_id AND l.state='withdrawn' AND EXISTS(SELECT 1 FROM json_each(l.payload,'$.receipts') captured WHERE json_extract(captured.value,'$.receiptId')=r.receipt_id)))`;
const fail = () => new IntakeError("UNAVAILABLE", 503, true);
export class MaterialNameService implements MaterialNamePort {
  constructor(
    private db: D1Database,
    private identity: AccessIdentityPort,
  ) {}
  async read(actor: TrustedPrincipal, versionId: string) {
    return (await this.readMany(actor, [versionId]))[0];
  }
  async readMany(actor: TrustedPrincipal, versionIds: readonly string[]) {
    const fresh = await this.identity.revalidate(actor, "own:learning:read");
    if (
      versionIds.length > 1000 ||
      versionIds.some((id) => !uuid.safeParse(id).success)
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const ids = [...new Set(versionIds)];
    if (!ids.length) return [];
    const source = ownership
      .replace(
        " WHERE",
        " LEFT JOIN material_display_names n ON n.owner_id=r.owner_id AND n.version_id=r.version_id\n WHERE",
      )
      .replace(
        "r.version_id=?",
        "r.version_id IN (SELECT value FROM json_each(?))",
      );
    const rows = await timeLearning("lifecycle_names", () =>
      this.db
        .prepare(
          `SELECT r.version_id materialVersionId,json_extract(i.payload,'$.filename') originalFilename,n.display_name displayName,n.revision ${source} ORDER BY r.committed_at,r.receipt_id`,
        )
        .bind(fresh.accountId, JSON.stringify(ids))
        .all<{
          materialVersionId: string;
          originalFilename: string;
          displayName: string | null;
          revision: string | null;
        }>(),
    );
    if (!rows.success) throw fail();
    const names = new Map<
      string,
      ReturnType<typeof materialNameViewSchema.parse>
    >();
    for (const row of rows.results)
      if (!names.has(row.materialVersionId))
        names.set(
          row.materialVersionId,
          materialNameViewSchema.parse({
            ...row,
            displayName: row.displayName ?? row.originalFilename,
          }),
        );
    if (ids.some((id) => !names.has(id)))
      throw new IntakeError("NOT_FOUND", 404);
    await withLiveIdentityRead(() =>
      this.identity.revalidate(actor, "own:learning:read"),
    );
    return ids.map((id) => names.get(id)!);
  }
  async rename(
    actor: TrustedPrincipal,
    raw: Parameters<MaterialNamePort["rename"]>[1],
  ) {
    const input = materialNameMutationSchema.parse(raw);
    const fresh = await this.identity.revalidate(actor, "own:uploads:write");
    const hash = await materialNameRequestHash(fresh.accountId, input);
    const replay = async () => {
      const op = await this.db
        .prepare(
          "SELECT request_hash,receipt FROM material_name_operations WHERE owner_id=? AND operation_id=?",
        )
        .bind(fresh.accountId, input.operationId)
        .first<{ request_hash: string; receipt: string }>();
      if (!op) return null;
      if (op.request_hash !== hash)
        throw new IntakeError("IDEMPOTENCY_CONFLICT", 409);
      const receipt = materialNameReceiptSchema.parse(JSON.parse(op.receipt));
      if (
        receipt.operationId !== input.operationId ||
        receipt.requestHash !== hash ||
        receipt.material.materialVersionId !== input.materialVersionId ||
        receipt.material.displayName !== input.displayName
      )
        throw fail();
      await this.identity.revalidate(actor, "own:uploads:write");
      return receipt;
    };
    const saved = await replay();
    if (saved) return saved;
    const before = await this.read(fresh, input.materialVersionId);
    if (before.revision !== input.expectedRevision)
      throw new IntakeError("REVISION_CONFLICT", 409);
    const revision = crypto.randomUUID();
    const receipt = materialNameReceiptSchema.parse({
      operationId: input.operationId,
      requestHash: hash,
      material: { ...before, displayName: input.displayName, revision },
    });
    const guard = (
      sql: string,
      bindings: readonly (string | number | null)[],
    ) =>
      this.db
        .prepare(
          `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('material-name-conflict') END`,
        )
        .bind(...bindings);
    const checks = await this.identity.transactionChecks(fresh);
    try {
      const results = await this.db.batch([
        ...checks.map((c) => guard(`(${c.sql})=1`, c.bindings)),
        guard(`EXISTS(SELECT 1 ${ownership})`, [
          fresh.accountId,
          input.materialVersionId,
        ]),
        guard(
          "(SELECT revision FROM material_display_names WHERE owner_id=? AND version_id=?) IS ?",
          [fresh.accountId, input.materialVersionId, input.expectedRevision],
        ),
        this.db
          .prepare(
            "INSERT INTO material_display_names(owner_id,version_id,display_name,revision,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(owner_id,version_id) DO UPDATE SET display_name=excluded.display_name,revision=excluded.revision,updated_at=excluded.updated_at",
          )
          .bind(
            fresh.accountId,
            input.materialVersionId,
            input.displayName,
            revision,
            new Date().toISOString(),
          ),
        this.db
          .prepare(
            "INSERT INTO material_name_operations(owner_id,operation_id,request_hash,receipt) VALUES(?,?,?,?)",
          )
          .bind(
            fresh.accountId,
            input.operationId,
            hash,
            JSON.stringify(receipt),
          ),
        guard(
          "EXISTS(SELECT 1 FROM material_display_names WHERE owner_id=? AND version_id=? AND display_name=? AND revision=?) AND EXISTS(SELECT 1 FROM material_name_operations WHERE owner_id=? AND operation_id=? AND request_hash=? AND receipt=?)",
          [
            fresh.accountId,
            input.materialVersionId,
            input.displayName,
            revision,
            fresh.accountId,
            input.operationId,
            hash,
            JSON.stringify(receipt),
          ],
        ),
      ]);
      if (results.some((r) => !r.success)) throw fail();
    } catch {
      const completed = await replay();
      if (completed) return completed;
      if (
        (await this.read(fresh, input.materialVersionId)).revision !==
        input.expectedRevision
      )
        throw new IntakeError("REVISION_CONFLICT", 409);
      throw fail();
    }
    const completed = await replay();
    if (!completed) throw fail();
    return completed;
  }
}
