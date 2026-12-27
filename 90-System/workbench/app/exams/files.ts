import type { Batch, Part, Reading } from "../../lib/exams/contract";
import { ExamError, type Client } from "./client";

export const number = (n: number) => String(n).padStart(2, "0");
export const labels: Record<Part, string> = {
  paper: "试卷",
  sheet: "答题卡",
  key: "分步答案",
  notes: "讲义",
  index: "术语、公式与图表",
  review: "中文复盘",
  formula: "公式表",
};
export type FileEntry = {
  part: Part;
  book: number;
  label: string;
  path: string;
  solution: boolean;
};

// Archive paths are fixed local labels and ordinals only. Never use an AI
// topic, uploaded name, or free-form course text as a directory component.
export function editions(batch: Batch) {
  const mock = batch.input.mode === "mock";
  const files: FileEntry[] = [];
  function add(book: number, part: Part, order: number) {
    const label = !mock && part === "paper" ? "独立练习" : labels[part];
    const folder =
      (mock ? "模拟卷 " : "第 ") + number(book) + (mock ? "" : " 章");
    files.push({
      part,
      book,
      label,
      path:
        (part === "index" ? "总览/" : folder + "/") +
        number(order) +
        " " +
        label +
        ".pdf",
      solution: part === "key" || part === "review",
    });
  }
  for (let i = 1; i <= batch.done; i++) {
    if (mock) {
      if (batch.questionIssues?.some((issue) => issue.book === i)) continue;
      add(i, "paper", 1);
      add(i, "sheet", 2);
      if (!batch.formulaBooks || batch.formulaBooks.includes(i))
        add(i, "formula", 3);
      add(i, "key", 3);
      add(i, "review", 4);
    } else {
      add(i, "notes", 1);
      add(i, "paper", 2);
      add(i, "key", 3);
    }
  }
  if (!mock && batch.done) add(batch.done, "index", 1);
  return files;
}

// Formula sheets are independent references. A practice ZIP contains
// just the paper and the blank sheet, even when a formula sheet exists.
export function packFiles(files: FileEntry[], answers: boolean) {
  return files.filter((f) => f.part !== "formula" && (answers || !f.solution));
}

export async function readFile(
  client: Client,
  batch: Batch,
  { book, part }: FileEntry,
  signal: AbortSignal,
): Promise<Reading> {
  signal.throwIfAborted();
  if (batch.questionIssues?.some((issue) => issue.book === book))
    throw new ExamError("UNSAFE_OUTPUT");
  const { reading } = await client.get(
    {
      id: batch.id,
      book,
      part,
      ...(batch.state === "complete" ? { revision: batch.revision } : {}),
    },
    signal,
  );
  signal.throwIfAborted();
  // Apply a supplied seal consistently to previews, cached PDFs and ZIPs.
  // Historical records without a seal still require the authorised projection.
  if (
    batch.questionVersions &&
    (!batch.questionVersions[book - 1] ||
      reading.questionVersion !== batch.questionVersions[book - 1])
  )
    throw new ExamError("REVISION_CONFLICT");
  // More chapters may have finished since the user chose to download.
  if (part === "index" && reading.overview) {
    return { ...reading, overview: reading.overview.slice(0, book) };
  }
  return reading;
}
