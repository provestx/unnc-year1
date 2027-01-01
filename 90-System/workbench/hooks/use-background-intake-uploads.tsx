"use client";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  createIntakeClient,
  IntakeClientError,
  type IntakeSession,
} from "../lib/intake/client";
import {
  preparePdfUploadOrOriginal,
  preparePdfUploadBatch,
} from "../lib/intake/pdf-upload";
import {
  hashLargeUploadFile,
  stageLargeUpload,
} from "../lib/intake/large-upload-client";
import { requireLargeUploadAvailability } from "../lib/intake/large-upload-availability";
import {
  MAX_NEW_UPLOAD_BYTES,
  MAX_EXISTING_UPLOAD_BYTES,
  requiresLargeUpload,
} from "../lib/intake/upload-limits";
import { uploadErrorMessage } from "../lib/intake/upload-error";
import {
  uuid,
  INTAKE_PARSE_TIMEOUT_MS,
  type ConfirmationReceipt,
  type IntakeStatus,
  type UploadQueueItem,
} from "../lib/stage2-contracts";
import { useFirstPracticePublisher } from "../app/account/first-practice-state";

type UploadPhase =
  "preparing" | "uploading" | "accepted" | "failed" | "unknown" | "interrupted";
export type BackgroundUploadEntry = {
  localId: string;
  operationId: string;
  filename: string;
  size: number;
  lastModified: number;
  sourceSha256?: string;
  originalOnly?: boolean;
  courseId: string;
  generateExercises: boolean;
  phase: UploadPhase;
  message: string;
  requestId?: string;
  intakeId?: string;
  hasFile: boolean;
  acknowledged?: boolean;
  outcomeUnconfirmed?: boolean;
  fileRejected?: boolean;
  continuationPending?: boolean;
  reviewBeforeArchive?: true;
};
type UploadInput = {
  file: File;
  courseId: string;
  generateExercises: boolean;
  reviewBeforeArchive?: true;
  prepared?: {
    images: File[];
    originalOnly: boolean;
    continuationPages?: number;
  };
};
type ConfirmationInput = {
  intakeId: string;
  filename?: string;
  run: () => Promise<ConfirmationReceipt>;
  read: () => Promise<IntakeStatus>;
  session?: IntakeSession;
  onConfirmed?: (receipt: ConfirmationReceipt) => void;
};
export type BackgroundConfirmationEntry = {
  intakeId: string;
  filename: string;
  phase: "saving" | "confirmed" | "unknown" | "failed";
  canRetry?: boolean;
  canRecover?: boolean;
  checking?: boolean;
  failureStatus?: number | null;
  failureCode?: string;
  expiredRetentionUntil?: string;
  message: string;
  session?: IntakeSession;
  receipt?: ConfirmationReceipt;
  status?: IntakeStatus;
};
type Snapshot = {
  trackedLocalId?: string | null;
  entries: BackgroundUploadEntry[];
  confirmations: BackgroundConfirmationEntry[];
};
type Publish = ReturnType<typeof useFirstPracticePublisher>;
const empty: Snapshot = { entries: [], confirmations: [] };

function selectedFile(input: UploadInput, allowExisting = false) {
  const { file, courseId, generateExercises } = input;
  if (
    !file.name ||
    file.name.length > 200 ||
    /[\x00-\x1f\x7f/\\]/.test(file.name) ||
    !/\.(pdf|pptx|docx|png|jpe?g)$/i.test(file.name)
  )
    throw new IntakeClientError("INVALID_INPUT", false, null, "filename");
  if (!file.size)
    throw new IntakeClientError("INVALID_INPUT", false, null, "empty");
  if (
    file.size >
    (allowExisting ? MAX_EXISTING_UPLOAD_BYTES : MAX_NEW_UPLOAD_BYTES)
  )
    throw new IntakeClientError("INVALID_INPUT", false, null, "file_size");
  if (
    !uuid.safeParse(courseId).success ||
    typeof generateExercises !== "boolean"
  )
    throw new IntakeClientError("INVALID_INPUT", false, null, "course");
}
function errorMessage(failure: unknown, resultUnconfirmed: boolean) {
  if (resultUnconfirmed) {
    if (
      failure instanceof IntakeClientError &&
      (failure.code === "FORBIDDEN" || failure.uploadResource)
    )
      return (
        uploadErrorMessage(failure, true) ??
        "上次上传结果仍未确认，请保留此记录并重试同一次上传。"
      );
    if (
      failure instanceof IntakeClientError &&
      failure.code === "IDEMPOTENCY_CONFLICT"
    )
      return "这次上传与已有记录不一致。请先查看处理队列，核对原文件。";
    return "上次上传结果仍未确认，请保留此记录并重试同一次上传。";
  }
  if (failure instanceof IntakeClientError) {
    if (failure.code === "IDEMPOTENCY_CONFLICT")
      return "这次上传与已有记录不一致。请先查看处理队列，核对原文件。";
    if (failure.uploadIssue)
      return (
        uploadErrorMessage(failure, resultUnconfirmed) ??
        "文件准备未完成，请重新选择文件。"
      );
    if (failure.code === "PDF_PASSWORD_REQUIRED")
      return "PDF 需要密码，请解锁文件后重新选择。";
    if (failure.code === "FORBIDDEN" || failure.code === "AUTH_REQUIRED")
      return "当前账号暂不能上传，请重新登录后重试。";
    if (failure.uploadResource?.reason === "ACTIVE_INTAKES")
      return "待处理资料较多，请先完成或移除队列中的资料。";
    if (failure.uploadResource?.reason === "DAILY_UPLOAD_BYTES")
      return "今日上传暂受限制，请稍后重试。";
    if (failure.code === "UNSAFE_OUTPUT")
      return uploadErrorMessage(failure, false) ?? "文件校验未通过。";
    if (failure.status === 415)
      return "文件格式未被接收，请重新选择支持的文件。";
    if (failure.status === 413)
      return "文件未被接收，请检查文件大小与图片像素。";
    return "文件未被接收，可以重试或重新选择文件。";
  }
  return "文件准备未完成，可以重试。";
}

