import { requestHash } from "../../lib/intake/primitives";
import { checkedOcrSource } from "../../lib/intake/validation";
import { IntakeError } from "../../lib/intake/errors";
import type { ScanExam, ScanProgress } from "../../lib/exams/contract";
import {
  largeOriginalIsolation,
  type R2LargeUploadStorage,
} from "../intake/large-upload-storage";
import { verifiedLargeRangeSource } from "../intake/verified-large-range-source";
import type { LargeRangePdfRenderer } from "../intake/large-range-browser";
import {
  privateOriginalSnapshotChecks,
  readPrivateOriginalSnapshot,
} from "../learning/private-source";
import { readCompletedOcrSource } from "../learning/ocr-source";

export type ExamOcr = {
  storage: R2LargeUploadStorage;
  renderer: Pick<LargeRangePdfRenderer, "readText">;
};

export async function examOriginal(
  db: D1Database,
  owner: string,
  course: string,
  version: string,
  useArchive = true,
) {
  const snapshot = await readPrivateOriginalSnapshot(db, owner, version, {
    materialLifecycle: true,
  });
  if (!snapshot || snapshot.version.courseId !== course)
    throw new IntakeError("SOURCE_UNAVAILABLE", 403);
  // Keep the original source/digest convention for already issued documents.
  const archive =
    useArchive && !snapshot.pages.some((p) => p.text.trim())
      ? await readCompletedOcrSource(db, snapshot)
      : null;
  const key = await requestHash({
    engine: "exam-page-ocr-v1",
    owner,
    version,
    receipt: snapshot.receipt.receiptId,
    original: snapshot.receipt.originalId,
    hash: snapshot.receipt.serverSha256,
  });
  return {
    snapshot,
    archived: !!archive,
    pages: archive?.pages ?? snapshot.pages,
    pdf: snapshot.version.mediaType === "application/pdf",
    key: [owner, version, key] as const,
  };
}

type Source = Awaited<ReturnType<typeof examOriginal>>;
const filter = "owner_id=? AND version_id=? AND source_key=?";
export async function scanIndex(
  db: D1Database,
  s: Source,
  from: number,
  to: number,
) {
  // Never materialize an entire book of OCR to choose excerpts.
  const { results } = await db
    .prepare(
      `SELECT page,content IS NOT NULL AS done, length(content)>0 AS readable,expires
      FROM exam_ocr_pages WHERE ${filter} AND page BETWEEN ? AND ? ORDER BY page`,
    )
    .bind(...s.key, from, to)
    .all<{
      page: number;
      done: number;
      readable: number | null;
      expires: number | null;
    }>();
  return new Map(results.map((r) => [r.page, r]));
}
export async function scannedText(db: D1Database, s: Source, pages: number[]) {
  const text = new Map<number, string>();
  for (let at = 0; at < pages.length; at += 12) {
    const { results } = await db
      .prepare(
        `SELECT page,content FROM exam_ocr_pages WHERE ${filter} AND page IN
        (SELECT value FROM json_each(?)) AND content IS NOT NULL`,
      )
      .bind(...s.key, JSON.stringify(pages.slice(at, at + 12)))
      .all<{ page: number; content: string }>();
    for (const row of results) text.set(row.page, row.content);
  }
  return text;
}

export async function pageStatus(
  db: D1Database,
  s: Source,
  from: number,
  to: number,
) {
  const range = s.pages.slice(from - 1, to);
  const index =
    s.pdf && range.some((p) => !p.text.trim())
      ? await scanIndex(db, s, from, to)
      : undefined;
  const total = to - from + 1;
  const pending: number[] = [];
  let readable = 0;
  for (const p of range) {
    const row = index?.get(p.page);
    if (p.text.trim() || row?.readable) readable++;
    else if (!row?.done) pending.push(p.page);
  }
  const checked = total - pending.length;
  return { index, total, checked, readable, pending };
}

// Read only counts. Selecting a file never initiates OCR or a model call.
export async function coverage(
  db: D1Database,
  owner: string,
  course: string,
  version: string,
  from = 1,
  to?: number,
) {
  const s = await examOriginal(db, owner, course, version);
  const end = to ?? s.pages.length;
  if (from < 1 || from > end || end > s.pages.length)
    throw new IntakeError("INVALID_INPUT", 422);
  const { total, checked, readable } = await pageStatus(db, s, from, end);
  return { total, checked, readable };
}

