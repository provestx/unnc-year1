import { z } from "zod";
import {
  aiDraftSchema,
  uuid,
  sha256,
  uploadMediaSchema,
  sourceUnitSchema,
  type MaterialAvailability,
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
import { INTAKE_AI_LIMITS } from "../../lib/intake/validation";
import { projectCourseCatalog } from "../../lib/materials/courses";
import { LearningError, type SqlCheck } from "../../lib/learning/domain";
import type { PrivateStorage } from "../intake/ports";
import {
  isIsolatedLargeOriginal,
  largeOriginalIsolation,
  type R2LargeUploadStorage,
} from "../intake/large-upload-storage";
import { inflightReadOn } from "../access/inflight-read";
import { assertLearningSourceSignal } from "./source";
import { peekCompletedOcrSource, readCompletedOcrSource } from "./ocr-source";
import {
  ownedMaterialSchema,
  type OwnedMaterial,
} from "../../lib/materials/display";

const revision = z.string().min(1).max(120);
const instant = z.string().datetime({ offset: true });
const byteLength = z.number().int().min(1).max(100_000_000);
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
    text: z.string().max(INTAKE_AI_LIMITS.parsedCharacters),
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
// Metadata belongs only to the read projection. Transaction checks and
// immutable source digests use the original evidence columns exclusively.
function selectSnapshot(metadata = false, lifecycle = false, probeOcr = false) {
  return `SELECT
 v.version_id AS versionId,v.revision AS versionRevision,v.server_hash AS versionHash,v.payload AS versionPayload,
 c.course_id AS courseId,c.payload AS coursePayload,s.payload AS scopePayload,
 r.receipt_id AS receiptId,r.payload AS receiptPayload,r.committed_at AS committedAt,r.revoked_at AS revokedAt,
 o.original_id AS originalId,o.revision AS originalRevision,o.payload AS originalPayload,
 i.intake_id AS intakeId,i.revision AS intakeRevision,i.state AS intakeState,i.payload AS intakePayload,
 done.receipt AS completionPayload
 ${metadata ? ", names.display_name AS displayName" : ""}
 ${lifecycle ? ", life.state AS lifeState, life.revision AS lifeRevision" : ""}
 ${probeOcr ? ", EXISTS(SELECT 1 FROM material_ocr_revisions ocr WHERE ocr.owner_id=r.owner_id AND ocr.version_id=r.version_id) AS hasOcr" : ""}
 FROM material_upload_receipts r
 ${metadata ? "LEFT JOIN material_display_names names ON names.owner_id=r.owner_id AND names.version_id=r.version_id" : ""}
 ${lifecycle ? "LEFT JOIN material_lifecycle life ON life.owner_id=r.owner_id AND life.version_id=r.version_id" : ""}
 LEFT JOIN material_versions v ON v.version_id=r.version_id
 LEFT JOIN course_catalog c ON c.course_id=v.course_id
 LEFT JOIN workbench_snapshot s ON s.id='private-course:' || c.course_id
 LEFT JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id
 LEFT JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id
 LEFT JOIN material_intake_operations done ON done.actor_id=r.owner_id AND done.intake_id=i.intake_id
   AND done.operation_id=COALESCE(json_extract(i.payload,'$.draftCompletion.operationId'),json_extract(i.payload,'$.status.modelJob.operationId'))
   AND done.route=COALESCE(json_extract(i.payload,'$.draftCompletion.route'),CASE WHEN json_type(i.payload,'$.status.generatedQuestions')='object' THEN '/materials/regenerate-questions' ELSE '/intake/draft' END) AND done.state='complete'
 WHERE r.owner_id=? AND r.version_id=? AND r.committed_at IS NOT NULL
   AND (? IS NULL OR i.intake_id=?) AND (? IS NULL OR r.receipt_id=?)
 ORDER BY (r.revoked_at IS NOT NULL),
   CASE WHEN ?=1 THEN CASE WHEN (json_array_length(i.payload,'$.draft.value.recallQuestions')>0
     OR json_array_length(i.payload,'$.status.generatedQuestions.questions')>0)
     AND done.receipt IS NOT NULL AND json_extract(done.receipt,'$.modelJob.state')='complete'
     AND (json_extract(done.receipt,'$.draft.revision')=json_extract(i.payload,'$.draft.revision')
       OR json_extract(done.receipt,'$.generatedQuestions.operationId')=json_extract(i.payload,'$.status.generatedQuestions.operationId'))
     THEN 0 ELSE 1 END ELSE 0 END,r.committed_at,r.receipt_id LIMIT 1`;
}
const snapshotSql = selectSnapshot();
const metadataSql = selectSnapshot(true);
const lifecycleSql = selectSnapshot(true, true);
const sourceSql = selectSnapshot(true, false, true);
const sourceLifecycleSql = selectSnapshot(true, true, true);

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
  hasOcrRevision?: boolean;
};
const denied = () => new LearningError("SOURCE_UNAVAILABLE", 403);
export const isPrivateOriginalSelection = (setRevision: string) =>
  /^private-original-v1:[a-f0-9]{64}$/.test(setRevision);
