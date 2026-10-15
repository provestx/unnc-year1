import {
  uuid,
  type BodyReaderPort,
  type BodyTarget,
  type DataOwner,
} from "../../lib/stage2-contracts";
import { readOwnTaskDetail, taskKey } from "../task-details";
import type { Task } from "../../lib/workbench-types";
import { AccessError } from "./grants";

type LegacyKind = "task_body" | "practice_body";
export type LegacyBodyMapping = {
  kind: LegacyKind;
  resourceId: string;
  ownerId: DataOwner;
  source: "account_task_content" | "cloud_sessions";
  storageOwner: string;
  legacyId: string;
  evidenceRef: string;
  mappingRevision: string;
  windowStart: string;
  windowEnd: string;
};
// This port is provided only by a trusted server adapter. No owner, window,
// source or legacy identifier is accepted from the incoming body-read request.
export interface LegacyBodyMapPort {
  lookup(
    kind: LegacyKind,
    resourceId: string,
  ): Promise<LegacyBodyMapping | null>;
}
const revision = /^[A-Za-z0-9:._-]{1,120}$/;
const stamp = (value: string) =>
  /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const conflict = () => new AccessError("REVISION_CONFLICT", 409);
const unavailable = () => new AccessError("UNAVAILABLE", 503, true);
const allowed = (kind: BodyTarget["kind"], id: string, page: number | null) =>
  uuid.safeParse(id).success &&
  (kind === "material_clean_page"
    ? Number.isInteger(page) && page! >= 1 && page! <= 2000
    : page === null);

export function createBodyReaderRegistry(
  registrations: readonly {
    kinds: readonly BodyTarget["kind"][];
    reader: BodyReaderPort;
  }[],
): BodyReaderPort {
  const readers = new Map<BodyTarget["kind"], BodyReaderPort>();
  const descriptions = new WeakMap<BodyTarget, BodyReaderPort>();
  for (const registration of registrations) {
    for (const kind of registration.kinds) {
      if (readers.has(kind)) throw new Error("DUPLICATE_BODY_READER");
      readers.set(kind, registration.reader);
    }
  }
  return {
    async describe(kind, resourceId, page) {
      if (!allowed(kind, resourceId, page)) return null;
      const reader = readers.get(kind);
      if (!reader) return null;
      const target = await reader.describe(kind, resourceId, page);
      if (!target) return null;
      if (
        target.kind !== kind ||
        target.resourceId !== resourceId ||
        target.page !== page
      )
        throw unavailable();
      descriptions.set(target, reader);
      return target;
    },
    async read(target) {
      const reader = descriptions.get(target);
      descriptions.delete(target);
      if (!reader) throw new AccessError("FORBIDDEN", 403);
      return reader.read(target);
    },
  };
}

function validateMapping(
  mapping: LegacyBodyMapping,
  kind: LegacyKind,
  resourceId: string,
) {
  if (
    !mapping ||
    Object.keys(mapping).length !== 10 ||
    Object.keys(mapping).some(
      (key) =>
        ![
          "kind",
          "resourceId",
          "ownerId",
          "source",
          "storageOwner",
          "legacyId",
          "evidenceRef",
          "mappingRevision",
          "windowStart",
          "windowEnd",
        ].includes(key),
    ) ||
    mapping.kind !== kind ||
    mapping.resourceId !== resourceId ||
    !uuid.safeParse(resourceId).success ||
    (mapping.ownerId !== "legacy:admin" &&
      !uuid.safeParse(mapping.ownerId).success) ||
    !revision.test(mapping.mappingRevision) ||
    !/^[A-Za-z0-9:._-]{1,200}$/.test(mapping.evidenceRef) ||
    !stamp(mapping.windowStart) ||
    !stamp(mapping.windowEnd) ||
    Date.parse(mapping.windowStart) > Date.parse(mapping.windowEnd)
  )
    throw unavailable();
  if (kind === "task_body") {
    if (
      mapping.source !== "account_task_content" ||
      (mapping.storageOwner !== mapping.ownerId &&
        mapping.storageOwner !== "legacy:admin") ||
      !/^[A-Za-z0-9_-]{1,120}$/.test(mapping.legacyId) ||
      taskKey(mappedTask(mapping.legacyId)) !== mapping.legacyId
    )
      throw unavailable();
  } else if (
    mapping.source !== "cloud_sessions" ||
    !["admin", "personal"].includes(mapping.storageOwner) ||
    !uuid.safeParse(mapping.legacyId).success
  )
    throw unavailable();
  return mapping;
}
function sameMapping(a: LegacyBodyMapping, b: LegacyBodyMapping) {
  return Object.keys(a).every(
    (key) =>
      a[key as keyof LegacyBodyMapping] === b[key as keyof LegacyBodyMapping],
  );
}
const inWindow = (value: string, mapping: LegacyBodyMapping) =>
  stamp(value) &&
  Date.parse(value) >= Date.parse(mapping.windowStart) &&
  Date.parse(value) <= Date.parse(mapping.windowEnd);

