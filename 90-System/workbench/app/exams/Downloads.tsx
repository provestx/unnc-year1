import { useRef, useState } from "react";
import { ArrowLeft, Download, FileArchive, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FileTypeEmblem } from "@/components/ui/studio";
import type { Batch, Reading } from "../../lib/exams/contract";
import { type Client } from "./client";
import { DocumentPage } from "./Reader";
import { editions, number, packFiles, type FileEntry } from "./files";

import { useFileTasks } from "./FileTasks";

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
  const [opened, show] = useState<{
    entry: FileEntry;
    reading: Reading;
    version: string;
    finalRevision?: string;
  }>();
  // Completed books are immutable as the same confirmed plan advances.
  // The overview is the only projection whose coverage can grow.
  const version = batch.blueprintVersion ?? batch.revision;
  const preview =
    opened?.version === version &&
    (!opened.finalRevision || opened.finalRevision === batch.revision) &&
    !batch.questionIssues?.some((i) => i.book === opened.entry.book) &&
    (!batch.questionVersions ||
      batch.questionVersions[opened.entry.book - 1] ===
        opened.reading.questionVersion) &&
    (opened.entry.part !== "index" || opened.entry.book === batch.done)
      ? opened
      : undefined;
  const [revealed, reveal] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const files = editions(batch);
  const index = files.find((f) => f.part === "index");
  const visible = files.filter((f) => f.book === book && f.part !== "index");
  const selected = packFiles(currentOnly ? visible : files, answers);
  const pack = { kind: "zip" as const, files: selected };
  const manifest = [...new Set(selected.map((f) => f.label))].join("、");
  function focusTop() {
    requestAnimationFrame(() => {
      top.current?.focus({ preventScroll: true });
      top.current?.scrollIntoView({ block: "start" });
    });
  }

  const { run, busy, notice, isReady } = useFileTasks(
    client,
    batch,
    course,
    onCourses,
    (entry, reading) => {
      show({
        entry,
        reading,
        version,
        finalRevision: batch.state === "complete" ? batch.revision : undefined,
      });
      focusTop();
    },
  );

  function row(entry: FileEntry) {
    return (
      <div className="exam-file" key={entry.part}>
        <div className="exam-file-name">
          <FileTypeEmblem filename="document.pdf" size="sm" />
          <span>
            {entry.label}
            {isReady(entry) && <small> · 已排版</small>}
          </span>
        </div>
        <Button
          type="button"
          disabled={busy({ kind: "preview", entry })}
          variant="ghost"
          data-preview={entry.part}
          aria-label={"预览" + entry.label}
          onClick={() => run({ kind: "preview", entry })}
        >
          预览
        </Button>
        <Button
          type="button"
          disabled={busy({ kind: "pdf", entry })}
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
    reveal(false);
  };
  function closePreview() {
    show(undefined);
    requestAnimationFrame(() =>
      top.current
        ?.querySelector<HTMLButtonElement>(
          '[data-preview="' + preview?.entry.part + '"]',
        )
        ?.focus(),
    );
  }
  return (
    <div
      className="exam-downloads"
      ref={top}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (preview && e.key === "Escape") closePreview();
      }}
    >
      {preview ? (
        <>
          <div className="exam-row exam-file-tools">
            <Button type="button" variant="ghost" onClick={closePreview}>
              <ArrowLeft />
              返回文件
            </Button>
            <div className="exam-row">
              <Button
                type="button"
                variant="outline"
                onClick={() => window.print()}
              >
                <Printer />
                打印
              </Button>
              <Button
                type="button"
                disabled={busy({ kind: "pdf", entry: preview.entry })}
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
                {answers ? "含答案版" : "练习版"} · {manifest} · 共{" "}
                {selected.length} 份 PDF
              </small>
            </div>
            <div className="exam-row exam-pack-actions">
              {batch.done > 1 && (
                <select
                  aria-label="打包范围"
                  value={currentOnly ? "one" : "all"}
                  onChange={(e) => {
                    limit(e.target.value === "one");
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
                  onChange={(e) => {
                    include(e.target.checked);
                  }}
                />
                包含答案与复盘
              </label>
              <Button
                type="button"
                variant={batch.state === "complete" ? "default" : "outline"}
                disabled={!selected.length || busy(pack)}
                onClick={() => run(pack)}
              >
                <FileArchive />
                打包下载 ZIP · {selected.length} 份
              </Button>
            </div>
          </div>
          <small>
            排版和打包在本页进行，离开后需重新排版。
            {mock &&
              visible.some((f) => f.part === "formula") &&
              "公式表可单独下载。"}
          </small>
          {notice}
          <div className="exam-file-grid">
            <nav aria-label={mock ? "模拟卷目录" : "讲义目录"}>
              <select
                aria-label="文件目录"
                value={book}
                onChange={(e) => changeBook(+e.target.value)}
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
              <details
                open={revealed}
                onToggle={(e) => reveal(e.currentTarget.open)}
              >
                <summary>答案与复盘</summary>
                {visible.filter((f) => f.solution).map(row)}
              </details>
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
