import {
  adminBodyResourceSchema,
  adminBodyTargetSchema,
  adminBodyResourcesQuerySchema,
  uuid,
  type BodyReaderPort,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { AccessError, readAccountAuthority } from "./grants";
import type { AccessIdentityPort } from "./identity";

const LIMIT = 20;
const DESCRIBE_CONCURRENCY = 4;
const keyPattern = /^[02]:[a-f0-9-]{36}$/i;
type Candidate = {
  kind: "material_original" | "practice_body";
  resource_id: string;
  page: number | null;
  label: string | null;
  sort_key: string;
};

// This directory reveals only selector metadata to the existing audited-body
// authority. It never calls read(), storage or the owner-only assignment lookup.
export function createAdminBodyDirectory(
  db: D1Database,
  identity: AccessIdentityPort,
  reader: BodyReaderPort,
  options: { nativePractice?: boolean } = {},
) {
  const fresh = (principal: TrustedPrincipal) =>
    identity.revalidateBusiness(principal, "business:body:read");
  const available = () => new AccessError("UNAVAILABLE", 503, true);
  const protect = async <T>(callback: () => Promise<T>): Promise<T> => {
    try {
      return await callback();
    } catch (error) {
      if (error instanceof AccessError) throw error;
      throw available();
    }
  };
  return {
    lookup(principal: TrustedPrincipal, username: string) {
      return protect(async () => {
        await fresh(principal);
        if (!/^[A-Za-z0-9_]{1,32}$/.test(username))
          throw new AccessError("INVALID_INPUT", 422);
        const result = await db
          .prepare(
            "SELECT id FROM auth_users WHERE username=? COLLATE NOCASE AND role='user' LIMIT 2",
          )
          .bind(username)
          .all<{ id: string }>();
        if (!result.success || result.results.length > 1) throw available();
        const id = result.results[0]?.id;
        const authority = id ? await readAccountAuthority(db, id) : null;
        await fresh(principal);
        return authority
          ? adminBodyTargetSchema.parse({
              accountId: authority.principal.accountId,
              username: authority.principal.username,
            })
          : null;
      });
    },
    list(
      principal: TrustedPrincipal,
      rawInput: { accountId: string; cursor?: string },
    ) {
      return protect(async () => {
        await fresh(principal);
        const parsed = adminBodyResourcesQuerySchema.safeParse(rawInput);
        if (!parsed.success) throw new AccessError("INVALID_INPUT", 422);
        const { accountId, cursor } = parsed.data;
        const after = cursor?.slice(accountId.length + 1) ?? "";
        if (
          cursor &&
          (!cursor.startsWith(accountId + "|") || !keyPattern.test(after))
        )
          throw new AccessError("INVALID_INPUT", 422);
        if (!(await readAccountAuthority(db, accountId)))
          throw new AccessError("NOT_FOUND", 404);
        // SQL extracts filenames and session dates only.
        // Drafts, answers, grades, storage refs and credentials are absent.
        const result = await db
          .prepare(
            `SELECT * FROM (
              SELECT 'material_original' kind,o.original_id resource_id,NULL page,
                json_extract(i.payload,'$.filename') label,
                '0:'||o.original_id sort_key
              FROM material_originals o LEFT JOIN material_intakes i
                ON i.intake_id=o.intake_id AND i.owner_id=o.owner_id
              WHERE o.owner_id=?
              ${
                options.nativePractice
                  ? `UNION ALL
              SELECT 'practice_body' kind,s.session_id resource_id,NULL page,
                s.created_at label,'2:'||s.session_id sort_key
              FROM private_learning_sessions s WHERE s.owner_id=?`
                  : ""
              }
            ) WHERE sort_key>? ORDER BY sort_key LIMIT ?`,
          )
          .bind(
            accountId,
            ...(options.nativePractice ? [accountId] : []),
            after,
            LIMIT + 1,
          )
          .all<Candidate>();
        if (!result.success) throw available();
        const selected = result.results.slice(0, LIMIT);
        const resources: ReturnType<typeof adminBodyResourceSchema.parse>[] =
          [];
        for (
          let offset = 0;
          offset < selected.length;
          offset += DESCRIBE_CONCURRENCY
        ) {
          const batch = selected.slice(offset, offset + DESCRIBE_CONCURRENCY);
          // The exact reader used by POST remains authoritative. Process the
          // results in candidate order, including failures, as in serial reads.
          const descriptions = await Promise.allSettled(
            batch.map(async (candidate) => {
              if (!uuid.safeParse(candidate.resource_id).success)
                throw available();
              return reader.describe(
                candidate.kind,
                candidate.resource_id,
                candidate.page,
              );
            }),
          );
          for (const [index, candidate] of batch.entries()) {
            const description = descriptions[index];
            if (description.status === "rejected") throw description.reason;
            const target = description.value;
            if (!target) continue;
            if (
              target.kind !== candidate.kind ||
              target.resourceId !== candidate.resource_id ||
              target.page !== candidate.page
            )
              throw available();
            if (target.ownerId !== accountId) continue;
            const name =
              typeof candidate.label === "string"
                ? candidate.label
                    .replace(/[\x00-\x1f\x7f]/g, " ")
                    .trim()
                    .slice(0, 200)
                : "";
            resources.push(
              adminBodyResourceSchema.parse({
                kind: candidate.kind,
                resourceId: candidate.resource_id,
                page: candidate.page,
                label:
                  candidate.kind === "material_original"
                    ? `原件 · ${name || candidate.resource_id.slice(0, 8)}`
                    : candidate.kind === "practice_body"
                      ? `练习作答与批改 · ${name || candidate.resource_id.slice(0, 8)}`
                      : name || "正文",
              }),
            );
          }
        }
        // A revoked actor or deactivated target cannot disclose late results.
        if (!(await readAccountAuthority(db, accountId)))
          throw new AccessError("NOT_FOUND", 404);
        await fresh(principal);
        return {
          resources,
          nextCursor:
            result.results.length > LIMIT
              ? accountId + "|" + selected[selected.length - 1].sort_key
              : null,
        };
      });
    },
  };
}
