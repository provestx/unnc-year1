import { Zip, ZipPassThrough } from "fflate";
import type { Batch } from "../../lib/exams/contract";
import type { Client } from "./client";
import { readFile, type FileEntry } from "./files";
import { makePdf, saveFile } from "./pdf";

// Render serially. Only the current document needs an active PDFKit instance.
// PDF streams are already compressed. Pass them through without deflating twice.
export async function downloadArchive(
  client: Client,
  batch: Batch,
  course: string,
  files: FileEntry[],
  signal: AbortSignal,
  progress: (index: number) => void,
) {
  const chunks: Blob[] = [];
  let finished = false;
  const zip = new Zip((error, bytes, final) => {
    if (error) throw error;
    chunks.push(new Blob([new Uint8Array(bytes)]));
    finished = final;
  });
  try {
    for (const [index, entry] of files.entries()) {
      signal.throwIfAborted();
      progress(index);
      const reading = await readFile(client, batch.id, entry, signal);
      if (entry.part === "formula" && !reading.formulae?.length) continue;
      const { file } = await makePdf({
        course,
        batch,
        reading,
        book: entry.book,
        part: entry.part,
      });
      signal.throwIfAborted();
      const item = new ZipPassThrough(entry.path);
      zip.add(item);
      item.push(new Uint8Array(await file.arrayBuffer()), true);
    }
    zip.end();
    if (!finished) throw Error();
    // Fail closed on a changed session or revoked source, including while
    // the last PDF was rendering. No partial archive or retry of generation.
    signal.throwIfAborted();
    const { batch: latest } = await client.get({ id: batch.id }, signal);
    signal.throwIfAborted();
    if (latest.id !== batch.id || latest.done < batch.done) throw Error();
    const title = batch.input.mode === "mock" ? "模拟试卷" : "考前讲义";
    const suffix = files.some((f) => f.solution) ? "含答案" : "练习版";
    saveFile(
      new Blob(chunks, { type: "application/zip" }),
      course + " · " + title + " · " + suffix,
      "zip",
    );
  } finally {
    zip.terminate();
  }
}