type Guard = () => Promise<{ sql: string; args: (string | number | null)[] }>;
export async function scanPages(
  db: D1Database,
  owner: string,
  cmd: ScanExam,
  ocr: ExamOcr | undefined,
  guard: Guard,
  request: AbortSignal,
): Promise<ScanProgress> {
  const { courseId, versionId, from, to } = cmd;
  const auth = await guard();
  const s = await examOriginal(db, owner, courseId, versionId);
  if (!s.pdf || to > s.pages.length)
    throw new IntakeError("INVALID_INPUT", 422);
  const {
    index,
    total,
    checked,
    readable: initial,
    pending,
  } = await pageStatus(db, s, from, to);
  let readable = initial;
  if (!pending.length) return { checked, readable, total, busy: false };
  if (!ocr?.renderer.readText) throw new IntakeError("UNAVAILABLE", 503, true);
  const now = Date.now();
  // A refresh, second tab or duplicate POST may observe a current lease.
  // Reclaim only after the bounded renderer has timed out. Each completed
  // page (including a genuine blank) is immutable.
  const window = pending.slice(0, 4);
  if (window.some((page) => (index?.get(page)?.expires ?? 0) > now))
    return { checked, readable, total, busy: true };
  const sourceChecks = privateOriginalSnapshotChecks(s.snapshot, {
    materialLifecycle: true,
  });
  const where = sourceChecks.map((c) => "(" + c.sql + ")=1").join(" AND ");
  const args = sourceChecks.flatMap((c) => c.bindings);
  const lease = crypto.randomUUID();
  const signal = AbortSignal.any([request, AbortSignal.timeout(90_000)]);
  const { results } = await db
    .prepare(
      `INSERT INTO exam_ocr_pages(owner_id,version_id,source_key,page,lease,expires)
     SELECT ?,?,?,value,?,? FROM json_each(?) WHERE ${auth.sql} AND ${where}
     ON CONFLICT(owner_id,version_id,source_key,page) DO UPDATE
     SET lease=excluded.lease,expires=excluded.expires
     WHERE content IS NULL AND expires<=? RETURNING page`,
    )
    .bind(
      ...s.key,
      lease,
      now + 120000,
      JSON.stringify(window),
      ...auth.args,
      ...args,
      now,
    )
    .all<{ page: number }>();
  const claimed = results.map((row) => row.page).sort((a, b) => a - b);
  if (!claimed.length) {
    // Distinguish a concurrent winner from a revoked source/identity.
    await guard();
    const current = await scanIndex(db, s, from, to);
    if (!window.every((p) => current.has(p)))
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    return { checked, readable, total, busy: true };
  }
  let saved = 0;
  try {
    const ref = s.snapshot.original.original;
    const original = {
      ownerId: owner,
      originalId: ref.originalId,
      byteLength: s.snapshot.receipt.byteLength,
      serverSha256: ref.serverSha256,
      ...largeOriginalIsolation(ref),
    };
    const proof = await ocr.storage.verifyOriginal(original, signal);
    if (!proof) throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    // Hash verification can stream a large original. Recheck authority and
    // the exact receipt after that wait, before opening the OCR browser.
    const access = await guard();
    const active = await db
      .prepare(
        `SELECT count(*) AS n FROM exam_ocr_pages WHERE ${filter} AND lease=? AND expires>?
       AND ${access.sql} AND ${where}`,
      )
      .bind(...s.key, lease, Date.now(), ...access.args, ...args)
      .first<number>("n");
    if (signal.aborted || active !== claimed.length)
      throw new IntakeError("SOURCE_UNAVAILABLE", 403);
    const source = verifiedLargeRangeSource(
      ocr.storage,
      original,
      proof,
      signal,
    );
    await ocr.renderer.readText(source, claimed, signal, async (item) => {
      if (
        signal.aborted ||
        item.page !== claimed[saved] ||
        item.pageCount !== s.pages.length
      )
        throw new IntakeError("SOURCE_UNAVAILABLE", 409);
      const text = checkedOcrSource(item.text);
      const fresh = await guard();
      const write = await db
        .prepare(
          `UPDATE exam_ocr_pages SET content=?,lease=NULL,expires=NULL WHERE ${filter}
         AND page=? AND lease=? AND content IS NULL AND ${fresh.sql} AND ${where}`,
        )
        .bind(text, ...s.key, item.page, lease, ...fresh.args, ...args)
        .run();
      if (write.meta.changes !== 1)
        throw new IntakeError("SOURCE_UNAVAILABLE", 409);
      saved++;
      if (text) readable++;
    });
    if (saved !== claimed.length)
      throw new IntakeError("UNAVAILABLE", 503, true);
    return { checked: checked + saved, readable, total, busy: false };
  } finally {
    if (saved < claimed.length)
      await db
        .prepare(
          `DELETE FROM exam_ocr_pages WHERE ${filter} AND lease=? AND content IS NULL`,
        )
        .bind(...s.key, lease)
        .run();
  }
}
