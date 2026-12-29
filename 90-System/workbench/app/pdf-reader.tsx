"use client";
import { DisclosureSummary } from "../components/disclosure-summary";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type {
  PDFDocumentProxy,
  PDFDocumentLoadingTask,
  PDFPageProxy,
  RenderTask,
  TextLayer,
} from "pdfjs-dist";
import { ControlIcon } from "../components/control-icon";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  FileText,
  FilterX,
  RefreshCw,
  Search,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { clampPage } from "@/lib/workbench-state.mjs";
async function authenticationExpired(
  error: unknown,
  expectedOwner: string | undefined,
  signal: AbortSignal,
) {
  if (
    error &&
    typeof error === "object" &&
    "status" in error &&
    error.status === 401
  )
    return true;
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 5000),
    abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) return false;
    const response = await fetch("/auth/me", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    });
    if (response.status === 401) return true;
    if (response.ok && expectedOwner) {
      const session = (await response.json()) as { account?: { id?: string } };
      return session.account?.id !== expectedOwner;
    }
  } catch {
    /* A document/network error remains visible unless expiration is confirmed. */
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
  return false;
}
export type PdfEvidence = {
  passages: { page: number; text: string; id: string }[];
  onPick: (
    page: number,
    passageId?: string,
    excerpt?: string,
    search?: string,
  ) => void;
  onQuery: (query: string) => void;
  onTotal: (pages: number) => void;
};

function HitNavigation({
  pages,
  current,
  onPick,
}: {
  pages: number[];
  current: number;
  onPick: (page: number) => void;
}) {
  if (!pages.length) return null;
  const position = pages.indexOf(current);
  const next = pages.find((page) => page > current) ?? pages[0];
  const previous =
    pages.findLast((page) => page < current) ?? pages[pages.length - 1];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onPick(previous)}
      >
        上一个命中
      </Button>
      <span>
        {position < 0
          ? "共 " + pages.length + " 页"
          : position + 1 + " / " + pages.length}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onPick(next)}
      >
        下一个命中
      </Button>
    </div>
  );
}

function EvidenceResults({
  evidence,
  query,
  hits,
  total,
  current,
}: {
  evidence: PdfEvidence;
  query: string;
  hits: Map<number, string>;
  total: number;
  current: number;
}) {
  const needle = query.toLocaleLowerCase();
  const byNumber =
    /^[1-9]\d{0,3}$/.test(query) && Number(query) <= total
      ? Number(query)
      : null;
  const results = new Map<number, { id?: string; preview: string }[]>();
  for (const [page, preview] of hits) results.set(page, [{ preview }]);
  if (byNumber) results.set(byNumber, [{ preview: "" }]);
  for (const passage of evidence.passages) {
    if (passage.page > total) continue;
    const normalized = passage.text.replace(/\s+/gu, " ");
    const index = normalized.toLocaleLowerCase().indexOf(needle);
    if (index < 0 && passage.page !== byNumber) continue;
    const current = results.get(passage.page);
    const preview = normalized.slice(
      Math.max(0, index - 38),
      Math.max(0, index) + needle.length + 52,
    );
    const item = { id: passage.id, preview };
    if (current?.[0]?.id) current.push(item);
    else results.set(passage.page, [item]);
  }
  const choose = (page: number, id?: string) => {
    evidence.onQuery("");
    evidence.onPick(page, id, undefined, query);
  };
  const pages = [...results.keys()].sort((a, b) => a - b);
  return (
    <>
      <HitNavigation
        current={current}
        pages={pages}
        onPick={(page) => choose(page, results.get(page)?.[0].id)}
      />
      <div className="understanding-search-results" aria-label="原文与讲解依据">
        <p>
          {results.size
            ? "找到 " + results.size + " 页，点选后核对原文。"
            : "未找到匹配文字，请换个词或页码。"}
        </p>
        {pages.map((page) =>
          results.get(page)!.map(({ id, preview }, index) => (
            <Button
              type="button"
              key={page + ":" + index}
              size="sm"
              variant="outline"
              aria-current={page === current ? "page" : undefined}
              onClick={() => choose(page, id)}
            >
              <strong>
                第 {page} 页 · {id ? "可讲解" : "需补原文"}
              </strong>
              <span>{preview}</span>
            </Button>
          )),
        )}
      </div>
    </>
  );
}