function stored(accountId: string): Snapshot {
  if (typeof window === "undefined") return empty;
  try {
    const value = JSON.parse(
      sessionStorage.getItem(`background-intake:${accountId}`) ?? "{}",
    );
    const entries: BackgroundUploadEntry[] = Array.isArray(value.entries)
      ? value.entries
          .filter(
            (e: BackgroundUploadEntry) =>
              /^local:[0-9a-f-]{36}$/.test(e.localId) &&
              uuid.safeParse(e.operationId).success &&
              uuid.safeParse(e.courseId).success &&
              typeof e.filename === "string" &&
              e.filename.length <= 200 &&
              Number.isSafeInteger(e.size) &&
              e.size > 0 &&
              typeof e.generateExercises === "boolean" &&
              (!e.intakeId || uuid.safeParse(e.intakeId).success),
          )
          .map((e: BackgroundUploadEntry) => {
            // A rejected format cannot be retried under this operation. No
            // later dispatch can replace this terminal rejection.
            if (e.fileRejected === true && !e.intakeId && e.phase === "failed" &&
              e.outcomeUnconfirmed === false)
              return { ...e, hasFile: false, acknowledged: false,
                message: "文件格式未被接收，请重新选择支持的文件。" };
            // Optional storage may retain any earlier snapshot after a quota error.
            // Even failed/false cannot prove a later retry was never dispatched.
            // Only a stored server intake id confirms this upload's handoff.
            return {
              ...e,
              fileRejected: false,
              hasFile: false,
              continuationPending:
                Boolean(e.continuationPending) && e.generateExercises !== false,
              acknowledged:
                Boolean(e.intakeId) &&
                !(
                  Boolean(e.continuationPending) &&
                  e.generateExercises !== false
                ) &&
                e.acknowledged === true,
              outcomeUnconfirmed:
                !e.intakeId &&
                e.phase !== "preparing" &&
                !(e.phase === "interrupted" && e.outcomeUnconfirmed === false),
              phase:
                e.intakeId &&
                !(
                  Boolean(e.continuationPending) &&
                  e.generateExercises !== false
                )
                  ? "accepted"
                  : "interrupted",
              message:
                e.intakeId &&
                e.continuationPending &&
                e.generateExercises !== false
                  ? "原件已接收，还有页面待处理；请重新选择同一原件继续。"
                  : e.intakeId
                    ? e.generateExercises === false
                      ? "原件已接收。有文字层的文件会提取文字；扫描件需要之后补识别，本次未调用识别模型。"
                      : "上传成功，可在处理队列查看进度。"
                    : e.phase === "preparing" ||
                        (e.phase === "interrupted" &&
                          e.outcomeUnconfirmed === false)
                      ? "上传已中断，请重新选择原文件继续。"
                      : "上次上传结果仍未确认。请选择原文件，继续核对这次上传。",
            };
          })
          // Retain every unresolved handoff; old server-acknowledged entries
          // are expendable once they leave the recent local history.
          .filter(
            (
              e: BackgroundUploadEntry,
              index: number,
              all: BackgroundUploadEntry[],
            ) =>
              e.intakeId
                ? !e.acknowledged || index >= all.length - 100
                : !e.acknowledged,
          )
      : [];
    const confirmations: BackgroundConfirmationEntry[] = Array.isArray(
      value.confirmations,
    )
      ? value.confirmations
          .slice(0, 100)
          .filter(
            (e: BackgroundConfirmationEntry) =>
              uuid.safeParse(e.intakeId).success &&
              typeof e.filename === "string",
          )
          .map((e: BackgroundConfirmationEntry) => ({
            intakeId: e.intakeId,
            filename: e.filename,
            phase:
              e.phase === "confirmed"
                ? "confirmed"
                : e.phase === "failed"
                  ? "failed"
                  : "unknown",
            canRetry:
              e.phase === "failed" &&
              !(
                e.failureCode === "RECLAIMED" &&
                typeof e.expiredRetentionUntil === "string" &&
                Number.isFinite(Date.parse(e.expiredRetentionUntil))
              ),
            ...(e.phase === "failed" &&
            e.failureCode === "RECLAIMED" &&
            typeof e.expiredRetentionUntil === "string" &&
            Number.isFinite(Date.parse(e.expiredRetentionUntil))
              ? {
                  failureCode: "RECLAIMED",
                  expiredRetentionUntil: e.expiredRetentionUntil,
                }
              : {}),
            message:
              e.phase === "confirmed"
                ? "本次保存已确认。"
                : e.phase === "failed" &&
                    e.failureCode === "RECLAIMED" &&
                    typeof e.expiredRetentionUntil === "string" &&
                    Number.isFinite(Date.parse(e.expiredRetentionUntil))
                  ? "暂存已结束，无法保存；原件可能已回收。"
                  : e.phase === "failed"
                    ? "上次保存未完成，可以打开资料修改后再保存。"
                    : "保存结果尚未确认。请打开这份资料查看。",
          }))
      : [];
    return {
      entries,
      confirmations,
      trackedLocalId:
        value.trackedLocalId === null
          ? null
          : entries.some((e) => e.localId === value.trackedLocalId)
            ? value.trackedLocalId
            : (entries.at(-1)?.localId ?? null),
    };
  } catch {
    return empty;
  }
}

// One owner above routed forms. File bytes and draft/session objects stay only
// in this tab's memory; persisted metadata never claims a request survived reload.
class BackgroundIntakeStore {
  private snapshot: Snapshot;
  private listeners = new Set<() => void>();
  private files = new Map<string, File>();
  private prepared = new Map<string, NonNullable<UploadInput["prepared"]>>();
  private running = new Set<string>();
  private waiting = new Set<string>();
  private resumeFlags = new Map<string, boolean>();

