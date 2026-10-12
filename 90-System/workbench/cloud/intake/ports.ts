import type {
  AiDraft,
  IntakeStatus,
  OriginalRef,
  UploadReceipt,
  MaterialVersion,
  CleanManifest,
  CourseIdentity,
  InitialQuestionSet,
} from "../../lib/stage2-contracts";

export type ParsedPage = { page: number; text: string };
export type ParsedDocument = {
  mediaType: "application/pdf";
  pages: readonly ParsedPage[];
};
export interface DocumentParser {
  parse(bytes: Uint8Array, filename: string): Promise<ParsedDocument>;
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
  status: IntakeStatus;
  ownerId: string;
  filename: string;
  original: OriginalRef;
  byteLength: number;
  pages: readonly ParsedPage[];
  parsedRevision: string | null;
  draft: { revision: string; value: AiDraft } | null;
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
  courses(): Promise<readonly CourseIdentity[]>;
  version(id: string): Promise<StoredVersion | null>;
  original(id: string): Promise<StoredOriginal | null>;
  receipt(ownerId: string, versionId: string): Promise<StoredReceipt | null>;
}
