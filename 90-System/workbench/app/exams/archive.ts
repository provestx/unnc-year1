import { Zip, ZipPassThrough } from "fflate";
import type { Batch } from "../../lib/exams/contract";
import { ExamError, type Client } from "./client";
import { readFile, type FileEntry } from "./files";
import { checkDelivery, checkReading } from "./quality";
import { makePdf, saveFile, type Edition } from "./pdf";

type Pdf = Awaited<ReturnType<typeof makePdf>>;
type Layout = {
  content: string;
  request: AbortController;
  users: Set<AbortSignal>;
  result: Promise<Pdf>;
  done: boolean;
};
export type LayoutCache = Map<string, Layout>;
export type Phase = "读取" | "排版" | "打包";

// Each consumer has its own read and its own final authorisation. Share
// only the local typesetting work for identical, authorised projections.
async function layout(
  cache: LayoutCache,
  entry: FileEntry,
  edition: Edition,
  signal: AbortSignal,
) {
  const { batch } = edition;
  const content = JSON.stringify([
    batch.state === "complete"
      ? batch.revision
      : (batch.blueprintVersion ?? batch.revision),
    batch.plan,
    batch.sources,
    edition.reading,
  ]);
  let job = cache.get(entry.path);
  const reused = !!job && job.content === content && job.done;
  if (!job || job.content !== content) {
    const request = new AbortController();
    job = {
      content,
      request,
      users: new Set(),
      done: false,
      result: makePdf(edition, request.signal),
    };
    cache.set(entry.path, job);
  }
  const current = job;
  current.users.add(signal);
  function release() {
    current.users.delete(signal);
    if (!current.users.size && !current.done) {
      current.request.abort();
      if (cache.get(entry.path) === current) cache.delete(entry.path);
    }
  }
  signal.addEventListener("abort", release, { once: true });
  try {
    const pdf = await current.result;
    current.done = true;
    signal.throwIfAborted();
    return { ...pdf, reused };
  } finally {
    signal.removeEventListener("abort", release);
    release();
  }
}

// Keep one PDFKit document active per archive. PDF streams are already
// compressed. Never save a partial archive, including on a stale session.
export async function deliver(
  client: Client,
  batch: Batch,
  course: string,
  files: FileEntry[],
  pack: boolean,
  cache: LayoutCache,
  signal: AbortSignal,
  progress: (phase: Phase, index: number, reused?: boolean) => void,
) {
  const chunks: Blob[] = [];
  let finished = false;
  const zip = pack
    ? new Zip((error, bytes, final) => {
        if (error) throw error;
        chunks.push(new Blob([new Uint8Array(bytes)]));
        finished = final;
      })
    : undefined;
  try {
    let pdf: Pdf | undefined;
    const versions = new Map<number, string | undefined>();
    for (const [index, entry] of files.entries()) {
      signal.throwIfAborted();
      progress("读取", index);
      const reading = await readFile(client, batch, entry, signal);
      checkReading(batch, entry.book, reading);
      if (
        versions.has(entry.book) &&
        versions.get(entry.book) !== reading.questionVersion
      )
        throw new ExamError("REVISION_CONFLICT");
      versions.set(entry.book, reading.questionVersion);
      progress("排版", index);
      const result = await layout(
        cache,
        entry,
        {
          course,
          batch,
          reading,
          book: entry.book,
          part: entry.part,
        },
        signal,
      );
      signal.throwIfAborted();
      progress(zip ? "打包" : "读取", index, result.reused);
      if (!zip) {
        pdf = result;
        break;
      }
      const bytes = await result.file.arrayBuffer();
      signal.throwIfAborted();
      const item = new ZipPassThrough(entry.path);
      zip.add(item);
      item.push(new Uint8Array(bytes), true);
    }
    if (zip) {
      zip.end();
      if (!finished) throw Error();
      progress("读取", files.length);
    }
    signal.throwIfAborted();
    const { batch: latest } = await client.get({ id: batch.id }, signal);
    signal.throwIfAborted();
    for (const book of versions.keys()) checkDelivery(batch, latest, book);
    // A new step changes the batch revision but cannot replace a completed
    // book. Only allow forward progress on that same confirmed blueprint.
    const advanced =
      batch.state !== "complete" &&
      !!batch.blueprintVersion &&
      latest.blueprintVersion === batch.blueprintVersion &&
      latest.done >= batch.done &&
      latest.progress >= batch.progress &&
      latest.count === batch.count;
    if (
      latest.id !== batch.id ||
      [...versions].some(
        ([book, version]) =>
          latest.questionIssues?.some((i) => i.book === book) ||
          ((latest.questionVersions || batch.questionVersions) &&
            latest.questionVersions?.[book - 1] !== version),
      ) ||
      (!advanced &&
        (latest.revision !== batch.revision || latest.done !== batch.done))
    )
      throw new ExamError("REVISION_CONFLICT");
    if (pdf) return saveFile(pdf.file, pdf.name, "pdf");
    const title = batch.input.mode === "mock" ? "模拟试卷" : "考前讲义";
    const suffix = files.some((f) => f.solution) ? "含答案" : "练习版";
    saveFile(
      new Blob(chunks, { type: "application/zip" }),
      course + " · " + title + " · " + suffix,
      "zip",
    );
  } finally {
    zip?.terminate();
  }
}