  private confirmationReads = new Map<string, () => Promise<IntakeStatus>>();
  private checkingConfirmations = new Map<string, symbol>();
  private confirmationAttempts = new Map<string, ConfirmationInput>();
  private confirmationVersions = new Map<string, number>();
  private generation = 0;
  private holds = 0;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private trackedLocalId: string | null = null;
  private scope: AbortController | null = null;
  continuationWaitMs = 1000;
  collectingStallMs = INTAKE_PARSE_TIMEOUT_MS;
  now = () => Date.now();
  constructor(
    private accountId: string,
    private csrfToken: string,
    private publish: Publish,
  ) {
    this.snapshot = stored(accountId);
    this.trackedLocalId =
      this.snapshot.trackedLocalId !== undefined
        ? this.snapshot.trackedLocalId
        : (this.snapshot.entries.at(-1)?.localId ?? null);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  getServerSnapshot = () => empty;
  private put(snapshot: Snapshot) {
    this.snapshot = snapshot;
    try {
      sessionStorage.setItem(
        `background-intake:${this.accountId}`,
        JSON.stringify({
          trackedLocalId: this.trackedLocalId,
          entries: snapshot.entries.map((entry) => ({
            ...entry,
            hasFile: false,
          })),
          confirmations: snapshot.confirmations.map(
            ({
              intakeId,
              filename,
              phase,
              failureCode,
              expiredRetentionUntil,
            }) => ({
              intakeId,
              filename,
              phase,
              ...(phase === "failed" &&
              failureCode === "RECLAIMED" &&
              expiredRetentionUntil
                ? { failureCode, expiredRetentionUntil }
                : {}),
            }),
          ),
        }),
      );
    } catch {
      /* In-memory operation continues when storage is unavailable. */
    }
    for (const listener of this.listeners) listener();
  }
  activate() {
    if (this.scope && !this.scope.signal.aborted) return;
    this.scope = new AbortController();
    ++this.generation;
    const latest = this.trackedLocalId
      ? this.get(this.trackedLocalId)
      : undefined;
    if (latest)
      this.publish(this.accountId, "uploadTransfer", {
        localId: latest.localId,
        courseId: latest.courseId,
        state: latest.intakeId ? "accepted" : latest.fileRejected ? "rejected" : "failed",
        ...(latest.intakeId ? { intakeId: latest.intakeId } : {}),
      });
  }
  retain() {
    this.holds += 1;
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    this.activate();
  }
  release() {
    this.holds = Math.max(0, this.holds - 1);
    if (this.holds > 0) return;
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      if (this.holds === 0) this.deactivate();
    }, 0);
  }
  deactivate() {
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    this.holds = 0;
    this.scope?.abort();
    this.scope = null;
    ++this.generation;
    this.running.clear();
    this.waiting.clear();
    this.resumeFlags.clear();

    this.checkingConfirmations.clear();
    this.confirmationReads.clear();
    this.confirmationAttempts.clear();
    this.confirmationVersions.clear();
    this.files.clear();
    this.prepared.clear();
    const latest = this.trackedLocalId
      ? this.get(this.trackedLocalId)
      : undefined;
    if (latest && ["preparing", "uploading"].includes(latest.phase))
      this.publish(this.accountId, "uploadTransfer", {
        localId: latest.localId,
        courseId: latest.courseId,
        state: "failed",
      });
    this.put({
      entries: this.snapshot.entries.map((e) => {
        if (!["preparing", "uploading"].includes(e.phase))
          return { ...e, hasFile: false };
        const dispatched =
          e.phase === "uploading" || e.outcomeUnconfirmed === true;
        return {
          ...e,
          phase: "interrupted",
          hasFile: false,
          outcomeUnconfirmed: dispatched,
          message: dispatched
            ? "上传已中断，上次上传结果仍未确认。"
            : "上传准备已中断，文件尚未发送。",
        };
      }),
      confirmations: this.snapshot.confirmations.map((e) =>
        e.phase === "saving"
          ? {
              ...e,
              phase: "unknown",
              canRecover: false,
              checking: false,
              session: undefined,
              message: "保存结果尚未确认。",
            }
          : { ...e, canRecover: false, checking: false },
      ),
    });
  }
  private current(epoch: number) {
    return (
      this.generation === epoch &&
      this.scope !== null &&
      !this.scope.signal.aborted
    );
  }
  private update(localId: string, patch: Partial<BackgroundUploadEntry>) {
    this.put({
      ...this.snapshot,
      entries: this.snapshot.entries.map((e) =>
        e.localId === localId ? { ...e, ...patch } : e,
      ),
    });
  }
  get = (id: string) => this.snapshot.entries.find((e) => e.localId === id);
  start = (input: UploadInput) => {
    selectedFile(input);
    if (!this.scope) throw new IntakeClientError("AUTH_REQUIRED");
    const existing = this.snapshot.entries.find(
      (e) =>
        this.files.get(e.localId) === input.file &&
        e.courseId === input.courseId &&
        e.generateExercises === input.generateExercises &&
        Boolean(e.reviewBeforeArchive) === Boolean(input.reviewBeforeArchive),
    );
    if (existing) return existing.localId;
    const leftovers = this.snapshot.entries.filter(
      (entry) => !entry.intakeId && !this.files.has(entry.localId),
    );
    if (leftovers.length)
      this.put({
        ...this.snapshot,
        entries: this.snapshot.entries.filter(
          (entry) => !leftovers.some((item) => item.localId === entry.localId),
        ),
      });
    const localId = `local:${crypto.randomUUID()}`;
    const entry: BackgroundUploadEntry = {
      localId,
      operationId: crypto.randomUUID(),
      filename: input.file.name,
      size: input.file.size,
      lastModified: input.file.lastModified,
      courseId: input.courseId,
      generateExercises: input.generateExercises,
      ...(input.reviewBeforeArchive
        ? { reviewBeforeArchive: true as const }
        : {}),
      phase: "preparing",
      message: "正在准备文件…",
      hasFile: true,
      outcomeUnconfirmed: false,
    };
    this.files.set(localId, input.file);
    if (input.prepared) this.prepared.set(localId, input.prepared);
    this.trackedLocalId = localId;
    this.put({ ...this.snapshot, entries: [...this.snapshot.entries, entry] });
    this.publish(this.accountId, "uploadTransfer", {
      localId,
      courseId: entry.courseId,
      state: "uploading",
    });
    void this.send(localId);
    return localId;
  };
  // Let a small file pass a slow transfer, but never run two PDF renderers
  // or multipart uploads together on a phone.
  private canStart(file: File) {
    if (this.running.size >= 2) return false;
    const heavy = (value: File) =>
      requiresLargeUpload(value) || /\.pdf$/i.test(value.name);
    if (!heavy(file)) return true;
    for (const id of this.running) {
      const active = this.files.get(id);
      if (active && heavy(active)) return false;
    }
    return true;
  }
  private pump() {
    if (!this.scope) return;
    for (const entry of this.snapshot.entries) {
      if (this.running.size >= 2) break;
      const id = entry.localId;
      if (!this.waiting.has(id)) continue;
      const file = this.files.get(id);
      if (file && this.canStart(file))
        void this.send(id, this.resumeFlags.get(id) === true);
    }
  }
  private async send(localId: string, restartRestored = false) {
    if (this.running.has(localId) || !this.scope) return;
    const file = this.files.get(localId),
      entry = this.get(localId);
    if (!file || !entry || (entry.intakeId && !entry.continuationPending))
      return;
    if (!this.canStart(file)) {
      this.waiting.add(localId);
      this.resumeFlags.set(localId, restartRestored);
      this.update(localId, {
        phase: "preparing",
        hasFile: true,
        message: "正在排队，稍后会自动上传。",
      });
      return;
    }
    this.waiting.delete(localId);
    this.resumeFlags.delete(localId);
    this.running.add(localId);
    const epoch = this.generation,
      signal = this.scope.signal;
    let sent = false;
    this.update(localId, {
      phase: "preparing",
      message: "正在准备文件…",
      hasFile: true,
    });
    if (this.trackedLocalId === localId)
      this.publish(this.accountId, "uploadTransfer", {
        localId,
        courseId: entry.courseId,
        state: "uploading",
      });
    try {
      if (!entry.intakeId && requiresLargeUpload(file))
        await requireLargeUploadAvailability(file, this.accountId, signal);
      const hash = await hashLargeUploadFile(file, signal);
      if (!this.current(epoch)) return;
      if (entry.sourceSha256 && entry.sourceSha256 !== hash) {
        this.update(localId, {
          phase: "interrupted",
          hasFile: false,
          message: "所选文件内容与原文件不一致，请重新选择原文件。",
        });
        this.files.delete(localId);
        return;
      }
      this.update(localId, { sourceSha256: hash });
      const client = createIntakeClient({
        accountId: this.accountId,
        csrfToken: this.csrfToken,
        fetch: (url, init) => {
          if (String(url).endsWith("/intake/upload")) {
            if (this.current(epoch))
              this.update(localId, { outcomeUnconfirmed: true });
            sent = true;
          }
          return fetch(url, {
            ...init,
            signal: AbortSignal.any([
              signal,
              ...(init?.signal ? [init.signal] : []),
            ]),
          });
        },
      });
      let intakeId = entry.intakeId;
      let originalOnly =
        entry.originalOnly === true || entry.generateExercises === false;
      let continuationPending =
        entry.continuationPending === true && entry.generateExercises !== false;
      if (!intakeId) {
        if (requiresLargeUpload(file)) {
          this.update(localId, {
            originalOnly: true,
            phase: "uploading",
            message: "正在上传…",
            outcomeUnconfirmed: true,
          });
          sent = true;
          const progress = await stageLargeUpload(file, {
            operationId: entry.operationId,
            courseId: entry.courseId,
            generateExercises: entry.generateExercises,
            reviewBeforeArchive: Boolean(entry.reviewBeforeArchive),
            csrfToken: this.csrfToken,
            signal,
            restartRestored,
            resumeUncertain: restartRestored,
            resumeExisting: file.size > MAX_NEW_UPLOAD_BYTES,
            onProgress: (progress) => {
              if (!this.current(epoch)) return;
              const percent = Math.min(
                100,
                Math.round(
                  (progress.completedParts / progress.totalParts) * 100,
                ),
              );
              this.update(localId, {
                phase: "uploading",
                message:
                  progress.completedParts >= progress.totalParts
                    ? "文件已传完，正在核对内容…"
                    : `已上传 ${percent}%。切换页面不会取消，刷新后选择原文件继续。`,
              });
            },
          });
          if (progress.restartRequired) {
            if (!this.current(epoch)) return;
            this.update(localId, {
              phase: "interrupted",
              outcomeUnconfirmed: false,
              message: "上次上传已中断。点击重试会从头上传这份文件。",
            });
            return;
          }
          if (progress.state !== "verified" && progress.state !== "published") {
            if (!this.current(epoch)) return;
            const kept =
              progress.completedParts > 0 && progress.state !== "failed";
            this.update(localId, {
              phase: progress.state === "failed" ? "failed" : "unknown",
              outcomeUnconfirmed: progress.state !== "failed",
              message:
                progress.state === "failed"
                  ? "文件校验未通过。请重新选择文件后再上传。"
                  : kept
                    ? `已确认 ${Math.floor((100 * progress.completedParts) / progress.totalParts)}%。点击重试会先核对进度，再继续。`
                    : "上传结果待确认。点击重试会先核对进度。",
            });
            return;
          }
          const status = await client.publishLarge(entry.operationId);
          intakeId = status.intakeId;
          originalOnly = true;
          if (!this.current(epoch)) return;
          this.update(localId, {
            intakeId,
            outcomeUnconfirmed: false,
            phase: "accepted",
            message: "上传成功，可在处理队列查看进度。",
          });
        } else {
          const prepared =
            this.prepared.get(localId) ??
            (await preparePdfUploadOrOriginal(file, originalOnly));
          if (!this.current(epoch)) return;
          if (
            prepared.originalOnly &&
            entry.outcomeUnconfirmed &&
            entry.originalOnly === false
          )
            throw new IntakeClientError(
              "UNAVAILABLE",
              true,
              null,
              "pdf_preparation",
            );
          if (entry.continuationPending && !prepared.continuationPages)
            throw new IntakeClientError(
              "UNAVAILABLE",
              true,
              null,
              "pdf_preparation",
            );
          originalOnly = prepared.originalOnly;
          continuationPending =
            Boolean(prepared.continuationPages) &&
            !originalOnly &&
            entry.generateExercises !== false;
          // Freeze the review choice before the first request so an uncertain
          // retry keeps the same operation hash, including older attempts.
          const requireReview =
            Boolean(entry.reviewBeforeArchive) ||
            (!entry.outcomeUnconfirmed &&
              entry.generateExercises!==false && originalOnly &&
              /\.pdf$/i.test(file.name));
          this.update(localId, {
            originalOnly,
            continuationPending,
            ...(requireReview ? { reviewBeforeArchive: true as const } : {}),
            phase: "uploading",
            message: "正在上传…",
          });
          const status = await client.upload({
            operationId: entry.operationId,
            file,
            images: prepared.images,
            autoProcess: {
              courseId: entry.courseId,
              generateExercises: entry.generateExercises,
              ...(requireReview ? { reviewBeforeArchive: true as const } : {}),
            },
            ...(continuationPending
              ? { visualContinuation: true as const }
              : {}),
          });
          intakeId = status.intakeId;
          this.prepared.delete(localId);
          if (!this.current(epoch)) return;
          this.update(localId, {
            intakeId,
            outcomeUnconfirmed: false,
            continuationPending,
            phase: continuationPending ? "uploading" : "accepted",
            message: continuationPending
              ? "原件已接收，正在继续处理扫描页…"
              : "上传成功，可在处理队列查看进度。",
          });
        }
      }
      if (continuationPending) {
        await this.continueVisualPages(
          client,
          file,
          intakeId,
          hash,
          localId,
          epoch,
          signal,
        );
        if (!this.current(epoch)) return;
        this.update(localId, { continuationPending: false });
      }
      const status = { intakeId };
      if (!this.current(epoch)) return;
      this.update(localId, {
        phase: "accepted",
        outcomeUnconfirmed: false,
        intakeId: status.intakeId,
        ...(restartRestored ? { acknowledged: true } : {}),
        message:
          originalOnly && entry.generateExercises === false
            ? /\.(?:png|jpe?g)$/i.test(file.name)
              ? "图片原件已接收，服务器将生成识别预览，请对照原件。"
              : "原件已接收。有文字层的文件会提取文字；扫描件需要之后补识别，本次未调用识别模型。"
            : originalOnly && /\.(?:png|jpe?g)$/i.test(file.name)
              ? "图片原件已接收，服务器将生成识别预览，请对照原件。"
              : "上传成功，可在处理队列查看进度。",
      });
      this.publishUploadReceived(entry, status.intakeId);
    } catch (failure) {
      const currentEntry = this.get(localId);
      const continuationPending = Boolean(
        currentEntry?.intakeId && currentEntry.continuationPending,
      );
      if (!this.current(epoch)) {
        if (continuationPending)
          this.update(localId, {
            phase: "interrupted",
            message: "原件已接收，还有页面待处理。请重试以继续处理。",
          });
        return;
      }
      const uncertain =
        !continuationPending &&
        (entry.outcomeUnconfirmed === true ||
          (sent &&
            (!(failure instanceof IntakeClientError) ||
              failure.status === null ||
              failure.status >= 500)));
      const fileRejected = !uncertain && !continuationPending &&
        failure instanceof IntakeClientError && failure.status === 415;
      this.update(localId, {
        fileRejected,
        phase: continuationPending
          ? "interrupted"
          : uncertain
            ? "unknown"
            : "failed",
        outcomeUnconfirmed: uncertain,
        message: continuationPending
          ? "原件已接收，还有页面待处理。请重试以继续处理。"
          : errorMessage(failure, uncertain),
        requestId:
          failure instanceof IntakeClientError ? failure.requestId : undefined,
      });
      if (this.trackedLocalId === localId)
        this.publish(this.accountId, "uploadTransfer", {
          localId,
          courseId: entry.courseId,
          state: fileRejected ? "rejected" : "failed",
        });
    } finally {
      if (this.current(epoch)) {
        this.running.delete(localId);
        this.pump();
      }
    }
  }
  private async continueVisualPages(
    client: ReturnType<typeof createIntakeClient>,
    file: File,
    intakeId: string,
    originalSha256: string,
    localId: string,
    epoch: number,
    signal: AbortSignal,
  ) {
    let uploadOperationId = "";
    const stableId = async (label: string) => {
      const digest = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(
              `visual-continuation:${uploadOperationId}:${label}`,
            ),
          ),
        ),
        (value) => value.toString(16).padStart(2, "0"),
      ).join("");
      return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
    };
    let lastSignature = "";
    let lastProgressAt = this.now();
    const stalled = (progress: { workDeadline?: string }) => {
      const now = this.now();
      const observedUntil = lastProgressAt + this.collectingStallMs;
      const deadline = progress.workDeadline
        ? Date.parse(progress.workDeadline)
        : Number.NaN;
      const legalUntil = Number.isFinite(deadline)
        ? Math.min(deadline, observedUntil)
        : observedUntil;
      return now >= legalUntil;
    };
    const wait = () =>
      new Promise<void>((resolve) =>
        setTimeout(resolve, this.continuationWaitMs),
      );
    while (true) {
      if (signal.aborted || !this.current(epoch))
        throw new IntakeClientError("NETWORK_ERROR", true);
      const progress = await client.visualProgress(intakeId);
      if (progress.originalSha256 !== originalSha256)
        throw new IntakeClientError("SOURCE_UNAVAILABLE");
      uploadOperationId = progress.uploadOperationId;
      if (progress.state === "ready" || progress.state === "unneeded") return;
      if (progress.state === "failed") {
        if (
          progress.totalPages !== null &&
          progress.stagedThrough === progress.totalPages
        )
          return;
        throw new IntakeClientError("UNAVAILABLE", true);
      }
      const signature = [
        progress.state,
        progress.revision,
        progress.stagedThrough,
        progress.parsedPages ?? "",
        progress.totalPages ?? "",
      ].join(":");
      if (signature !== lastSignature) {
        lastSignature = signature;
        lastProgressAt = this.now();
      } else if (stalled(progress))
        throw new IntakeClientError("UNAVAILABLE", true);
      if (progress.state === "staged" || progress.state === "parsing") {
        if (progress.state === "staged") {
          try {
            await client.draft({
              contractVersion: "unnc-stage2-v1",
              operationId: await stableId("parse"),
              intakeId,
              expectedRevision: progress.revision,
            });
          } catch (error) {
            if (
              !(error instanceof IntakeClientError) ||
              !["REVISION_CONFLICT", "UNAVAILABLE", "NETWORK_ERROR"].includes(
                error.code,
              )
            )
              throw error;
          }
        }
        await wait();
        continue;
      }
      if (progress.state !== "collecting")
        throw new IntakeClientError("INVALID_RESPONSE", true);
      if (!progress.totalPages || progress.stagedThrough >= progress.totalPages)
        throw new IntakeClientError("INVALID_RESPONSE", true);
      const firstPage = progress.stagedThrough + 1;
      this.update(localId, {
        message: `正在从第 ${firstPage} 页继续处理…`,
      });
      const images = await preparePdfUploadBatch(file, firstPage);
      if (images.length !== Math.min(8, progress.totalPages - firstPage + 1))
        throw new IntakeClientError("INVALID_RESPONSE", true);
      try {
        await client.stageVisualContinuation({
          operationId: await stableId(`pages:${firstPage}`),
          intakeId,
          expectedRevision: progress.revision,
          firstPage,
          images,
        });
      } catch (error) {
        const checked = await client.visualProgress(intakeId);
        if (checked.originalSha256 !== originalSha256) throw error;
        if (checked.stagedThrough >= firstPage + images.length - 1) continue;
        if (
          error instanceof IntakeClientError &&
          ["REVISION_CONFLICT", "UNAVAILABLE", "NETWORK_ERROR"].includes(
            error.code,
          )
        ) {
          const checkedSignature = [
            checked.state,
            checked.revision,
            checked.stagedThrough,
            checked.parsedPages ?? "",
            checked.totalPages ?? "",
          ].join(":");
          if (checkedSignature !== lastSignature) {
            lastSignature = checkedSignature;
            lastProgressAt = this.now();
          } else if (stalled(checked))
            throw new IntakeClientError("UNAVAILABLE", true);
          await wait();
          continue;
        }
        throw error;
      }
    }
  }
  retry = (localId: string, file?: File) => {
    const entry = this.get(localId);
    if (
      !entry ||
      entry.fileRejected ||
      (entry.intakeId && !entry.continuationPending) ||
      this.running.has(localId)
    )
      return;
    if (file) {
      if (
        file.name !== entry.filename ||
        file.size !== entry.size ||
        (!entry.sourceSha256 && file.lastModified !== entry.lastModified)
      )
        throw new IntakeClientError("INVALID_INPUT");
      selectedFile(
        {
          file,
          courseId: entry.courseId,
          generateExercises: entry.generateExercises,
        },
        true,
      );
      this.files.set(localId, file);
      this.update(localId, { hasFile: true });
    }
    if (!this.files.has(localId)) return;
    this.trackedLocalId = localId;
    void this.send(localId, true);
  };
  continueQueuedVisual = (
    item: {
      intakeId: string;
      filename: string;
      courseId: string;
      generateExercises: boolean;
    },
    file: File,
  ): Promise<void> => {
    try {
      if (file.name !== item.filename)
        return Promise.reject(new IntakeClientError("INVALID_INPUT"));
      selectedFile(
        {
          file,
          courseId: item.courseId,
          generateExercises: item.generateExercises,
        },
        true,
      );
      return this.bindQueuedVisual(item, file);
    } catch (error) {
      return Promise.reject(error);
    }
  };
  private async bindQueuedVisual(
    item: {
      intakeId: string;
      filename: string;
      courseId: string;
      generateExercises: boolean;
    },
    file: File,
  ) {
    if (!this.scope) return;
    const hash = await hashLargeUploadFile(file, this.scope.signal);
    const progress = await createIntakeClient({
      accountId: this.accountId,
      csrfToken: this.csrfToken,
    }).visualProgress(item.intakeId);
    if (
      progress.intakeId !== item.intakeId ||
      progress.originalSha256 !== hash ||
      progress.state !== "collecting" ||
      !progress.totalPages ||
      progress.stagedThrough < 8 ||
      progress.stagedThrough >= progress.totalPages
    )
      throw new IntakeClientError("SOURCE_UNAVAILABLE");
    const existing =
      this.snapshot.entries.find((entry) => entry.intakeId === item.intakeId) ??
      this.snapshot.entries.find(
        (entry) =>
          !entry.intakeId &&
          (entry.sourceSha256 === hash ||
            (entry.filename === item.filename && entry.size === file.size)),
      );
    const localId = existing?.localId ?? `local:${crypto.randomUUID()}`;
    const operationId = existing?.operationId ?? progress.uploadOperationId;
    this.files.set(localId, file);
    if (existing)
      this.update(localId, {
        intakeId: item.intakeId,
        sourceSha256: hash,
        continuationPending: true,
        hasFile: true,
        phase: "uploading",
        outcomeUnconfirmed: false,
        message: "原件已核对，正在继续处理扫描页…",
      });
    else
      this.put({
        ...this.snapshot,
        entries: [
          ...this.snapshot.entries,
          {
            localId,
            operationId,
            filename: item.filename,
            size: file.size,
            lastModified: file.lastModified,
            sourceSha256: hash,
            courseId: item.courseId,
            generateExercises: item.generateExercises,
            intakeId: item.intakeId,
            continuationPending: true,
            hasFile: true,
            phase: "uploading",
            message: "原件已核对，正在继续处理扫描页…",
            outcomeUnconfirmed: false,
          },
        ],
      });
    this.trackedLocalId = localId;
    void this.send(localId, true);
  }
  releaseQueuedVisual = (
    item: {
      intakeId: string;
      filename: string;
      courseId: string;
      generateExercises: boolean;
    },
    file: File,
  ): Promise<void> => {
    try {
      if (file.name !== item.filename)
        return Promise.reject(new IntakeClientError("INVALID_INPUT"));
      selectedFile(
        {
          file,
          courseId: item.courseId,
          generateExercises: item.generateExercises,
        },
        true,
      );
      return this.confirmQueuedVisualUnneeded(item, file);
    } catch (error) {
      return Promise.reject(error);
    }
  };
  private async confirmQueuedVisualUnneeded(
    item: {
      intakeId: string;
      filename: string;
      courseId: string;
      generateExercises: boolean;
    },
    file: File,
  ) {
    if (!this.scope) return;
    const hash = await hashLargeUploadFile(file, this.scope.signal);
    const client = createIntakeClient({
      accountId: this.accountId,
      csrfToken: this.csrfToken,
    });
    const progress = await client.visualProgress(item.intakeId);
    if (
      progress.intakeId !== item.intakeId ||
      progress.originalSha256 !== hash ||
      progress.state !== "collecting" ||
      !progress.totalPages ||
      progress.stagedThrough < 8 ||
      progress.stagedThrough >= progress.totalPages
    )
      throw new IntakeClientError("SOURCE_UNAVAILABLE");
    try {
      await client.reclassifyVisual({
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: item.intakeId,
        expectedRevision: progress.revision,
        originalSha256: hash,
      });
    } catch (error) {
      if (
        !(error instanceof IntakeClientError) ||
        error.code !== "REVISION_CONFLICT"
      )
        throw error;
      if (error.reason === "state-changed") throw error;
      try {
        const latest = await client.visualProgress(item.intakeId);
        if (
          latest.state === "collecting" &&
          latest.revision === progress.revision &&
          latest.intakeId === item.intakeId &&
          latest.stagedThrough === progress.stagedThrough &&
          latest.originalSha256 === hash &&
          !latest.workDeadline
        )
          throw error;
      } catch (inner) {
        if (inner === error) throw error;
      }
      throw new IntakeClientError(
        "REVISION_CONFLICT",
        false,
        409,
        undefined,
        error.requestId,
        undefined,
        "state-changed",
      );
    }
  }
  private publishUploadReceived(
    { localId, courseId }: BackgroundUploadEntry,
    intakeId: string,
  ) {
    if (this.trackedLocalId === localId) {
      this.publish(this.accountId, "upload", { intakeId, courseId });
      this.publish(this.accountId, "uploadTransfer", {
        localId,
        courseId,
        state: "accepted",
        intakeId,
      });
    }
    window.dispatchEvent(
      new CustomEvent("workbench-background-upload-received", {
        detail: { accountId: this.accountId, intakeId, courseId, localId },
      }),
    );
  }
  acknowledge = (
    intakeIds: readonly string[],
    items: readonly UploadQueueItem[] = [],
  ) => {
    const received = new Set(intakeIds);
    const recovered: Array<[BackgroundUploadEntry, string]> = [];
    const entries = this.snapshot.entries.map((entry) => {
      if (entry.acknowledged || entry.continuationPending) return entry;
      if (entry.intakeId)
        return entry.phase === "accepted" && received.has(entry.intakeId)
          ? { ...entry, acknowledged: true }
          : entry;
      // A lost response leaves no intake ID in this tab. Neither a filename
      // nor an older server's uncorrelated queue row proves receipt.
      if (
        !entry.outcomeUnconfirmed ||
        (entry.phase !== "unknown" && entry.phase !== "interrupted")
      )
        return entry;
      const match = items.find(
        (item) =>
          item.uploadReceipt?.accountId === this.accountId &&
          item.uploadReceipt.operationId === entry.operationId &&
          item.courseId === entry.courseId &&
          item.generateExercises === entry.generateExercises,
      );
      if (!match) return entry;
      this.prepared.delete(entry.localId);
      recovered.push([entry, match.intakeId]);
      return {
        ...entry,
        intakeId: match.intakeId,
        phase: "accepted" as const,
        outcomeUnconfirmed: false,
        acknowledged: true,
        message: "上传成功，可在处理队列查看进度。",
      };
    });
    if (entries.every((entry, i) => entry === this.snapshot.entries[i])) return;
    // A server-observed transfer stays observed when a later queue window omits it.
    // Retain the local target mapping; acknowledgment never cancels server work.
    this.put({ ...this.snapshot, entries });
    for (const [entry, intakeId] of recovered)
      this.publishUploadReceived(entry, intakeId);
  };
  remove = (localId: string) => {
    if (this.running.has(localId)) return;
    this.waiting.delete(localId);
    this.resumeFlags.delete(localId);
    this.files.delete(localId);
    this.prepared.delete(localId);
    if (this.trackedLocalId === localId) {
      this.trackedLocalId = null;
      this.publish(this.accountId, "uploadTransfer", undefined);
    }
    this.put({
      ...this.snapshot,
      entries: this.snapshot.entries.filter((e) => e.localId !== localId),
    });
    window.dispatchEvent(
      new CustomEvent("workbench-background-upload-removed", {
        detail: { accountId: this.accountId, localId },
      }),
    );
  };
  getConfirmation = (intakeId: string) =>
    this.snapshot.confirmations.find((e) => e.intakeId === intakeId);
  startConfirmation = (input: ConfirmationInput) => this.runConfirmation(input);

  retryConfirmation = (intakeId: string) => {
    const entry = this.getConfirmation(intakeId);
    const input = this.confirmationAttempts.get(intakeId);
    if (
      !entry ||
      entry.phase !== "unknown" ||
      !entry.canRecover ||
      !input?.session ||
      entry.session !== input.session ||
      !input.session.pendingConfirmation ||
      input.session.hasConflict
    )
      return;
    // Only this explicit action replays the retained session's original operation.
    // Reads, remounts, and reloads never create or redispatch a confirmation.
    this.runConfirmation(input, true);
  };

  private runConfirmation(input: ConfirmationInput, recovering = false) {
    const existing = this.getConfirmation(input.intakeId);
    if (existing && existing.phase !== "failed" && !recovering)
      return input.intakeId;
    if (!this.scope || !uuid.safeParse(input.intakeId).success)
      throw new IntakeClientError("AUTH_REQUIRED");
    const epoch = this.generation;
    const version = (this.confirmationVersions.get(input.intakeId) ?? 0) + 1;
    this.confirmationVersions.set(input.intakeId, version);
    this.checkingConfirmations.delete(input.intakeId);
    this.confirmationAttempts.set(input.intakeId, input);
    const currentAttempt = () =>
      this.current(epoch) &&
      this.confirmationVersions.get(input.intakeId) === version;
    this.confirmationReads.set(input.intakeId, input.read);
    const entry: BackgroundConfirmationEntry = {
      intakeId: input.intakeId,
      filename: input.filename ?? "已上传资料",
      phase: "saving",
      canRecover: false,
      checking: false,
      message: "正在保存…",
      session: input.session,
    };
    const update = (patch: Partial<BackgroundConfirmationEntry>) => {
      if (!currentAttempt()) return;
      const next = { ...this.getConfirmation(input.intakeId)!, ...patch };
      this.put({
        ...this.snapshot,
        confirmations: [
          ...this.snapshot.confirmations.filter(
            (e) => e.intakeId !== input.intakeId,
          ),
          next,
        ],
      });
    };
    this.put({
      ...this.snapshot,
      confirmations: [
        ...this.snapshot.confirmations.filter(
          (e) => e.intakeId !== input.intakeId,
        ),
        entry,
      ],
    });
    void (async () => {
      try {
        const receipt = await input.run();
        if (!currentAttempt()) return;
        if (receipt.intakeId !== input.intakeId || !receipt.saved)
          throw new IntakeClientError("INVALID_RESPONSE");
        update({
          phase: "confirmed",
          canRecover: false,
          message: "资料已保存到课程。",
          receipt,
        });
        this.confirmationAttempts.delete(input.intakeId);
        input.onConfirmed?.(receipt);
        window.dispatchEvent(
          new CustomEvent("workbench-background-confirmation-settled", {
            detail: {
              accountId: this.accountId,
              intakeId: input.intakeId,
              confirmed: true,
            },
          }),
        );
      } catch (failure) {
        if (!currentAttempt()) return;
        const rejected =
          failure instanceof IntakeClientError &&
          Boolean(input.session) &&
          !input.session?.pendingConfirmation &&
          ((failure.status !== null && failure.status < 500) ||
            (failure.code === "INVALID_INPUT" && failure.status === null));
        const expired =
          rejected &&
          failure instanceof IntakeClientError &&
          failure.code === "RECLAIMED";
        update({
          phase: rejected ? "failed" : "unknown",
          canRetry: rejected && !expired,
          canRecover:
            !rejected &&
            Boolean(input.session?.pendingConfirmation) &&
            !input.session?.hasConflict,
          failureStatus:
            failure instanceof IntakeClientError ? failure.status : null,
          failureCode:
            failure instanceof IntakeClientError ? failure.code : undefined,
          expiredRetentionUntil: expired
            ? input.session?.current?.retentionUntil
            : undefined,
          message: expired
            ? "暂存已结束，无法保存；原件可能已回收。"
            : rejected
              ? "保存未完成，请打开资料修改后再保存。"
              : "保存结果未确认，可以继续其他操作。",
        });
        try {
          const status = await input.read();
          if (!currentAttempt()) return;
          const expirationChanged =
            expired &&
            status.state === "awaiting_confirmation" &&
            (status.retentionExpired === false ||
              status.retentionUntil !== input.session?.current?.retentionUntil);
          update({
            status,
            ...(expirationChanged
              ? {
                  canRetry: true,
                  failureCode: undefined,
                  expiredRetentionUntil: undefined,
                }
              : {}),
            message:
              status.state === "committed"
                ? "资料已保存到课程，本次保存结果仍待确认。"
                : expired && !expirationChanged
                  ? "暂存已结束，无法保存；原件可能已回收。"
                  : "保存未完成，编辑仍保留，请打开资料继续。",
          });
        } catch {
          /* Leave the original session pending; never resend here. */
        }
        if (currentAttempt())
          window.dispatchEvent(
            new CustomEvent("workbench-background-confirmation-settled", {
              detail: {
                accountId: this.accountId,
                intakeId: input.intakeId,
                confirmed: false,
              },
            }),
          );
      }
    })();
    return input.intakeId;
  }

  releaseRejectedConfirmation = (intakeId: string, session: IntakeSession) => {
    const entry = this.getConfirmation(intakeId);
    if (
      !entry ||
      entry.phase !== "unknown" ||
      entry.session !== session ||
      entry.failureStatus !== 409 ||
      !["REVISION_CONFLICT", "IDEMPOTENCY_CONFLICT"].includes(
        entry.failureCode ?? "",
      ) ||
      session.pendingConfirmation ||
      session.hasConflict
    )
      return false;
    this.put({
      ...this.snapshot,
      confirmations: this.snapshot.confirmations.map((item) =>
        item.intakeId === intakeId
          ? {
              ...item,
              phase: "failed",
              canRetry: true,
              message: "编辑已保留，可以重新保存。",
            }
          : item,
      ),
    });
    return true;
  };
  bindConfirmationRead = (
    intakeId: string,
    read: () => Promise<IntakeStatus>,
  ) => {
    if (uuid.safeParse(intakeId).success)
      this.confirmationReads.set(intakeId, read);
  };
  checkConfirmation = (intakeId: string) => {
    const entry = this.getConfirmation(intakeId);
    if (!entry || this.checkingConfirmations.has(intakeId) || !this.scope)
      return;
    const signal = this.scope.signal;
    const read =
      this.confirmationReads.get(intakeId) ??
      (() =>
        createIntakeClient({
          accountId: this.accountId,
          csrfToken: this.csrfToken,
          fetch: (url, init) =>
            fetch(url, {
              ...init,
              signal: AbortSignal.any([
                signal,
                ...(init?.signal ? [init.signal] : []),
              ]),
            }),
        }).status(intakeId));
    const epoch = this.generation;
    const version = this.confirmationVersions.get(intakeId);
    const currentCheck = () =>
      this.current(epoch) &&
      this.confirmationVersions.get(intakeId) === version;
    const update = (patch: Partial<BackgroundConfirmationEntry>) => {
      if (!currentCheck()) return;
      this.put({
        ...this.snapshot,
        confirmations: this.snapshot.confirmations.map((item) =>
          item.intakeId === intakeId ? { ...item, ...patch } : item,
        ),
      });
    };
    const check = Symbol();
    this.checkingConfirmations.set(intakeId, check);
    update({ checking: true });
    void read()
      .then((status) => {
        if (!currentCheck()) return;
        this.put({
          ...this.snapshot,
          confirmations: this.snapshot.confirmations.map((item) => {
            const expirationChanged =
              item.phase === "failed" &&
              item.failureCode === "RECLAIMED" &&
              status.state === "awaiting_confirmation" &&
              (status.retentionExpired === false ||
                Boolean(
                  item.expiredRetentionUntil &&
                  status.retentionUntil !== item.expiredRetentionUntil,
                ));
            return item.intakeId === intakeId
              ? {
                  ...item,
                  status,
                  ...(expirationChanged
                    ? {
                        canRetry: true,
                        failureCode: undefined,
                        expiredRetentionUntil: undefined,
                      }
                    : {}),
                  message:
                    status.state === "committed"
                      ? "资料已保存到课程，本次保存结果仍待确认。"
                      : item.phase === "failed" &&
                          item.failureCode === "RECLAIMED" &&
                          !expirationChanged
                        ? "暂存已结束，无法保存；原件可能已回收。"
                        : "保存尚未完成，编辑仍保留。",
                }
              : item;
          }),
        });
      })
      .catch(() =>
        update({
          message: "保存状态读取失败，请重试读取；原保存结果仍未确认。",
        }),
      )
      .finally(() => {
        if (
          this.current(epoch) &&
          this.checkingConfirmations.get(intakeId) === check
        )
          this.checkingConfirmations.delete(intakeId);
        update({ checking: false });
      });
  };
}

