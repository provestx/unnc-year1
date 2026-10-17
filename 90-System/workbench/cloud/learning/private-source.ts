import { z } from "zod";
import {
  aiDraftSchema,
  uuid,
  sha256,
  uploadMediaSchema,
  sourceUnitSchema,
  type Eligibility,
  type InitialQuestionSet,
  type LearningSourceSnapshot,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import {
  account,
  bytesHash,
  canonical,
  requestHash,
} from "../../lib/intake/primitives";
import { validatedStatus } from "../../lib/intake/status";
import { projectCourseCatalog } from "../../lib/materials/courses";
import { LearningError, type SqlCheck } from "../../lib/learning/domain";
import type { PrivateStorage } from "../intake/ports";
import { assertLearningSourceSignal } from "./source";

const revision = z.string().min(1).max(120);
const instant = z.string().datetime({ offset: true });
const byteLength = z
  .number()
  .int()
  .min(1)
  .max(20 * 1024 * 1024);
const originalRef = z
  .object({
    originalId: uuid,
    ownerId: uuid,
    serverSha256: sha256,
    privateStorageKey: z.string().min(1).max(500),
  })
  .strict();
const originalSchema = z
  .object({
    original: originalRef,
    intakeId: uuid,
    mediaType: uploadMediaSchema,
    revision,
  })
  .strict();
const receiptSchema = z
  .object({
    receiptId: uuid,
    intakeId: uuid,
    accountId: uuid,
    serverSha256: sha256,
    byteLength,
    originalId: uuid,
    verifiedAt: instant,
    materialVersionId: uuid,
    committedAt: instant,
    revokedAt: z.null(),
  })
  .strict();
const versionSchema = z
  .object({
    materialId: uuid,
    materialVersionId: uuid,
    courseId: uuid,
    serverSha256: sha256,
    canonicalSha256: sha256.nullable(),
    byteLength,
    mediaType: uploadMediaSchema,
    sourceUnit: sourceUnitSchema.optional(),
    pageCount: z.number().int().min(1).max(2000),
    revision,
  })
  .strict();
const pageSchema = z
  .object({
    page: z.number().int().min(1).max(2000),
    text: z.string().max(50000),
    unit: sourceUnitSchema.optional(),
  })
  .strict();
const recordSchema = z
  .object({
    ownerId: uuid,
    original: originalRef,
    byteLength,
    pages: z.array(pageSchema).min(1).max(2000),
    parsedRevision: revision,
    status: z.unknown(),
    draft: z.object({ revision, value: aiDraftSchema }).strict().nullable(),
    draftCompletion: z
      .object({
        draftRevision: revision,
        operationId: uuid,
        route: z.enum(["/intake/draft", "/materials/regenerate-questions"]),
        attempt: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    workDeadline: instant.nullable(),
  })
  .passthrough();
const rowSchema = z
  .object({
    versionId: uuid,
    versionRevision: revision,
    versionHash: sha256,
    versionPayload: z.string().min(1),
    courseId: uuid,
    coursePayload: z.string().min(1),
    scopePayload: z.string().nullable(),
    receiptId: uuid,
    receiptPayload: z.string().min(1),
    committedAt: instant,
    revokedAt: z.null(),
    originalId: uuid,
    originalRevision: revision,
    originalPayload: z.string().min(1),
    intakeId: uuid,
    intakeRevision: revision,
    intakeState: z.literal("committed"),
    intakePayload: z.string().min(1),
    completionPayload: z.string().nullable(),
  })
  .strict();

// One owner-filtered JOIN observes the original upload and its persisted parse.
// A missing/altered link never borrows another user's receipt or source text.
const snapshotSql = `SELECT
 v.version_id AS versionId,v.revision AS versionRevision,v.server_hash AS versionHash,v.payload AS versionPayload,
 c.course_id AS courseId,c.payload AS coursePayload,s.payload AS scopePayload,
 r.receipt_id AS receiptId,r.payload AS receiptPayload,r.committed_at AS committedAt,r.revoked_at AS revokedAt,
 o.original_id AS originalId,o.revision AS originalRevision,o.payload AS originalPayload,
 i.intake_id AS intakeId,i.revision AS intakeRevision,i.state AS intakeState,i.payload AS intakePayload,
 done.receipt AS completionPayload
 FROM material_upload_receipts r
 LEFT JOIN material_versions v ON v.version_id=r.version_id
 LEFT JOIN course_catalog c ON c.course_id=v.course_id
 LEFT JOIN workbench_snapshot s ON s.id='private-course:' || c.course_id
 LEFT JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id
 LEFT JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id
 LEFT JOIN material_intake_operations done ON done.actor_id=r.owner_id AND done.intake_id=i.intake_id
   AND done.operation_id=COALESCE(json_extract(i.payload,'$.draftCompletion.operationId'),json_extract(i.payload,'$.status.modelJob.operationId'))
   AND done.route=COALESCE(json_extract(i.payload,'$.draftCompletion.route'),'/intake/draft') AND done.state='complete'
 WHERE r.owner_id=? AND r.version_id=? AND r.committed_at IS NOT NULL
   AND (? IS NULL OR i.intake_id=?) AND (? IS NULL OR r.receipt_id=?)
 ORDER BY (r.revoked_at IS NOT NULL),
   CASE WHEN ?=1 THEN CASE WHEN json_array_length(i.payload,'$.draft.value.recallQuestions')>0
     AND done.receipt IS NOT NULL AND json_extract(done.receipt,'$.modelJob.state')='complete'
     AND json_extract(done.receipt,'$.draft.revision')=json_extract(i.payload,'$.draft.revision')
     THEN 0 ELSE 1 END ELSE 0 END,r.committed_at,r.receipt_id LIMIT 1`;

const snapshotBindings = (
  ownerId: string,
  versionId: string,
  options: { intakeId?: string; receiptId?: string; preferQuestions?: boolean },
) => [
  ownerId,
  versionId,
  options.intakeId ?? null,
  options.intakeId ?? null,
  options.receiptId ?? null,
  options.receiptId ?? null,
  options.preferQuestions ? 1 : 0,
];

export type PrivateOriginalSnapshot = {
  row: z.infer<typeof rowSchema>;
  ownerId: string;
  original: z.infer<typeof originalSchema>;
  receipt: z.infer<typeof receiptSchema>;
  version: z.infer<typeof versionSchema>;
  pages: z.infer<typeof pageSchema>[];
  title: string;
  recallQuestions: NonNullable<
    z.infer<typeof aiDraftSchema>["recallQuestions"]
  >;
  sourceDigest: string;
  lifecycleRevision: string | null;
};
const denied = () => new LearningError("SOURCE_UNAVAILABLE", 403);
export const isPrivateOriginalSelection = (setRevision: string) =>
  /^private-original-v1:[a-f0-9]{64}$/.test(setRevision);

export async function readPrivateOriginalSnapshot(
  db: D1Database,
  ownerId: string,
  versionId: string,
  options: {
    materialLifecycle?: boolean;
    allowQuestionGeneration?: boolean;
    // Question reads can prefer the later completed question-bearing upload
    // without changing the generic original/history selection.
    preferQuestions?: boolean;
    intakeId?: string;
    receiptId?: string;
    signal?: AbortSignal;
  } = {},
): Promise<PrivateOriginalSnapshot | null> {
  assertLearningSourceSignal(options.signal);
  if (
    !uuid.safeParse(ownerId).success ||
    !uuid.safeParse(versionId).success ||
    (options.intakeId !== undefined &&
      !uuid.safeParse(options.intakeId).success) ||
    (options.receiptId !== undefined &&
      !uuid.safeParse(options.receiptId).success)
  )
    throw denied();
  try {
    const raw = await db
      .prepare(snapshotSql)
      .bind(...snapshotBindings(ownerId, versionId, options))
      .first();
    assertLearningSourceSignal(options.signal);
    if (!raw) return null;
    const row = rowSchema.parse(raw);
    const stored = JSON.parse(row.versionPayload);
    const version = versionSchema.parse(stored.version);
    const original = originalSchema.parse(JSON.parse(row.originalPayload));
    const receipt = receiptSchema.parse(JSON.parse(row.receiptPayload));
    const record = recordSchema.parse(JSON.parse(row.intakePayload));
    const status = validatedStatus(record.status, ownerId, row.intakeId);
    if (
      record.workDeadline !== null &&
      !(
        options.allowQuestionGeneration &&
        status.modelJob?.intent === "recall_questions" &&
        status.modelJob.state === "running"
      )
    )
      throw denied();
    const course = projectCourseCatalog(
      JSON.parse(row.coursePayload),
      row.scopePayload,
      ownerId,
    );
    if (!course) throw denied();
    const statusReceipt = { ...receipt };
    Reflect.deleteProperty(statusReceipt, "revokedAt");
    if (
      row.versionId !== versionId ||
      version.materialVersionId !== versionId ||
      version.revision !== row.versionRevision ||
      version.serverSha256 !== row.versionHash ||
      version.courseId !== row.courseId ||
      course.courseId !== row.courseId ||
      receipt.receiptId !== row.receiptId ||
      receipt.materialVersionId !== versionId ||
      receipt.accountId !== ownerId ||
      receipt.intakeId !== row.intakeId ||
      receipt.originalId !== row.originalId ||
      receipt.committedAt !== row.committedAt ||
      Date.parse(receipt.verifiedAt) > Date.parse(receipt.committedAt) ||
      receipt.serverSha256 !== version.serverSha256 ||
      receipt.byteLength !== version.byteLength ||
      original.original.originalId !== row.originalId ||
      original.original.ownerId !== ownerId ||
      original.intakeId !== row.intakeId ||
      original.revision !== row.originalRevision ||
      original.original.serverSha256 !== version.serverSha256 ||
      original.mediaType !== version.mediaType ||
      original.original.privateStorageKey !==
        `original/${ownerId}/${row.originalId}` ||
      record.ownerId !== ownerId ||
      canonical(record.original) !== canonical(original.original) ||
      record.byteLength !== version.byteLength ||
      status.revision !== row.intakeRevision ||
      status.state !== "committed" ||
      canonical(status.receipt) !== canonical(statusReceipt) ||
      canonical(record.draft) !== canonical(status.draft) ||
      record.pages.length !== version.pageCount ||
      (status.document?.mediaType ?? "application/pdf") !== version.mediaType ||
      (status.document?.sourceUnit ?? "page") !==
        (version.sourceUnit ?? "page") ||
      (status.document && status.document.unitCount !== version.pageCount) ||
      record.pages.some(
        (page, index) =>
          page.page !== index + 1 ||
          (page.unit ?? "page") !== (version.sourceUnit ?? "page"),
      ) ||
      record.pages.reduce((sum, page) => sum + page.text.length, 0) > 250000
    )
      throw denied();
    assertLearningSourceSignal(options.signal);
    const lifecycle = options.materialLifecycle
      ? await db
          .prepare(
            "SELECT revision,state FROM material_lifecycle WHERE owner_id=? AND version_id=?",
          )
          .bind(ownerId, versionId)
          .first<{ revision: string; state: string }>()
      : null;
    assertLearningSourceSignal(options.signal);
    if (
      lifecycle &&
      (lifecycle.state !== "active" ||
        !uuid.safeParse(lifecycle.revision).success)
    )
      throw denied();
    const recallQuestions = record.draft?.value.recallQuestions ?? [];
    if (recallQuestions.length) {
      if (!row.completionPayload) throw denied();
      const completed = validatedStatus(
        JSON.parse(row.completionPayload),
        ownerId,
        row.intakeId,
      );
      if (
        completed.modelJob?.state !== "complete" ||
        canonical(completed.draft) !== canonical(record.draft) ||
        (record.draftCompletion &&
          (record.draftCompletion.draftRevision !== record.draft?.revision ||
            record.draftCompletion.operationId !==
              completed.modelJob.operationId ||
            record.draftCompletion.attempt !== completed.modelJob.attempt))
      )
        throw denied();
    }
    for (const question of recallQuestions)
      for (const source of question.sources) {
        const page = record.pages.find((page) => page.page === source.page);
        if (
          !page ||
          !page.text.includes(source.excerpt) ||
          !source.excerpt.trim() ||
          (source.unit ?? "page") !== (page.unit ?? "page")
        )
          throw denied();
      }
    const sourceDigest = await requestHash({
      domain: "private-original-source-v1",
      ownerId,
      row,
    });
    assertLearningSourceSignal(options.signal);
    return {
      row,
      recallQuestions,
      ownerId,
      original,
      receipt,
      version,
      pages: record.pages,
      title: z.string().min(1).max(200).parse(stored.title),
      sourceDigest,
      lifecycleRevision: lifecycle?.revision ?? null,
    };
  } catch (error) {
    if (error instanceof LearningError) throw error;
    throw denied();
  }
}

// The persisted, validated upload model response supplies the actual questions.
// The server derives IDs/hashes from the same original/parse snapshot; neither
// model-authored hashes nor missing questions can grant shared verification.
export async function privateOriginalQuestionSet(
  snapshot: PrivateOriginalSnapshot,
  signal?: AbortSignal,
): Promise<InitialQuestionSet | null> {
  assertLearningSourceSignal(signal);
  if (!snapshot.recallQuestions.length) return null;
  const digest = snapshot.sourceDigest;
  const setId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const questions = await Promise.all(
    snapshot.recallQuestions.map(async (question, index) => {
      const sourceText = await Promise.all(
        question.sources.map(async (source) => {
          assertLearningSourceSignal(signal);
          const excerptHash = await bytesHash(
            new TextEncoder().encode(source.excerpt),
          );
          assertLearningSourceSignal(signal);
          return {
            page: source.page,
            ...(source.unit ? { unit: source.unit } : {}),
            excerptHash,
            text: source.excerpt,
          };
        }),
      );
      assertLearningSourceSignal(signal);
      return {
        questionId: `PRIVATE-${digest.slice(0, 16)}-${index + 1}`,
        prompt: question.prompt,
        sources: sourceText.map((source) => ({
          page: source.page,
          excerptHash: source.excerptHash,
          ...(source.unit ? { unit: source.unit } : {}),
        })),
        sourceText,
      };
    }),
  );
  assertLearningSourceSignal(signal);
  return {
    setId,
    materialVersionId: snapshot.version.materialVersionId,
    revision: `private-original-v1:${digest}`,
    provenance: "private_original",
    questions,
  };
}

export function privateOriginalSnapshotChecks(
  snapshot: PrivateOriginalSnapshot,
  options: { materialLifecycle?: boolean } = {},
): SqlCheck[] {
  const r = snapshot.row;
  return [
    {
      sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM (${snapshotSql}) current
      WHERE versionId=? AND versionRevision=? AND versionHash=? AND versionPayload=?
      AND courseId=? AND coursePayload=? AND scopePayload IS ?
      AND receiptId=? AND receiptPayload=? AND committedAt=? AND revokedAt IS NULL
      AND originalId=? AND originalRevision=? AND originalPayload=?
      AND intakeId=? AND intakeRevision=? AND intakeState='committed' AND intakePayload=?
      AND completionPayload IS ?) THEN 1 ELSE 0 END`,
      bindings: [
        ...snapshotBindings(snapshot.ownerId, r.versionId, {
          intakeId: r.intakeId,
          receiptId: r.receiptId,
        }),
        r.versionId,
        r.versionRevision,
        r.versionHash,
        r.versionPayload,
        r.courseId,
        r.coursePayload,
        r.scopePayload,
        r.receiptId,
        r.receiptPayload,
        r.committedAt,
        r.originalId,
        r.originalRevision,
        r.originalPayload,
        r.intakeId,
        r.intakeRevision,
        r.intakePayload,
        r.completionPayload,
      ],
    },
    ...(options.materialLifecycle
      ? [
          {
            sql: "SELECT CASE WHEN COALESCE((SELECT revision FROM material_lifecycle WHERE owner_id=? AND version_id=?),'-')=? AND NOT EXISTS(SELECT 1 FROM material_lifecycle WHERE owner_id=? AND version_id=? AND state!='active') THEN 1 ELSE 0 END",
            bindings: [
              snapshot.ownerId,
              r.versionId,
              snapshot.lifecycleRevision ?? "-",
              snapshot.ownerId,
              r.versionId,
            ],
          },
        ]
      : []),
  ];
}

export function createD1PrivateLearningSource(
  db: D1Database,
  storage: PrivateStorage,
  options: { materialLifecycle?: boolean } = {},
) {
  async function load(
    principal: TrustedPrincipal,
    versionId: string,
    signal?: AbortSignal,
  ) {
    assertLearningSourceSignal(signal);
    const ownerId = account(principal, "own:learning:read");
    const snapshot = await readPrivateOriginalSnapshot(db, ownerId, versionId, {
      ...options,
      preferQuestions: true,
      signal,
    });
    assertLearningSourceSignal(signal);
    if (!snapshot) return null;
    const bytes = await storage.get(
      snapshot.original.original.privateStorageKey,
    );
    assertLearningSourceSignal(signal);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength !== snapshot.receipt.byteLength ||
      (await bytesHash(bytes)) !== snapshot.receipt.serverSha256
    )
      throw denied();
    assertLearningSourceSignal(signal);
    // Metadata may have been revoked while the object read was in flight.
    const current = await readPrivateOriginalSnapshot(db, ownerId, versionId, {
      ...options,
      intakeId: snapshot.row.intakeId,
      receiptId: snapshot.row.receiptId,
      signal,
    });
    assertLearningSourceSignal(signal);
    if (
      !current ||
      current.sourceDigest !== snapshot.sourceDigest ||
      current.lifecycleRevision !== snapshot.lifecycleRevision
    )
      throw denied();
    return snapshot;
  }
  return {
    async learningSourceSnapshot(
      principal: TrustedPrincipal,
      versionId: string,
      signal?: AbortSignal,
    ): Promise<LearningSourceSnapshot | null> {
      const snapshot = await load(principal, versionId, signal);
      assertLearningSourceSignal(signal);
      if (!snapshot) return null;
      const initialQuestions = await privateOriginalQuestionSet(
        snapshot,
        signal,
      );
      assertLearningSourceSignal(signal);
      return {
        eligibility: {
          materialVersionId: versionId,
          receiptId: snapshot.receipt.receiptId,
          eligible: true,
          reason: "verified_upload",
          cleanState: "failed",
          availablePages: [],
          initialQuestions: initialQuestions ? "ready" : "unavailable",
        },
        initialQuestions,
        qualificationRevision: snapshot.lifecycleRevision,
      };
    },
    async eligibility(
      principal: TrustedPrincipal,
      versionId: string,
    ): Promise<Eligibility | null> {
      const snapshot = await load(principal, versionId);
      if (!snapshot) return null;
      return {
        materialVersionId: versionId,
        receiptId: snapshot.receipt.receiptId,
        eligible: true,
        reason: "verified_upload",
        cleanState: "failed",
        availablePages: [],
        initialQuestions: (await privateOriginalQuestionSet(snapshot))
          ? "ready"
          : "unavailable",
      };
    },
    async initialQuestions(
      principal: TrustedPrincipal,
      versionId: string,
    ): Promise<InitialQuestionSet | null> {
      const snapshot = await load(principal, versionId);
      return snapshot ? privateOriginalQuestionSet(snapshot) : null;
    },
    async learningSourceRevision(
      principal: TrustedPrincipal,
      versionId: string,
    ): Promise<string | null> {
      return (await load(principal, versionId))?.lifecycleRevision ?? null;
    },
  };
}
