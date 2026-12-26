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
export function PdfReader({
  url,
  name,
  page,
  onPageChange,
  expectedOwner,
}: {
  url: string;
  name: string;
  page: number;
  onPageChange: (page: number, replace?: boolean) => void;
  expectedOwner?: string;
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
              .toLocaleLowerCase();
            // Bound private search text to this document and a small budget.
            if (
              cachedPages.pages.size < 100 &&
              cachedPages.characters + normalized.length <= 512 * 1024
            ) {
              cachedPages.pages.set(n, normalized);
              cachedPages.characters += normalized.length;
            }
          }
          if (normalized.includes(searchQuery.toLocaleLowerCase()))
            pages.push(n);
          scanned = n;
          if (n % 10 === 0)
            setSearchResult({
              doc,
              query: searchQuery,
              attempt: searchAttempt,
              pages: [...pages],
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
  const shownPage = clampPage(page, doc?.numPages || page);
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
    const observer = new ResizeObserver((entries) =>
      setWidth(entries[0].contentRect.width),
    );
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
    <div className="pdf-workspace">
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
          {doc ? `${shownPage} / ${doc.numPages}` : "读取中"}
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
          disabled={loading || zoom <= 0.75}
          onClick={() => setZoom((z) => z - 0.25)}
          aria-label="缩小"
        >
          <ZoomOut className="size-4" aria-hidden="true" />
          <span className="pdf-toolbar-text">缩小</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={loading || zoom >= 2}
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
          setSearchAttempt((value) => value + 1);
        }}
      >
        <label>
          搜索课件文字{" "}
          <Input
            value={searchInput}
            maxLength={200}
            onChange={(event) => setSearchInput(event.target.value)}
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
        {searchQuery && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setSearchQuery("");
              setSearchInput("");
              setSearchResult(null);
            }}
          >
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
                  ? `搜索完成，找到 ${searchResult.pages.length} 个页面。${searchResult.limited ? `已检查前 ${searchResult.scanned} 页，后续页面未搜索。` : ""}`
                  : `正在搜索，已检查 ${searchResult.scanned} 页。`}{" "}
              扫描图片中没有文字层时无法搜索。
            </p>
            {searchResult.pages.map((resultPage) => (
              <Button
                key={resultPage}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onPageChange(resultPage)}
              >
                <ControlIcon icon={FileText} />第 {resultPage} 页
              </Button>
            ))}
          </div>
        ))}
      {jumpError && (
        <p role="alert" className="danger">
          {jumpError}
        </p>
      )}
      {error && (
        <p role="alert" className="danger">
          {error === "document" ? "原文件读取失败。" : "此页显示失败。"}{" "}
          可重试，或使用原文件入口。
          <button type="button" onClick={() => setRetry((value) => value + 1)}>
            <ControlIcon icon={RefreshCw} />
            重新读取
          </button>
        </p>
      )}
      {textWarning && (
        <p role="status">
          页面已显示，但文字选择或无障碍文本暂不可用；可尝试重新读取。
        </p>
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
        <div className="pdf-page-surface" ref={pageSurface}>
          <canvas
            ref={canvas}
            role="img"
            aria-label={`${name} 第 ${shownPage} 页`}
          />
          <div ref={textLayer} aria-hidden="true" />
        </div>
        <p className="sr-only">{text}</p>
      </div>
    </div>
  );
}
