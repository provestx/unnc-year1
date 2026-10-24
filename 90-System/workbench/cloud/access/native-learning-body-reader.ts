import { uuid, type BodyReaderPort } from "../../lib/stage2-contracts";
import { D1LearningRepository } from "../learning/repository";
import { AccessError } from "./grants";

export function createNativeLearningBodyReader(
  db: D1Database,
  legacyReader?: BodyReaderPort,
): BodyReaderPort {
  const descriptions = new WeakMap<object, boolean>();
  const repository = new D1LearningRepository(db);
  const metadata = (id: string) =>
    db
      .prepare(
        "SELECT owner_id ownerId,session_id resourceId,revision,CASE WHEN json_extract(payload,'$.erased')=1 THEN 1 ELSE 0 END erased FROM private_learning_sessions WHERE session_id=?",
      )
      .bind(id)
      .first<{
        ownerId: string;
        resourceId: string;
        revision: string;
        erased: number;
      }>();
  return {
    async describe(kind, resourceId, page) {
      if (
        kind !== "practice_body" ||
        page !== null ||
        !uuid.safeParse(resourceId).success
      )
        return null;
      const row = await metadata(resourceId);
      if (row?.erased === 1) return null;
      const legacy = await legacyReader?.describe(kind, resourceId, page);
      if (row && legacy) throw new AccessError("UNAVAILABLE", 503, true);
      if (
        row &&
        (row.resourceId !== resourceId ||
          ![row.ownerId, row.revision].every(
            (value) => uuid.safeParse(value).success,
          ))
      )
        throw new AccessError("UNAVAILABLE", 503, true);
      if (!row && !legacy) return null;
      const target =
        legacy ??
        Object.freeze({
          kind,
          ownerId: row!.ownerId,
          resourceId: row!.resourceId,
          revision: row!.revision,
          page,
        });
      descriptions.set(target, !legacy);
      return target;
    },
    async read(target) {
      const native = descriptions.get(target);
      descriptions.delete(target);
      if (native === undefined) throw new AccessError("FORBIDDEN", 403);
      if (!native) return legacyReader!.read(target);
      const unchanged = async () => {
        const row = await metadata(target.resourceId);
        if (
          row?.erased === 1 ||
          row?.ownerId !== target.ownerId ||
          row?.revision !== target.revision
        )
          throw new AccessError("REVISION_CONFLICT", 409);
      };
      await unchanged();
      const session = await repository.session(
        target.ownerId,
        target.resourceId,
      );
      if (!session || session.revision !== target.revision)
        throw new AccessError("REVISION_CONFLICT", 409);
      await unchanged();
      return Response.json({ body: session });
    },
  };
}