type BackgroundContext = Snapshot & {
  available: boolean;
  start: (input: UploadInput) => string;
  retry: (localId: string, file?: File) => void;
  continueQueuedVisual: (
    item: {
      intakeId: string;
      filename: string;
      courseId: string;
      generateExercises: boolean;
    },
    file: File,
  ) => Promise<void>;
  releaseQueuedVisual: (
    item: {
      intakeId: string;
      filename: string;
      courseId: string;
      generateExercises: boolean;
    },
    file: File,
  ) => Promise<void>;
  remove: (localId: string) => void;
  acknowledge: BackgroundIntakeStore["acknowledge"];
  get: (id: string) => BackgroundUploadEntry | undefined;
  startConfirmation: (input: ConfirmationInput) => string;
  getConfirmation: (id: string) => BackgroundConfirmationEntry | undefined;
  checkConfirmation: (id: string) => void;
  retryConfirmation: (id: string) => void;
  bindConfirmationRead: (id: string, read: () => Promise<IntakeStatus>) => void;
  releaseRejectedConfirmation: (id: string, session: IntakeSession) => boolean;
};
const Context = createContext<BackgroundContext>({
  ...empty,
  available: false,
  start: () => "",
  retry: () => {},
  continueQueuedVisual: async () => {},
  releaseQueuedVisual: async () => {},
  remove: () => {},
  acknowledge: () => {},
  get: () => undefined,
  startConfirmation: () => "",
  getConfirmation: () => undefined,
  checkConfirmation: () => {},
  retryConfirmation: () => {},
  bindConfirmationRead: () => {},
  releaseRejectedConfirmation: () => false,
});
export function BackgroundIntakeUploadProvider({
  accountId,
  csrfToken,
  children,
}: {
  accountId: string;
  csrfToken: string;
  children: ReactNode;
}) {
  const publish = useFirstPracticePublisher();
  const store = useMemo(
    () => new BackgroundIntakeStore(accountId, csrfToken, publish),
    [accountId, csrfToken, publish],
  );
  const scope =
    accountId && csrfToken ? JSON.stringify([accountId, csrfToken]) : "";
  const [boundary, setBoundary] = useState({ scope: "", generation: 0 });
  if (boundary.scope !== scope)
    setBoundary({
      scope,
      generation: boundary.generation + (boundary.scope ? 1 : 0),
    });
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );
  useEffect(() => {
    store.retain();
    return () => store.release();
  }, [store]);
  return (
    <Context.Provider
      key={boundary.generation}
      value={{
        ...snapshot,
        available: Boolean(accountId && csrfToken),
        start: store.start,
        retry: store.retry,
        continueQueuedVisual: store.continueQueuedVisual,
        releaseQueuedVisual: store.releaseQueuedVisual,
        remove: store.remove,
        acknowledge: store.acknowledge,
        get: store.get,
        startConfirmation: store.startConfirmation,
        getConfirmation: store.getConfirmation,
        checkConfirmation: store.checkConfirmation,
        retryConfirmation: store.retryConfirmation,
        bindConfirmationRead: store.bindConfirmationRead,
        releaseRejectedConfirmation: store.releaseRejectedConfirmation,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useBackgroundIntakeUploads() {
  return useContext(Context);
}
