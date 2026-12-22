import type { VisualBatchState } from "./visual-batch-state";
import type {
  AiDraft,
  IntakeStatus,
  OriginalRef,
  UploadReceipt,
  MaterialVersion,
  CleanManifest,
  CourseIdentity,
  InitialQuestionSet,
  UploadMediaType,
  SourceUnit,
} from "../../lib/stage2-contracts";
import type { AutomaticUploadIntent } from "./automatic-processing";
import type { TextBatchState } from "./batch-state";

export type ParsedPage = { page: number; text: string; unit?: SourceUnit };
export type PdfAnnotations = {
  version: 1;
  entries: { page: number; text: string }[];
  handwritingPages: number[];
  partial: boolean;
};
export type ParsedDocument = {
  mediaType: UploadMediaType;
  sourceUnit?: SourceUnit;
  pages: readonly ParsedPage[];
  pageCount?: number;
  warnings?: readonly string[];
  pdfAnnotations?: PdfAnnotations;
  // Private, bounded parser-derived images; never returned to the client.
  derivedVisualPages?: readonly {
    page: number;
    bytes: Uint8Array;
    mediaType: "image/jpeg";
  }[];
  hasImageObjects?: boolean;
  visualEmptyPages?: readonly number[];
};
export type ParsePageRange = { first: number; last: number };
export interface DocumentParser {
  parse(
    bytes: Uint8Array,
    filename: string,
    options?: {
      signal?: AbortSignal;
      allowEmptyPdf?: boolean;
      pageRange?: ParsePageRange;
    },
  ): Promise<ParsedDocument>;
  // Optional trusted server parser. The supplied reader is owner-bound,
  // version-verified and bounded; implementations must honor cancellation.
  parseRange?(
    source: {
      byteLength: number;
      serverSha256: string;
      read(offset: number, length: number): Promise<Uint8Array>;
    },
    filename: string,
    options: {
      signal: AbortSignal;
      allowEmptyPdf: boolean;
      pageRange?: ParsePageRange;
    },
  ): Promise<ParsedDocument>;
}
export interface PrivateStorage {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  remove(key: string): Promise<void>;
}
export type ParseJob = { intakeId: string; revision: string; attempt: number };
export interface ParseDispatcher {
  enqueue(job: ParseJob): Promise<void>;
}
export type IntakeRecord = {
  largePdfPreparation?: {
    // A text-only checkpoint has no R2 page images or model operations.
    pageOcr?: { engine: "tesseract-v1"; through: number; failure?: string };
    compactOcr?: true;
    version: 1;
    originalSha256: string;
    originalVersion: string;
    sourceHash: string;
    state: "collecting" | "ready";
    images: {
      page: number;
      sha256: string;
      byteLength: number;
      mediaType: "image/jpeg";
      privateRef: string;
      artifactId: string;
    }[];
    // Exact bytes reserved before the object is stored. Same privateRef as an
    // image counts once. No artifact-table column: a new column would be a
    // migration.
    reservations?: {
      privateRef: string;
      byteLength: number;
      artifactId: string;
    }[];
  };
  pdfAnnotations?: PdfAnnotations;
  sourceWarnings?: readonly string[];
  textBatches?: TextBatchState;
  visualBatches?: VisualBatchState;
  visualPreparation?: {
    version: 1;
    uploadOperationId: string;
    state: "collecting" | "ready" | "unneeded";
    images: {
      page: number;
      sha256: string;
      byteLength: number;
      mediaType: "image/png" | "image/jpeg";
      privateRef: string;
      artifactId: string;
      stagedAt: string;
    }[];
  };
  questionRecovery?: {
    operationId: string;
    workingRevision: string;
    attempt: number;
    authorizationRevision?: string;
    runnerToken?: string;
  };
  failureDiagnostic?: {
    revision: string;
    reason: NonNullable<
      import("../../lib/intake/errors").IntakeError["failureReason"]
    >;
  };
  textParse?: {
    version: 1;
    originalSha256: string;
    totalPages: number;
    emptyPages?: number;
    originalVersion?: string;
  };
  emptyPageCount?: number;
  finalTextPages?: {
    total: number;
    missing: number[];
    engine: "embedded" | "tesseract-v1";
  };
  autoProcess?: AutomaticUploadIntent;
  status: IntakeStatus;
  ownerId: string;
  filename: string;
  original: OriginalRef;
  byteLength: number;
  derivedLargePdfVisual?: true;
  images?: {
    sha256: string;
    byteLength: number;
    mediaType: "image/png" | "image/jpeg";
  }[];
  uploadByteLength?: number;
  pages: readonly ParsedPage[];
  parsedRevision: string | null;
  draft: { revision: string; value: AiDraft } | null;
  draftCompletion?: {
    draftRevision: string;
    operationId: string;
    route: "/intake/draft" | "/materials/regenerate-questions";
    attempt: number;
  };
  touchedAt: string;
  uploadedAt: string;
  parseAttempts: number;
  workDeadline: string | null;
};
export type StoredVersion = {
  version: MaterialVersion;
  title: string;
  manifest: CleanManifest;
  initial: InitialQuestionSet | null;
};
export type StoredOriginal = {
  original: OriginalRef;
  intakeId: string;
  mediaType: string;
  revision: string;
};
export type StoredReceipt = UploadReceipt & { revokedAt: string | null };
export interface MaterialReadRepository {
  originalAvailable?(ownerId: string, originalId: string): Promise<boolean>;
  courses(
    ownerId?: string,
    courseIds?: readonly string[],
  ): Promise<readonly CourseIdentity[]>;
  version(id: string): Promise<StoredVersion | null>;
  original(id: string): Promise<StoredOriginal | null>;
  receipt(ownerId: string, versionId: string): Promise<StoredReceipt | null>;
}
