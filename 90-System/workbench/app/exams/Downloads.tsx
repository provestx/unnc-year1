import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, FileArchive, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FileTypeEmblem } from "@/components/ui/studio";
import type { Batch, Reading } from "../../lib/exams/contract";
import { type Client, ExamError } from "./client";
import { DocumentPage } from "./Reader";
import { editions, number, readFile, type FileEntry } from "./files";

type Action =
  | { kind: "preview" | "pdf"; entry: FileEntry }
  | { kind: "zip"; files: FileEntry[] };
type Failure = { message: string; action?: Action; source?: boolean };

export function Downloads({
  client,
  batch,
  course,
  onCourses,
}: {
  client: Client;
  batch: Batch;
  course: string;
  onCourses: () => void;
}) {
  const mock = batch.input.mode === "mock";
  const [book, choose] = useState(1);
  const [answers, include] = useState(false);
  const [currentOnly, limit] = useState(false);
  const [preview, show] = useState<{ entry: FileEntry; reading: Reading }>();
  const [status, report] = useState("");
  const [error, fail] = useState<Failure>();
  const active = useRef<AbortController | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const files = editions(batch);
  const index = files.find((f) => f.part === "index");
  const visible = files.filter((f) => f.book === book && f.part !== "index");
  const selected = (currentOnly ? visible : files).filter(
    (f) => answers || !f.solution,
  );
  const busy = !!status;

  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [client],
  );

  function focusTop() {
    requestAnimationFrame(() => {
      top.current?.focus({ preventScroll: true });
      top.current?.scrollIntoView({ block: "start" });
    });
  }

  async function run(action: Action) {
    if (active.current) return;
    const request = new AbortController();
    const { signal } = request;
    active.current = request;
    fail(undefined);
    report(
      action.kind === "zip"
        ? "正在准备文件…"
        : "正在读取" + action.entry.label + "…",
    );
    try {
      if (action.kind === "zip") {
        const { downloadArchive } = await import("./archive");
        await downloadArchive(
          client,
          batch,
          course,
          action.files,
          signal,
          (i) => {
            report(
              "正在打包 " +
                (i + 1) +
                " / " +
                action.files.length +
                " · " +
                action.files[i].label,
            );
          },
        );
      } else {
        const { entry } = action;
        const reading = await readFile(client, batch.id, entry, signal);
        if (action.kind === "preview") {
          show({ entry, reading });
          focusTop();
        } else {
          report("正在排版" + entry.label + "…");
          const { downloadPdf } = await import("./pdf");
          signal.throwIfAborted();
          await downloadPdf(
            { batch, course, book: entry.book, part: entry.part, reading },
            signal,
          );
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ExamError && e.code === "SOURCE_UNAVAILABLE") {
        const match = e.reason.match(/^file-\w+-(\d+)$/);
        const name = match && batch.sources[+match[1]]?.title;
        fail({
          message:
            (name ? "《" + name + "》" : "所选资料") +
            "已变更或撤回，请先查看原文件。",
          source: true,
        });
      } else if (
        e instanceof ExamError &&
        ["AUTH_REQUIRED", "FORBIDDEN", "NOT_FOUND"].includes(e.code)
      ) {
        fail({ message: e.message });
      } else {
        fail({
          message:
            action.kind === "zip"
              ? "文件没有打包完成。可以重试，也可以逐份下载。"
              : action.kind === "preview"
                ? "暂时无法打开预览。"
                : "下载未完成。也可以从预览中打印或另存为 PDF。",
          action,
        });
      }
    } finally {
      if (active.current === request) {
        active.current = null;
        report("");
      }
    }
  }

  function row(entry: FileEntry) {
    return (
      <div className="exam-file" key={entry.part}>
        <div className="exam-file-name">
          <FileTypeEmblem filename="document.pdf" size="sm" />
          <span>{entry.label}</span>
        </div>
        <Button
          type="button"
          disabled={busy}
          variant="ghost"
          aria-label={"预览" + entry.label}
          onClick={() => run({ kind: "preview", entry })}
        >
          预览
        </Button>
        <Button
          type="button"
          disabled={busy}
          variant="outline"
          aria-label={"下载" + entry.label + " PDF"}
          onClick={() => run({ kind: "pdf", entry })}
        >
          <Download />
          下载
        </Button>
      </div>
    );
  }

  const unit = mock ? "套" : "章";
  const groupName = (i: number) =>
    mock
      ? "模拟卷 " + number(i)
      : "第 " + number(i) + " 章 · " + batch.plan!.topics[i - 1];
  const changeBook = (i: number) => {
    choose(i);
    fail(undefined);
  };
  const notice = status ? (
    <div className="exam-row exam-file-notice">
      <span role="status">{status}</span>
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          active.current?.abort();
          active.current = null;
          report("");
        }}
      >
        取消
      </Button>
    </div>
  ) : error ? (
    <div className="exam-row exam-file-notice" role="alert">
      {error.message}
      {error.source ? (
        <Button type="button" variant="outline" onClick={onCourses}>
          查看课程资料
        </Button>
      ) : error.action ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => run(error.action!)}
        >
          重试下载
        </Button>
      ) : null}
    </div>
  ) : null;
  return (
    <div className="exam-downloads" ref={top} tabIndex={-1}>
      {preview ? (
        <>
          <div className="exam-row exam-file-tools">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                show(undefined);
                fail(undefined);
                focusTop();
              }}
              disabled={busy}
            >
              <ArrowLeft />
              返回文件
            </Button>
            <div className="exam-row">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => window.print()}
              >
                <Printer />
                打印
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => run({ kind: "pdf", entry: preview.entry })}
              >
                <Download />
                下载 PDF
              </Button>
            </div>
          </div>
          {notice}
          <article className="exam-document">
            <DocumentPage
              batch={batch}
              course={course}
              reading={preview.reading}
              part={preview.entry.part}
              book={preview.entry.book}
            />
          </article>
        </>
      ) : (
        <>
          <div className="exam-row exam-pack">
            <div>
              <h2>文件下载</h2>
              <small>
                已生成 {batch.done} {unit} · 共 {files.length} 份 PDF
              </small>
            </div>
            <div className="exam-row exam-pack-actions">
              {batch.done > 1 && (
                <select
                  aria-label="打包范围"
                  value={currentOnly ? "one" : "all"}
                  disabled={busy}
                  onChange={(e) => {
                    limit(e.target.value === "one");
                    fail(undefined);
                  }}
                >
                  <option value="all">
                    全部 {batch.done} {unit}
                  </option>
                  <option value="one">
                    第 {book} {unit}
                  </option>
                </select>
              )}
              <label className="exam-check">
                <input
                  type="checkbox"
                  checked={answers}
                  disabled={busy}
                  onChange={(e) => {
                    include(e.target.checked);
                    fail(undefined);
                  }}
                />
                包含答案与复盘
              </label>
              <Button
                type="button"
                variant={batch.state === "complete" ? "default" : "outline"}
                disabled={busy}
                onClick={() => run({ kind: "zip", files: selected })}
              >
                <FileArchive />
                打包下载 ZIP · {selected.length} 份
              </Button>
            </div>
          </div>
          {notice}
          <div className="exam-file-grid">
            <nav aria-label={mock ? "模拟卷目录" : "讲义目录"}>
              <select
                aria-label="文件目录"
                value={book}
                onChange={(e) => changeBook(+e.target.value)}
                disabled={busy}
              >
                {Array.from({ length: batch.done }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {groupName(i + 1)}
                  </option>
                ))}
              </select>
              {Array.from({ length: batch.done }, (_, i) => (
                <button
                  key={i}
                  type="button"
                  aria-current={book === i + 1 ? "true" : undefined}
                  onClick={() => changeBook(i + 1)}
                  disabled={busy}
                >
                  {groupName(i + 1)}
                </button>
              ))}
            </nav>
            <div>
              {visible.filter((f) => !f.solution).map(row)}
              {mock &&
                batch.formulaBooks &&
                !batch.formulaBooks.includes(book) && (
                  <small>本卷未附独立公式表。</small>
                )}
              <h3>答案与复盘</h3>
              {visible.filter((f) => f.solution).map(row)}
              {index && (
                <>
                  <h3>全章总览</h3>
                  {row(index)}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
