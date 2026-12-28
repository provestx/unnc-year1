import { useRef, useState } from "react";
import { ArrowLeft, Download, FileArchive, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FileTypeEmblem } from "@/components/ui/studio";
import type { Batch, Reading } from "../../lib/exams/contract";
import { type Client } from "./client";
import { DocumentPage } from "./Reader";
import { editions, number, packFiles, type FileEntry } from "./files";

import { version as questionVersion } from "./quality";
import { useFileTasks } from "./FileTasks";

export function Downloads({
  client,
  batch,
  course,
  onCourses,
  openSource,
  onRefresh,
}: {
  client: Client;
  batch: Batch;
  course: string;
  onCourses: () => void;
  openSource: (button: HTMLButtonElement, id: string, page: number) => void;
  onRefresh: () => void;
}) {
  const mock = batch.input.mode === "mock";
  const [book, choose] = useState(1);
  const [answers, include] = useState(false);
  const [includeSolutions, setIncludeSolutions] = useState(false);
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
    opened.entry.book <= batch.done &&
    (!opened.finalRevision || opened.finalRevision === batch.revision) &&
    !batch.questionIssues?.some((i) => i.book === opened.entry.book) &&
    (!batch.questionVersions ||
      batch.questionVersions[opened.entry.book - 1] ===
        opened.reading.questionVersion) &&
    (opened.entry.part !== "index" || opened.entry.book === batch.done)
      ? opened
      : undefined;
  const top = useRef<HTMLDivElement>(null);
  const files = editions(batch);
  const index = files.find((f) => f.part === "index");
  const visible = files.filter((f) => f.book === book && f.part !== "index");
  const selected = currentOnly ? visible : files;
  const archive = packFiles(selected, includeSolutions);
  const unit = mock ? "套" : "章";
  const groupName = (i: number) =>
    mock
      ? "模拟卷 " + number(i)
      : "第 " + number(i) + " 章 · " + batch.plan!.topics[i - 1];
  const label = (entries: FileEntry[]) =>
    [...new Set(entries.map((f) => f.label))].join("、");
  function changeBook(i: number) {
    choose(i);
    include(false);
    setIncludeSolutions(false);
  }
  function restoreFocus() {
    if (!preview) return;
    const id = "exam-preview-" + preview.entry.part;
    show(undefined);
    requestAnimationFrame(() => {
      const target = document.getElementById(id) ?? top.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center" });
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
      requestAnimationFrame(() => {
        top.current?.focus({ preventScroll: true });
        top.current?.scrollIntoView({ block: "start" });
      });
    },
    onRefresh,
  );

  const packing = busy({ kind: "zip", files: archive });
  const previewing = visible.some((entry) => busy({ kind: "preview", entry }));
  function row(entry: FileEntry) {
    return (
      <div className="exam-file" key={entry.part}>
        <div className="exam-file-name">
          <FileTypeEmblem filename="document.pdf" size="sm" />
          <span>
            {entry.label}
            {isReady(entry) && <small> · 已就绪</small>}
          </span>
        </div>
        <Button
          type="button"
          disabled={busy({ kind: "preview", entry })}
          variant="ghost"
          id={"exam-preview-" + entry.part}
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

  return (
    <div
      className="exam-downloads"
      ref={top}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape" && preview) {
          e.stopPropagation();
          restoreFocus();
        }
      }}
    >
      {preview ? (
        <>
          <div className="exam-row exam-file-tools">
            <Button type="button" variant="ghost" onClick={restoreFocus}>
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
                variant={batch.state === "complete" ? "default" : "outline"}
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
              openSource={openSource}
              onRefresh={onRefresh}
            />
          </article>
        </>
      ) : (
        <>
          <div className="exam-row exam-pack">
            <div>
              <h2>
                {includeSolutions
                  ? "含答案完整版"
                  : mock
                    ? "先做题"
                    : "先看讲义"}
              </h2>
              <small>
                {label(archive)}
                {!includeSolutions && " · 不含分步答案"}
              </small>
            </div>
            <div className="exam-row exam-pack-actions">
              {batch.done > 1 && (
                <select
                  aria-label="打包范围"
                  value={currentOnly ? "one" : "all"}
                  disabled={packing}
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
                  checked={includeSolutions}
                  disabled={packing}
                  onChange={(e) => setIncludeSolutions(e.target.checked)}
                />
                包含答案与解析
              </label>
              <Button
                type="button"
                variant={batch.state === "complete" ? "default" : "outline"}
                disabled={packing}
                onClick={() => run({ kind: "zip", files: archive })}
              >
                <FileArchive />
                {includeSolutions
                  ? "下载含答案完整版"
                  : mock
                    ? "下载空白练习"
                    : "下载讲义与练习"}{" "}
                ZIP · {archive.length} 份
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
                disabled={previewing}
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
                  disabled={previewing}
                >
                  {groupName(i + 1)}
                </button>
              ))}
            </nav>
            <div>
              {mock && questionVersion(batch, book) && (
                <small>
                  第 {book} 套 · 版本{" "}
                  {questionVersion(batch, book)?.slice(0, 10)}
                  　练习和答案请使用同一版本。
                </small>
              )}
              {visible.filter((f) => !f.solution).map(row)}
              {mock &&
                batch.formulaBooks &&
                !batch.formulaBooks.includes(book) && (
                  <small>本卷未附独立公式表。</small>
                )}
              {index && (
                <>
                  <h3>全章总览</h3>
                  {row(index)}
                </>
              )}
              <Button
                type="button"
                variant="ghost"
                className="exam-reveal"
                aria-expanded={answers}
                aria-controls="exam-solutions"
                onClick={() => include(!answers)}
              >
                {answers ? "收起" : "展开"}答案与复盘
              </Button>
              <div id="exam-solutions" hidden={!answers}>
                {visible.filter((f) => f.solution).map(row)}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