export const isPrivatePageSelection = (setRevision: string) =>
  /^private-pages-v1:[a-f0-9]{64}$/.test(setRevision);

export async function readPrivateOriginalSnapshot(
  db: D1Database,
  ownerId: string,
  versionId: string,
  options: {
    materialLifecycle?: boolean;
    allowQuestionGeneration?: boolean;
    probeOcr?: boolean;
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
    const lifecycleEnabled = !!options.materialLifecycle;
    const sql = options.probeOcr
      ? lifecycleEnabled
        ? sourceLifecycleSql
        : sourceSql
      : lifecycleEnabled
        ? lifecycleSql
        : metadataSql;
    const raw = await db
      .prepare(sql)
      .bind(...snapshotBindings(ownerId, versionId, options))
      .first<{
        displayName: string | null;
        lifeState: string | null;
        lifeRevision: string | null;
        hasOcr?: number;
      }>();
    assertLearningSourceSignal(options.signal);
    if (!raw) return null;
    const { displayName, lifeState, lifeRevision, hasOcr, ...evidence } = raw;
    if (
      lifecycleEnabled &&
      (lifeState !== null || lifeRevision !== null) &&
      (lifeState !== "active" || !uuid.safeParse(lifeRevision).success)
    )
      throw denied();
    const row = rowSchema.parse(evidence);
    const stored = JSON.parse(row.versionPayload);
    const version = versionSchema.parse(stored.version);
    const original = originalSchema.parse(JSON.parse(row.originalPayload));
    const receipt = receiptSchema.parse(JSON.parse(row.receiptPayload));
    const record = recordSchema.parse(JSON.parse(row.intakePayload));
    const status = validatedStatus(record.status, ownerId, row.intakeId);
    // workDeadline is a worker lease, not an access gate. Owner preview and
    // understanding reads must stay available while question generation runs
    // or after the lease expires without a recovery write.
    const generatingQuestions =
      status.modelJob?.intent === "recall_questions" &&
      ["queued", "running", "unknown"].includes(status.modelJob.state);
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
      (original.original.privateStorageKey !==
        `original/${ownerId}/${row.originalId}` &&
        !isIsolatedLargeOriginal(
          ownerId,
          row.originalId,
          original.original.privateStorageKey,
        )) ||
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
      record.pages.reduce((sum, page) => sum + page.text.length, 0) >
        INTAKE_AI_LIMITS.parsedCharacters
    )
      throw denied();
    assertLearningSourceSignal(options.signal);
    const recallQuestions =
      record.draft?.value.recallQuestions ??
      status.generatedQuestions?.questions ??
      [];
    if (recallQuestions.length && !generatingQuestions) {
      if (!row.completionPayload) throw denied();
      const completed = validatedStatus(
        JSON.parse(row.completionPayload),
        ownerId,
        row.intakeId,
      );
      if (
        completed.modelJob?.state !== "complete" ||
        canonical(completed.draft) !== canonical(record.draft) ||
        canonical(completed.generatedQuestions ?? null) !==
          canonical(status.generatedQuestions ?? null) ||
        (record.draftCompletion &&
          (record.draftCompletion.draftRevision !== record.draft?.revision ||
            record.draftCompletion.operationId !==
              completed.modelJob.operationId ||
            record.draftCompletion.attempt !== completed.modelJob.attempt))
      )
        throw denied();
    }
    const pagesByNumber = new Map(
      record.pages.map((page) => [page.page, page]),
    );
    for (const question of recallQuestions)
      for (const source of question.sources) {
        const page = pagesByNumber.get(source.page);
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
      title: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .parse(displayName ?? record.filename),
      sourceDigest,
      lifecycleRevision: lifeRevision ?? null,
      ...(options.probeOcr ? { hasOcrRevision: hasOcr !== 0 } : {}),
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
        ...(question.rubricPoints
          ? { rubricPoints: question.rubricPoints }
          : {}),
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

function digestSetId(digest: string) {
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export async function privateOriginalPageSourceSet(
  snapshot: PrivateOriginalSnapshot,
  signal?: AbortSignal,
): Promise<InitialQuestionSet | null> {
  assertLearningSourceSignal(signal);
  // Each independently selectable fragment has exactly one verifiable page.
  // Keep the original first-fragment IDs for existing saved sessions.
  const pages = snapshot.pages.flatMap((page) => {
    const chunks: {
      page: number;
      unit?: typeof page.unit;
      text: string;
      offset: number;
    }[] = [];
    const text = page.text.trim();
    for (let offset = 0; offset < text.length; offset += 4000) {
      const chunk = text.slice(offset, offset + 4000);
      if (chunk.trim()) chunks.push({ ...page, text: chunk, offset });
    }
    return chunks;
  });
  if (!pages.length) return null;
  const digest = snapshot.sourceDigest;
  const questions = await Promise.all(
    pages.map(async (page) => {
      assertLearningSourceSignal(signal);
      const text = page.text;
      const excerptHash = await bytesHash(new TextEncoder().encode(text));
      assertLearningSourceSignal(signal);
      const source = {
        page: page.page,
        excerptHash,
        ...(page.unit ? { unit: page.unit } : {}),
      };
      return {
        questionId:
          `PAGE-${digest.slice(0, 16)}-${page.page}` +
          (page.offset ? `-${page.offset}` : ""),
        prompt:
          page.unit === "slide"
            ? `第 ${page.page} 张幻灯片`
            : `第 ${page.page} 页资料`,
        sources: [source],
        sourceText: [{ ...source, text }],
      };
    }),
  );
  assertLearningSourceSignal(signal);
  return {
    setId: digestSetId(digest),
    materialVersionId: snapshot.version.materialVersionId,
    revision: `private-pages-v1:${digest}`,
    provenance: "private_pages",
    questions,
  };
}

export async function privateOcrQuestionSet(
  db: D1Database,
  snapshot: PrivateOriginalSnapshot,
  signal?: AbortSignal,
) {
  assertLearningSourceSignal(signal);
  const ocr = await readCompletedOcrSource(db, snapshot);
  assertLearningSourceSignal(signal);
  if (!ocr || !ocr.questions.length) return null;
  const set = await privateOriginalQuestionSet(
    {
      ...snapshot,
      sourceDigest: ocr.digest,
      pages: ocr.pages,
      recallQuestions: ocr.questions,
    },
    signal,
  );
  if (!set) return null;
  return {
    set: {
      ...set,
      revision: `private-ocr-v1:${ocr.digest}`,
      provenance: "private_ocr" as const,
    },
    checks: ocr.checks,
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
  options: {
    materialLifecycle?: boolean;
    largeOriginalStorage?: R2LargeUploadStorage;
  } = {},
) {
  const describe = async (
    snapshot: PrivateOriginalSnapshot | null,
    signal?: AbortSignal,
  ): Promise<LearningSourceSnapshot | null> => {
    assertLearningSourceSignal(signal);
    if (!snapshot) return null;
    // Only an explicit absence observed on this owner/version may skip
    // the lookup. Positive and unknown results require full OCR validation.
    const ocr =
      snapshot.hasOcrRevision === false
        ? null
        : await peekCompletedOcrSource(db, snapshot);
    assertLearningSourceSignal(signal);
    const initialQuestions =
      (await privateOriginalQuestionSet(snapshot, signal)) ??
      (ocr?.questions.length
        ? (await privateOcrQuestionSet(db, snapshot, signal))?.set
        : null) ??
      null;
    assertLearningSourceSignal(signal);
    // Do not hash a whole PDF for ordinary practice reads. Page text can
    // cover pages that no generated question cites. This loader stays on
    // the authorized server snapshot and is never sent in the API response.
    let pages: Promise<InitialQuestionSet | null> | undefined;
    const loadPages = () =>
      (pages ??= privateOriginalPageSourceSet(
        ocr
          ? { ...snapshot, pages: ocr.pages, sourceDigest: ocr.digest }
          : snapshot,
        signal,
      ));
    const understandingQuestions = initialQuestions ?? (await loadPages());
    assertLearningSourceSignal(signal);
    return {
      availability: {
        materialVersionId: snapshot.version.materialVersionId,
        receiptId: snapshot.receipt.receiptId,
        available: true,
        initialQuestions: initialQuestions ? "ready" : "unavailable",
        pageText:
          snapshot.pages.some((page) => page.text.trim()) ||
          Boolean(ocr?.pages.some((page) => page.text.trim()))
            ? "present"
            : "empty",
      },
      initialQuestions,
      understandingQuestions,
      ...(initialQuestions && snapshot.version.mediaType === "application/pdf"
        ? { loadUnderstandingPages: loadPages }
        : {}),
      qualificationRevision: snapshot.lifecycleRevision,
    };
  };
  async function load(
    principal: TrustedPrincipal,
    versionId: string,
    signal?: AbortSignal,
    probeOcr = true,
  ) {
    assertLearningSourceSignal(signal);
    const ownerId = account(principal, "own:learning:read");
    // Do not share this multi-phase original read. An AbortSignal belongs to
    // one caller; coalescing the R2/D1 work would either ignore abort between
    // phases or bind that signal into another caller of the same request.
    const snapshot = await readPrivateOriginalSnapshot(db, ownerId, versionId, {
      ...options,
      preferQuestions: true,
      signal,
    });
    assertLearningSourceSignal(signal);
    if (!snapshot) return null;
    if (snapshot.receipt.byteLength > 20 * 1024 * 1024) {
      const ref = snapshot.original.original;
      if (
        !options.largeOriginalStorage ||
        !(await options.largeOriginalStorage.verifyOriginal(
          {
            ownerId: ref.ownerId,
            originalId: ref.originalId,
            byteLength: snapshot.receipt.byteLength,
            serverSha256: snapshot.receipt.serverSha256,
            ...largeOriginalIsolation(ref),
          },
          signal,
        ))
      )
        throw denied();
    } else {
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
    }
    assertLearningSourceSignal(signal);
    // Metadata may have been revoked while the object read was in flight.
    const current = await readPrivateOriginalSnapshot(db, ownerId, versionId, {
      ...options,
      intakeId: snapshot.row.intakeId,
      receiptId: snapshot.row.receiptId,
      probeOcr,
      signal,
    });
    assertLearningSourceSignal(signal);
    if (
      !current ||
      current.sourceDigest !== snapshot.sourceDigest ||
      current.lifecycleRevision !== snapshot.lifecycleRevision
    )
      throw denied();
    // Use the check after reading the original, never a pre-read observation.
    return { ...snapshot, hasOcrRevision: current.hasOcrRevision };
  }
  return {
    // Listing reveals only display metadata. It checks persisted ownership,
    // receipt and lifecycle links without claiming the original bytes exist.
    // Opening/initial questions/model execution still use the full load above.
    async library(
      principal: TrustedPrincipal,
      versionIds?: readonly string[],
      beforeVersionId?: string,
    ): Promise<OwnedMaterial[]> {
      const ownerId = account(principal, "own:learning:read");
      if (
        beforeVersionId &&
        (!uuid.safeParse(beforeVersionId).success || versionIds)
      )
        throw denied();
      if (
        versionIds &&
        (versionIds.length > 10000 ||
          versionIds.some((id) => !uuid.safeParse(id).success))
      )
        throw denied();
      if (versionIds?.length === 0) return [];
      try {
        let cursor: { committedAt: string; receiptId: string } | undefined;
        if (beforeVersionId) {
          const found = await db
            .prepare(
              `SELECT committed_at committedAt,receipt_id receiptId
            FROM material_upload_receipts WHERE owner_id=? AND version_id=?
            AND committed_at IS NOT NULL AND revoked_at IS NULL
            ORDER BY committed_at,receipt_id LIMIT 1`,
            )
            .bind(ownerId, beforeVersionId)
            .first<{ committedAt: string; receiptId: string }>();
          if (
            !found ||
            !instant.safeParse(found.committedAt).success ||
            !uuid.safeParse(found.receiptId).success
          )
            throw denied();
          cursor = found;
        }
        const result: OwnedMaterial[] = [];
        // Continue past inaccessible course projections without presenting a short
        // page as the end of the owner’s library. Keep work bounded per request.
        for (let page = 0; page < 10; page++) {
          const rows = await db
            .prepare(
              `SELECT r.version_id versionId,r.committed_at committedAt,r.receipt_id receiptId,
        r.payload receiptPayload,v.payload versionPayload,v.revision versionRevision,v.server_hash versionHash,
        c.payload coursePayload,c.course_id courseId,s.payload scopePayload,
        o.payload originalPayload,o.original_id originalId,o.revision originalRevision,
        i.intake_id intakeId,i.revision intakeRevision,
        json_object('ownerId',json_extract(i.payload,'$.ownerId'),'original',json_extract(i.payload,'$.original'),
          'filename',json_extract(i.payload,'$.filename'),'uploadedAt',json_extract(i.payload,'$.uploadedAt'),'byteLength',json_extract(i.payload,'$.byteLength'),
          'revision',json_extract(i.payload,'$.status.revision'),'receipt',json_extract(i.payload,'$.status.receipt')) intakeMetadata,
        n.display_name displayName,n.revision nameRevision,
        l.state lifecycleState,l.revision lifecycleRevision,
        CASE WHEN COALESCE(json_array_length(i.payload,'$.draft.value.recallQuestions'),0)>0
          OR COALESCE(json_array_length(i.payload,'$.status.generatedQuestions.questions'),0)>0
          OR COALESCE(json_array_length(json_extract(ocr.payload,'$.checkpoint.result.draft.recallQuestions')),0)>0
          THEN 1 ELSE 0 END hasQuestions,
        CASE WHEN json_extract(i.payload,'$.status.modelJob.intent')='recall_questions'
          AND json_extract(i.payload,'$.status.modelJob.state') IN ('running','queued')
          THEN 0
          WHEN json_type(ocr.payload,'$.checkpoint.result.draft')='object' THEN 1
          WHEN json_type(i.payload,'$.status.generatedQuestions.questions')='array' THEN 1
          ELSE 0 END hasFinishedQuestionAttempt,
        CASE WHEN EXISTS (
            SELECT 1 FROM json_each(COALESCE(json_extract(ocr.payload,'$.checkpoint.result.pages'),'[]'))
            WHERE length(trim(COALESCE(json_extract(value,'$.text'),'')))>0
          ) THEN 1
          WHEN json_type(i.payload,'$.emptyPageCount')='integer'
          AND COALESCE(json_array_length(i.payload,'$.pages'),0)
            > CAST(json_extract(i.payload,'$.emptyPageCount') AS INTEGER)
          THEN 1
          WHEN EXISTS (
            SELECT 1 FROM json_each(COALESCE(json_extract(i.payload,'$.pages'),'[]'))
            WHERE length(trim(COALESCE(json_extract(value,'$.text'),'')))>0
          ) THEN 1 ELSE 0 END hasPageText
        FROM material_upload_receipts r
        JOIN material_versions v ON v.version_id=r.version_id
        JOIN course_catalog c ON c.course_id=v.course_id
        LEFT JOIN workbench_snapshot s ON s.id='private-course:'||c.course_id
        JOIN material_originals o ON o.original_id=r.original_id AND o.owner_id=r.owner_id AND o.intake_id=r.intake_id
        JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id AND i.state='committed'
        LEFT JOIN material_ocr_revisions ocr ON ocr.owner_id=r.owner_id AND ocr.version_id=r.version_id AND ocr.state='complete'
        LEFT JOIN material_display_names n ON n.owner_id=r.owner_id AND n.version_id=r.version_id
        LEFT JOIN material_lifecycle l ON l.owner_id=r.owner_id AND l.version_id=r.version_id
        WHERE r.owner_id=? AND r.version_id IS NOT NULL AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL
        AND (l.state IS NULL OR l.state!='withdrawn')
        AND (?=0 OR r.version_id IN (SELECT value FROM json_each(?)))
        AND (? IS NULL OR r.committed_at < ? OR (r.committed_at = ? AND r.receipt_id > ?))
        AND NOT EXISTS(SELECT 1 FROM material_upload_receipts other WHERE other.owner_id=r.owner_id AND other.version_id=r.version_id
          AND other.committed_at IS NOT NULL AND other.revoked_at IS NULL
          AND (other.committed_at<r.committed_at OR (other.committed_at=r.committed_at AND other.receipt_id<r.receipt_id)))
        ORDER BY r.committed_at DESC,r.receipt_id LIMIT ?`,
            )
            .bind(
              ownerId,
              versionIds ? 1 : 0,
              JSON.stringify(versionIds ?? []),
              cursor?.committedAt ?? null,
              cursor?.committedAt ?? null,
              cursor?.committedAt ?? null,
              cursor?.receiptId ?? null,
              versionIds ? versionIds.length + 1 : 1000,
            )
            .all<Record<string, unknown>>();
          if (!rows.success) throw new LearningError("UNAVAILABLE", 503, true);
          for (const row of rows.results) {
            try {
              const receipt = receiptSchema.parse(
                JSON.parse(String(row.receiptPayload)),
              );
              const version = versionSchema.parse(
                JSON.parse(String(row.versionPayload)).version,
              );
              const original = originalSchema.parse(
                JSON.parse(String(row.originalPayload)),
              );
              const intake = z
                .object({
                  ownerId: uuid,
                  original: originalRef,
                  filename: z.string().min(1).max(200),
                  uploadedAt: instant.nullable().optional(),
                  byteLength,
                  revision,
                  receipt: receiptSchema.omit({ revokedAt: true }),
                })
                .strict()
                .parse(JSON.parse(String(row.intakeMetadata)));
              const course = projectCourseCatalog(
                JSON.parse(String(row.coursePayload)),
                row.scopePayload as string | null,
                ownerId,
              );
              if (!course) continue;
              const statusReceipt = { ...receipt };
              Reflect.deleteProperty(statusReceipt, "revokedAt");
              if (
                receipt.accountId !== ownerId ||
                intake.ownerId !== ownerId ||
                original.original.ownerId !== ownerId
              )
                throw denied();
              if (
                receipt.receiptId !== row.receiptId ||
                receipt.materialVersionId !== row.versionId ||
                version.materialVersionId !== row.versionId ||
                receipt.intakeId !== row.intakeId ||
                original.intakeId !== row.intakeId ||
                receipt.originalId !== row.originalId ||
                original.original.originalId !== row.originalId ||
                original.revision !== row.originalRevision ||
                receipt.committedAt !== row.committedAt ||
                Date.parse(receipt.verifiedAt) >
                  Date.parse(receipt.committedAt) ||
                version.revision !== row.versionRevision ||
                version.serverSha256 !== row.versionHash ||
                version.courseId !== row.courseId ||
                course.courseId !== row.courseId ||
                receipt.serverSha256 !== version.serverSha256 ||
                original.original.serverSha256 !== version.serverSha256 ||
                receipt.byteLength !== version.byteLength ||
                intake.byteLength !== version.byteLength ||
                original.mediaType !== version.mediaType ||
                (original.original.privateStorageKey !==
                  `original/${ownerId}/${String(row.originalId)}` &&
                  !isIsolatedLargeOriginal(
                    ownerId,
                    String(row.originalId),
                    original.original.privateStorageKey,
                  )) ||
                canonical(intake.original) !== canonical(original.original) ||
                intake.revision !== row.intakeRevision ||
                canonical(intake.receipt) !== canonical(statusReceipt)
              )
                continue;
              if (row.lifecycleState !== null) {
                if (
                  !uuid.safeParse(row.lifecycleRevision).success ||
                  !["active", "withdrawn"].includes(String(row.lifecycleState))
                )
                  continue;
                if (row.lifecycleState !== "active") continue;
              }
              result.push(
                ownedMaterialSchema.parse({
                  materialVersionId: row.versionId,
                  filename: intake.filename,
                  displayName: row.displayName ?? intake.filename,
                  nameRevision: row.nameRevision ?? null,
                  courseId: version.courseId,
                  committedAt: row.committedAt,
                  uploadedAt: intake.uploadedAt ?? undefined,
                  originalId: original.original.originalId,
                  sourceReady:
                    Number(row.hasQuestions) === 1
                      ? "questions"
                      : Number(row.hasFinishedQuestionAttempt) === 1
                        ? "empty_questions"
                        : Number(row.hasPageText) === 1
                          ? "page_text"
                          : "none",
                }),
              );
              if (!versionIds && result.length === 1000) return result;
            } catch (error) {
              // A mismatched owner stays a denial. One unreadable receipt does not.
              if (error instanceof LearningError) throw error;
              continue;
            }
          }
          if (versionIds || rows.results.length < 1000) return result;
          const last = rows.results.at(-1);
          if (
            !last ||
            !instant.safeParse(last.committedAt).success ||
            !uuid.safeParse(last.receiptId).success
          )
            throw new LearningError("UNAVAILABLE", 503, true);
          cursor = {
            committedAt: String(last.committedAt),
            receiptId: String(last.receiptId),
          };
        }
        // An unfinished scan is a retryable read, not a denial of this owner.
        throw new LearningError("UNAVAILABLE", 503, true);
      } catch (error) {
        if (error instanceof LearningError) throw error;
        throw new LearningError("UNAVAILABLE", 503, true);
      }
    },
    async learningSourceMetadata(
      principal: TrustedPrincipal,
      versionId: string,
      signal?: AbortSignal,
    ): Promise<LearningSourceSnapshot | null> {
      const ownerId = account(principal, "own:learning:read");
      assertLearningSourceSignal(signal);
      const value = await inflightReadOn(
        db,
        `learning-source-meta:${ownerId}:${versionId}`,
        async () => {
          const snapshot = await readPrivateOriginalSnapshot(
            db,
            ownerId,
            versionId,
            { ...options, preferQuestions: true, probeOcr: true },
          );
          const metadata = await describe(snapshot);
          return metadata && snapshot
            ? { ...metadata, title: snapshot.title }
            : null;
        },
      );
      assertLearningSourceSignal(signal);
      return value;
    },
    async learningSourceSnapshot(
      principal: TrustedPrincipal,
      versionId: string,
      signal?: AbortSignal,
    ): Promise<LearningSourceSnapshot | null> {
      const snapshot = await load(principal, versionId, signal);
      assertLearningSourceSignal(signal);
      if (!snapshot) return null;
      return describe(snapshot, signal);
    },
    async availability(
      principal: TrustedPrincipal,
      versionId: string,
    ): Promise<MaterialAvailability | null> {
      const snapshot = await load(principal, versionId);
      if (!snapshot) return null;
      return (await describe(snapshot))?.availability ?? null;
    },
    async initialQuestions(
      principal: TrustedPrincipal,
      versionId: string,
    ): Promise<InitialQuestionSet | null> {
      const snapshot = await load(principal, versionId);
      return snapshot
        ? ((await describe(snapshot))?.initialQuestions ?? null)
        : null;
    },
    async learningSourceRevision(
      principal: TrustedPrincipal,
      versionId: string,
    ): Promise<string | null> {
      return (
        (await load(principal, versionId, undefined, false))
          ?.lifecycleRevision ?? null
      );
    },
  };
}