type Metadata = {
  writtenAt: string;
  editedAt: string | null;
  revision: string;
  review?: {
    status: string | null;
    gradedAt: string | null;
    importedAt: string | null;
  };
};
export function createMappedLegacyBodyReader(
  db: D1Database,
  maps: LegacyBodyMapPort,
): BodyReaderPort {
  const descriptions = new WeakMap<
    BodyTarget,
    { mapping: LegacyBodyMapping; metadata: Metadata }
  >();
  const lookup = async (kind: LegacyKind, resourceId: string) => {
    const mapping = await maps.lookup(kind, resourceId);
    return mapping ? validateMapping(mapping, kind, resourceId) : null;
  };
  const metadata = async (
    mapping: LegacyBodyMapping,
  ): Promise<Metadata | null> => {
    if (mapping.kind === "task_body") {
      const row = await db
        .prepare(
          "SELECT read_at,edited_at FROM account_task_content WHERE owner_id=? AND task_key=?",
        )
        .bind(mapping.storageOwner, mapping.legacyId)
        .first<{ read_at: string; edited_at: string | null }>();
      if (
        !row ||
        !inWindow(row.read_at, mapping) ||
        (row.edited_at !== null && !stamp(row.edited_at))
      )
        return null;
      return {
        writtenAt: row.read_at,
        editedAt: row.edited_at,
        revision: await metadataRevision(
          mapping.mappingRevision,
          row.read_at,
          row.edited_at,
        ),
      };
    }
    const row = await db
      .prepare(
        "SELECT s.owner,s.created_at,s.updated_at,r.status review_status,r.graded_at,r.imported_at FROM cloud_sessions s LEFT JOIN cloud_reviews r ON r.session_id=s.id WHERE s.id=? AND s.owner=?",
      )
      .bind(mapping.legacyId, mapping.storageOwner)
      .first<{
        owner: string;
        created_at: string;
        updated_at: string;
        review_status: string | null;
        graded_at: string | null;
        imported_at: string | null;
      }>();
    if (
      !row ||
      row.owner !== mapping.storageOwner ||
      !inWindow(row.created_at, mapping) ||
      !stamp(row.updated_at)
    )
      return null;
    const review = {
      status: row.review_status,
      gradedAt: row.graded_at,
      importedAt: row.imported_at,
    };
    if (
      (review.gradedAt !== null && !stamp(review.gradedAt)) ||
      (review.importedAt !== null && !stamp(review.importedAt))
    )
      throw unavailable();
    return {
      writtenAt: row.created_at,
      editedAt: row.updated_at,
      revision: await metadataRevision(
        mapping.mappingRevision,
        row.created_at,
        row.updated_at,
        review,
      ),
      review,
    };
  };
  return {
    async describe(kind, resourceId, page) {
      if (
        (kind !== "task_body" && kind !== "practice_body") ||
        !allowed(kind, resourceId, page)
      )
        return null;
      try {
        const mapping = await lookup(kind, resourceId);
        if (!mapping) return null;
        const found = await metadata(mapping);
        if (!found) return null;
        const target: BodyTarget = Object.freeze({
          kind,
          resourceId,
          ownerId: mapping.ownerId,
          revision: found.revision,
          page: null,
        });
        descriptions.set(target, { mapping: { ...mapping }, metadata: found });
        return target;
      } catch {
        throw unavailable();
      }
    },
    async read(target) {
      const description = descriptions.get(target);
      descriptions.delete(target);
      if (!description) throw new AccessError("FORBIDDEN", 403);
      try {
        const mapping = await lookup(
          description.mapping.kind,
          target.resourceId,
        );
        if (
          !mapping ||
          !sameMapping(description.mapping, mapping) ||
          mapping.ownerId !== target.ownerId
        )
          throw conflict();
        const current = await metadata(mapping);
        if (!current || current.revision !== target.revision) throw conflict();
        if (mapping.kind === "task_body") {
          // Reuse the existing safe renderer, after the metadata-only audit gate.
          const detail = await readOwnTaskDetail(
            db,
            mapping.storageOwner,
            mappedTask(mapping.legacyId),
            current.writtenAt,
          );
          const after = await metadata(mapping);
          const refreshedMap = await lookup(mapping.kind, target.resourceId);
          if (
            !after ||
            after.revision !== target.revision ||
            !refreshedMap ||
            !sameMapping(mapping, refreshedMap)
          )
            throw conflict();
          if (detail.body.state === "unavailable") throw unavailable();
          return Response.json(
            {
              ownerId: target.ownerId,
              resourceId: target.resourceId,
              revision: target.revision,
              body: detail.body,
            },
            {
              headers: {
                "Cache-Control": "private, no-store",
                Vary: "Cookie",
                "X-Content-Type-Options": "nosniff",
              },
            },
          );
        }
        const row = await db
          .prepare(
            "SELECT s.payload,s.status,r.status review_status,r.result review_result FROM cloud_sessions s LEFT JOIN cloud_reviews r ON r.session_id=s.id WHERE s.id=? AND s.owner=? AND s.created_at=? AND s.updated_at=? AND r.status IS ? AND r.graded_at IS ? AND r.imported_at IS ?",
          )
          .bind(
            mapping.legacyId,
            mapping.storageOwner,
            current.writtenAt,
            current.editedAt,
            current.review!.status,
            current.review!.gradedAt,
            current.review!.importedAt,
          )
          .first<{
            payload: string;
            status: string;
            review_status: string | null;
            review_result: string | null;
          }>();
        if (!row) throw conflict();
        if (
          typeof row.payload !== "string" ||
          new TextEncoder().encode(row.payload).byteLength > 2 * 1024 * 1024
        )
          throw unavailable();
        const payload: unknown = JSON.parse(row.payload);
        if (!payload || typeof payload !== "object" || Array.isArray(payload))
          throw unavailable();
        let reviewResult: unknown = null;
        if (row.review_result !== null) {
          if (
            typeof row.review_result !== "string" ||
            new TextEncoder().encode(row.review_result).byteLength >
              2 * 1024 * 1024
          )
            throw unavailable();
          reviewResult = JSON.parse(row.review_result);
          if (
            !reviewResult ||
            typeof reviewResult !== "object" ||
            Array.isArray(reviewResult)
          )
            throw unavailable();
        }
        const after = await metadata(mapping);
        const refreshedMap = await lookup(mapping.kind, target.resourceId);
        if (
          !after ||
          after.revision !== target.revision ||
          !refreshedMap ||
          !sameMapping(mapping, refreshedMap)
        )
          throw conflict();
        return Response.json(
          {
            ownerId: target.ownerId,
            resourceId: target.resourceId,
            revision: target.revision,
            status: row.status,
            body: payload,
            review:
              row.review_status === null
                ? null
                : { status: row.review_status, result: reviewResult },
          },
          {
            headers: {
              "Cache-Control": "private, no-store",
              Vary: "Cookie",
              "X-Content-Type-Options": "nosniff",
            },
          },
        );
      } catch (error) {
        if (error instanceof AccessError) throw error;
        throw unavailable();
      }
    },
  };
}

function mappedTask(id: string): Task {
  return {
    id,
    title: "网站任务正文",
    type: "other",
    due: null,
    next: "",
    notion: "",
    course: null,
    optional: false,
    completed: false,
    verified: false,
    overdue: false,
    withinWeek: false,
    changed: false,
  };
}

async function metadataRevision(
  mappingRevision: string,
  createdAt: string,
  updatedAt: string | null,
  extra: unknown = null,
) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([mappingRevision, createdAt, updatedAt, extra]),
    ),
  );
  return Array.from(new Uint8Array(bytes), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}
