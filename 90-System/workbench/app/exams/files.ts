import type { Batch, Part, Reading } from "../../lib/exams/contract";
import type { Client } from "./client";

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
      add(i, "paper", 1);
      add(i, "sheet", 2);
      if (!batch.formulaBooks || batch.formulaBooks.includes(i))
        add(i, "formula", 3);
      add(i, "key", 4);
      add(i, "review", 5);
    } else {
      add(i, "notes", 1);
      add(i, "paper", 2);
      add(i, "key", 3);
    }
  }
  if (!mock && batch.done) add(batch.done, "index", 1);
  return files;
}

export async function readFile(
  client: Client,
  id: string,
  { book, part }: FileEntry,
  signal: AbortSignal,
): Promise<Reading> {
  signal.throwIfAborted();
  const { reading } = await client.get({ id, book, part }, signal);
  signal.throwIfAborted();
  // More chapters may have finished since the user chose to download.
  if (part === "index" && reading.overview) {
    return { ...reading, overview: reading.overview.slice(0, book) };
  }
  return reading;
}