export function PdfReader({
  url,
  name,
  page,
  onPageChange,
  evidence,
  expectedOwner,
}: {
  url: string;
  name: string;
  page: number;
  onPageChange: (page: number, replace?: boolean) => void;
  expectedOwner?: string;
  evidence?: PdfEvidence;
}) {
  const textLayer = useRef<HTMLDivElement>(null);
  const pageText = useRef<{
    doc: PDFDocumentProxy;
    page: number;
    content: ReturnType<PDFPageProxy["getTextContent"]>;
  } | null>(null);
  const searchPages = useRef<{
    doc: PDFDocumentProxy;
    characters: number;
    pages: Map<number, string>;
  } | null>(null);
  const pageSurface = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null),
    container = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null),
    [zoom, setZoom] = useState(1),
    [error, setError] = useState<"" | "document" | "page">(""),
    [textWarning, setTextWarning] = useState(false),
    [retry, setRetry] = useState(0),
    [loading, setLoading] = useState(true),
    [text, setText] = useState(""),
    [jump, setJump] = useState(String(page)),
    [jumpError, setJumpError] = useState(""),
    [searchInput, setSearchInput] = useState(""),
    [searchQuery, setSearchQuery] = useState(""),
    [searchAttempt, setSearchAttempt] = useState(0),
    [searchResult, setSearchResult] = useState<{
      doc: PDFDocumentProxy;
      query: string;
      attempt: number;
      pages: number[];
      previews: Map<number, string>;
      scanned: number;
      done: boolean;
      limited: boolean;
      failed?: boolean;
    } | null>(null),
    [width, setWidth] = useState(800);
  useEffect(() => {
    return () => {
      if (pageText.current?.doc === doc) pageText.current = null;
      if (searchPages.current?.doc === doc) searchPages.current = null;
    };
  }, [doc]);
  useEffect(() => {
    if (!doc || !searchQuery) return;
    let active = true;
    const controller = new AbortController();
    const pages: number[] = [];
    const previews = new Map<number, string>();
    if (searchPages.current?.doc !== doc)
      searchPages.current = { doc, characters: 0, pages: new Map() };
    const cachedPages = searchPages.current;
    void (async () => {
      let scanned = 0;
      try {
        // Keep long documents bounded; users can still navigate any page.
        for (
          let n = 1;
          n <= Math.min(doc.numPages, 500) && pages.length < 100;
          n++
        ) {
          let normalized = cachedPages.pages.get(n);
          if (normalized === undefined) {
            const pdfPage = await doc.getPage(n);
            const currentPage = pageText.current;
            const content = await (currentPage?.doc === doc &&
            currentPage.page === n
              ? currentPage.content
              : pdfPage.getTextContent());
            if (!active) return;
            normalized = content.items
              .map((item) => ("str" in item ? item.str : ""))
              .join(" ")
              .replace(/\s+/gu, " ");
            // Bound private search text to this document and a small budget.
            if (
              cachedPages.pages.size < 100 &&
              cachedPages.characters + normalized.length <= 512 * 1024
            ) {
              cachedPages.pages.set(n, normalized);
              cachedPages.characters += normalized.length;
            }
          }
          const hit = normalized
            .toLocaleLowerCase()
            .indexOf(searchQuery.toLocaleLowerCase());
          if (hit >= 0) {
            pages.push(n);
            previews.set(
              n,
              normalized.slice(
                Math.max(0, hit - 38),
                hit + searchQuery.length + 52,
              ),
            );
          }
          scanned = n;
          if (n % 10 === 0)
            setSearchResult({
              doc,
              query: searchQuery,
              attempt: searchAttempt,
              pages: [...pages],
              previews: new Map(previews),
              scanned,
              done: false,
              limited: false,
            });
        }
        if (active)
          setSearchResult({
            doc,
            query: searchQuery,
            attempt: searchAttempt,
            pages,
            previews,
            scanned,
            done: true,
            limited: scanned < doc.numPages,
          });
      } catch (error) {
        const expired = await authenticationExpired(
          error,
          expectedOwner,
          controller.signal,
        );
        if (!active) return;
        if (expired) {
          window.dispatchEvent(new Event("workbench-auth-expired"));
          return;
        }
        if (active)
          setSearchResult({
            doc,
            query: searchQuery,
            attempt: searchAttempt,
            pages,
            previews,
            scanned,
            done: true,
            limited: false,
            failed: true,
          });
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [doc, searchQuery, searchAttempt, expectedOwner]);
  const reportTotal = useEffectEvent((pages: number) =>
    evidence?.onTotal(pages),
  );
  useEffect(() => {
    if (doc) reportTotal(doc.numPages);
  }, [doc]);
  const clearSearch = () => {
    setSearchQuery("");
    setSearchInput("");
    setSearchResult(null);
    evidence?.onQuery("");
  };
  const shownPage = clampPage(page, doc?.numPages || page);
  // A new page starts at its top-left. Zooming, resizing or retrying on
  // the same page must not disturb the reader's position.
  useEffect(() => {
    container.current?.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [url, shownPage]);
  const pickSelection = () => {
    if (!evidence) return;
    const selected = window.getSelection();
    if (
      !loading &&
      !error &&
      selected &&
      !selected.isCollapsed &&
      textLayer.current?.contains(selected.anchorNode) &&
      textLayer.current.contains(selected.focusNode)
    ) {
      const excerpt = selected.toString().replace(/\s+/gu, " ").trim();
      if (!excerpt) return;
      evidence.onQuery("");
      evidence.onPick(shownPage, undefined, excerpt);
    }
  };
  const replacePage = useEffectEvent((value: number) =>
    onPageChange(value, true),
  );
  // Only a changed document or displayed page resets an unfinished jump.
  // Clamping still uses the latest navigation handler without making its
  // callback identity a reason to discard the user's typed page number.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setJump(String(shownPage));
    setJumpError("");
    if (doc && shownPage !== page) replacePage(shownPage);
  }, [shownPage, page, doc]);
  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) => {
      // A failed preview can collapse while the reading text stays visible.
      // Keep the last real width for the retry.
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true,
      task: PDFDocumentLoadingTask | undefined;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDoc(null);
    setSearchResult(null);
    setError("");
    setTextWarning(false);
    setLoading(true);
    void (async () => {
      try {
        const pdf = await import("pdfjs-dist");
        if (!active) return;
        pdf.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
        const passiveOptions = {
          url,
          // Keep private originals demand-driven when byte ranges are
          // advertised. PDF.js falls back to the full response otherwise.
          ...(url.startsWith("/api/local/v2/materials/original?")
            ? {
                rangeChunkSize: 1024 * 1024,
                disableStream: true,
                disableAutoFetch: true,
              }
            : {}),
          isEvalSupported: false,
          enableXfa: false,
          useWorkerFetch: false,
        };
        task = pdf.getDocument(passiveOptions);
        const document = await task.promise;
        if (active) setDoc(document);
      } catch (e) {
        if (active) {
          const expired = await authenticationExpired(
            e,
            expectedOwner,
            controller.signal,
          );
          if (!active) return;
          if (expired) {
            window.dispatchEvent(new Event("workbench-auth-expired"));
            return;
          }
          setError("document");
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
      controller.abort();
      void task?.destroy();
    };
  }, [url, expectedOwner, retry]);
  useEffect(() => {
    if (!doc) return;
    let active = true,
      task: RenderTask | undefined,
      layer: TextLayer | undefined;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError("");
    setTextWarning(false);
    textLayer.current?.replaceChildren();
    void (async () => {
      try {
        const p = await doc.getPage(shownPage);
        if (!active || !canvas.current) return;
        const base = p.getViewport({ scale: 1 }),
          viewport = p.getViewport({
            scale: (Math.max(width, 100) / base.width) * zoom,
          });
        const ratio = Math.min(window.devicePixelRatio || 1, 2),
          el = canvas.current;
        el.width = Math.floor(viewport.width * ratio);
        el.height = Math.floor(viewport.height * ratio);
        el.style.width = viewport.width + "px";
        el.style.height = viewport.height + "px";
        task = p.render({
          canvas: el,
          viewport,
          annotationMode: 0,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        });
        await task.promise;
        if (!active || !pageSurface.current) return;
        pageSurface.current.style.width = `${viewport.width}px`;
        pageSurface.current.style.height = `${viewport.height}px`;
        setLoading(false);
        try {
          let cached = pageText.current;
          if (!cached || cached.doc !== doc || cached.page !== shownPage) {
            cached = { doc, page: shownPage, content: p.getTextContent() };
            pageText.current = cached;
          }
          let content: Awaited<ReturnType<PDFPageProxy["getTextContent"]>>;
          try {
            content = await cached.content;
          } catch (error) {
            if (pageText.current === cached) pageText.current = null;
            throw error;
          }
          const { TextLayer } = await import("pdfjs-dist");
          if (!active || !textLayer.current) return;
          const target = document.createElement("div");
          target.className = "pdf-text-layer";
          target.style.setProperty(
            "--total-scale-factor",
            String(viewport.scale * viewport.userUnit),
          );
          layer = new TextLayer({
            textContentSource: content,
            container: target,
            viewport,
          });
          await layer.render();
          if (active && textLayer.current) {
            textLayer.current.replaceChildren(target);
            setText(
              content.items.map((i) => ("str" in i ? i.str : "")).join(" "),
            );
          }
        } catch {
          if (active) {
            setText("");
            setTextWarning(true);
          }
        }
      } catch (e) {
        if (active) {
          const expired = await authenticationExpired(
            e,
            expectedOwner,
            controller.signal,
          );
          if (!active) return;
          if (expired) {
            window.dispatchEvent(new Event("workbench-auth-expired"));
            return;
          }
          setError("page");
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
      controller.abort();
      task?.cancel();
      layer?.cancel();
    };
  }, [doc, shownPage, zoom, width, expectedOwner]);
  function handleReadingKey(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !doc ||
      loading ||
      !(event.target instanceof Element)
    )
      return;
    // Only the focused reading region owns these keys. Preserve native input,
    // button, link and inherited contenteditable keyboard behavior.
    const target = event.target;
    if (
      (target instanceof HTMLElement && target.isContentEditable) ||
      target.closest(
        'input, textarea, select, button, a[href], summary, [role="button"], [role="textbox"], [role="combobox"], [role="slider"]',
      )
    )
      return;
    const delta =
      event.key === "ArrowLeft" || event.key === "PageUp"
        ? -1
        : event.key === "ArrowRight" ||
            event.key === "PageDown" ||
            event.key === " "
          ? 1
          : 0;
    const next = shownPage + delta;
    if (!delta || next < 1 || next > doc.numPages) return;
    event.preventDefault();
    onPageChange(next);
  }
  function go() {
    const value = Number(jump);
    if (!doc || !Number.isInteger(value) || value < 1 || value > doc.numPages) {
      setJumpError(`请输入 1–${doc?.numPages || 1} 的页码。`);
      return;
    }
    setJumpError("");
    onPageChange(value);
  }
  return (
    <div className="pdf-workspace" data-preview-error={error || undefined}>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <strong>PDF 预览暂不可用</strong>
            <p className="danger">
              {error === "document" ? "原文件读取失败。" : "此页显示失败。"}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setRetry((value) => value + 1)}
          >
            <ControlIcon icon={RefreshCw} />
            重新读取
          </Button>
        </div>
      )}
      <div className="pdf-toolbar">
        <Button
          size="sm"
          variant="outline"
          disabled={!doc || shownPage === 1 || loading}
          onClick={() => onPageChange(shownPage - 1)}
          title="上一页（阅读区快捷键：← 或 PageUp）"
          aria-label="上一页"
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
          <span className="pdf-toolbar-text">上一页</span>
        </Button>
        <span aria-live="polite">
          {doc ? `${shownPage} / ${doc.numPages}` : error ? "读取失败" : "读取中"}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={!doc || shownPage === doc.numPages || loading}
          onClick={() => onPageChange(shownPage + 1)}
          title="下一页（阅读区快捷键：→、PageDown 或空格）"
          aria-label="下一页"
        >
          <span className="pdf-toolbar-text">下一页</span>
          <ChevronRight className="size-4" aria-hidden="true" />
        </Button>
        <form
          className="pdf-jump"
          onSubmit={(e) => {
            e.preventDefault();
            go();
          }}
        >
          <Input
            aria-label="跳转页码"
            type="number"
            min={1}
            max={doc?.numPages || 1}
            value={jump}
            onChange={(e) => setJump(e.target.value)}
            disabled={!doc}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={!doc || loading}
          >
            <ControlIcon icon={ArrowRight} />
            跳转
          </Button>
        </form>
        <Button
          size="sm"
          variant="ghost"
          disabled={!doc || loading || zoom <= 0.75}
          onClick={() => setZoom((z) => z - 0.25)}
          aria-label="缩小"
        >
          <ZoomOut className="size-4" aria-hidden="true" />
          <span className="pdf-toolbar-text">缩小</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!doc || loading || zoom >= 2}
          onClick={() => setZoom((z) => z + 0.25)}
          aria-label="放大"
        >
          <ZoomIn className="size-4" aria-hidden="true" />
          <span className="pdf-toolbar-text">放大</span>
        </Button>
        <details className="pdf-keyboard-help">
          <DisclosureSummary>键盘操作</DisclosureSummary>
          <span className="pdf-keyboard-hint">
            聚焦阅读区后：← / →、PageUp / PageDown 或空格翻页
          </span>
        </details>
      </div>
      <form
        className="pdf-search"
        onSubmit={(event) => {
          event.preventDefault();
          setSearchQuery(searchInput.trim().slice(0, 200));
          evidence?.onQuery(searchInput.trim());
          setSearchAttempt((value) => value + 1);
        }}
      >
        <label>
          {evidence ? "搜索课件文字或页码" : "搜索课件文字"}{" "}
          <Input
            value={searchInput}
            maxLength={200}
            onChange={(event) => {
              setSearchInput(event.target.value);
              if (evidence) {
                setSearchQuery("");
                evidence.onQuery(event.target.value.trim());
              }
            }}
            disabled={!doc}
          />
        </label>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!doc || !searchInput.trim()}
          aria-label="搜索"
        >
          <Search className="size-4" aria-hidden="true" />
          <span className="pdf-toolbar-text">搜索</span>
        </Button>
        {(searchQuery || (evidence && searchInput)) && (
          <Button type="button" size="sm" variant="ghost" onClick={clearSearch}>
            <ControlIcon icon={FilterX} />
            取消搜索
          </Button>
        )}
      </form>
      {searchQuery &&
        doc &&
        (searchResult?.doc !== doc ||
        searchResult.query !== searchQuery ||
        searchResult.attempt !== searchAttempt ? (
          <p role="status">正在搜索…</p>
        ) : (
          <div aria-live="polite">
            <p>
              {searchResult.failed
                ? "搜索未完成，请重试。"
                : searchResult.done
                  ? evidence
                    ? searchResult.limited
                      ? "已搜索前 " + searchResult.scanned + " 页。"
                      : "已搜索课件和讲解片段。"
                    : `搜索完成，找到 ${searchResult.pages.length} 个页面。${searchResult.limited ? `已搜索前 ${searchResult.scanned} 页，后续页面未搜索。` : ""}`
                  : `正在搜索，已检查 ${searchResult.scanned} 页。`}{" "}
              扫描图片中的文字可能无法搜索。
            </p>
            {evidence ? (
              <EvidenceResults
                evidence={evidence}
                query={searchQuery}
                hits={searchResult.previews}
                total={doc.numPages}
                current={shownPage}
              />
            ) : (
              <>
                <HitNavigation
                  current={shownPage}
                  pages={searchResult.pages}
                  onPick={onPageChange}
                />
                <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
                  {searchResult.pages.map((resultPage) => (
                    <Button
                      key={resultPage}
                      aria-current={
                        shownPage === resultPage ? "page" : undefined
                      }
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onPageChange(resultPage)}
                    >
                      <ControlIcon icon={FileText} />第 {resultPage} 页
                    </Button>
                  ))}
                </div>
              </>
            )}
          </div>
        ))}
      {jumpError && (
        <p role="alert" className="danger">
          {jumpError}
        </p>
      )}
      {textWarning && (
        <p role="status">页面已显示，但暂无法选中文字，可尝试重新加载。</p>
      )}
      <div
        className="pdf-pages"
        ref={container}
        role="region"
        aria-label={`${name} 阅读区`}
        tabIndex={0}
        onKeyDown={handleReadingKey}
      >
        {loading && <p className="pdf-loading">正在显示课件…</p>}
        <div className="pdf-page-surface" ref={pageSurface} hidden={!!error}>
          <canvas
            ref={canvas}
            role="img"
            aria-label={`${name} 第 ${shownPage} 页`}
          />
          <div
            ref={textLayer}
            aria-hidden="true"
            onMouseUp={evidence ? pickSelection : undefined}
            onTouchEnd={evidence ? pickSelection : undefined}
          />
        </div>
        <p className="sr-only">{error ? "" : text}</p>
      </div>
    </div>
  );
}
