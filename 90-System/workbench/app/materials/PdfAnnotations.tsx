"use client";
import { DisclosureSummary } from "../../components/disclosure-summary";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  CONTRACT_VERSION,
  pdfAnnotationsSchema,
  uuid,
} from "../../lib/stage2-contracts";

const intakeResponse = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    intakeId: uuid,
    annotations: pdfAnnotationsSchema.nullable(),
  })
  .strict();
const materialResponse = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    materialVersionId: uuid,
    annotations: pdfAnnotationsSchema.nullable(),
  })
  .strict();
export function PdfAnnotations(
  props: (
    { intakeId: string; refreshKey: string } | { materialVersionId: string }
  ) & { originalId?: string },
) {
  function pageLink(page: number) {
    const label = "第 " + page + " 页";
    return props.originalId ? (
      <a
        className="underline underline-offset-2"
        href={
          "/api/local/v2/materials/original?originalId=" +
          encodeURIComponent(props.originalId) +
          "#page=" +
          page
        }
        target="_blank"
        rel="noopener noreferrer"
      >
        {label}
      </a>
    ) : (
      label
    );
  }
  const [loaded, setLoaded] = useState<{
    key: string;
    annotations: z.infer<typeof pdfAnnotationsSchema> | null;
  } | null>(null);
  const id = "intakeId" in props ? props.intakeId : props.materialVersionId,
    refresh = "refreshKey" in props ? props.refreshKey : "";
  const intake = "intakeId" in props;
  const scopeKey = `${intake ? "intake" : "material"}:${id}`;
  const annotations = loaded?.key === scopeKey ? loaded.annotations : null;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams(
      intake ? { intakeId: id } : { materialVersionId: id },
    );
    void fetch(
      `/api/local/v2/${intake ? "intake" : "materials"}/pdf-annotations?${query}`,
      {
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(45000),
        ]),
      },
    )
      .then(async (response) => {
        if (!response.ok) throw Error();
        const raw = await response.json();
        const value = intake
          ? intakeResponse.parse(raw)
          : materialResponse.parse(raw);
        if (
          ("intakeId" in value ? value.intakeId : value.materialVersionId) !==
          id
        )
          throw Error();
        if (!controller.signal.aborted)
          setLoaded({ key: scopeKey, annotations: value.annotations });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setLoaded({ key: scopeKey, annotations: null });
      });
    return () => controller.abort();
  }, [id, refresh, intake, scopeKey]);
  if (
    !annotations ||
    (!annotations.entries.length &&
      !annotations.handwritingPages.length &&
      !annotations.partial)
  )
    return null;
  return (
    <details className="intake-notice">
      <DisclosureSummary>PDF 批注与手写标记</DisclosureSummary>
      <p>以下文字来自 PDF 批注，不是讲义正文，也未用于生成题目。</p>
      {annotations.entries.length > 0 && (
        <ol>
          {annotations.entries.map((item, index) => (
            <li key={`${item.page}-${index}`}>
              <strong>{pageLink(item.page)}文字批注：</strong> {item.text}
            </li>
          ))}
        </ol>
      )}
      {annotations.handwritingPages.length > 0 && (
        <p>
          手写笔迹未转换为文字，请查看原件。
          <span className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
            {annotations.handwritingPages.map((page) => (
              <span key={page}>{pageLink(page)}</span>
            ))}
          </span>
        </p>
      )}
      {annotations.partial && <p>部分批注未能完整读取，请对照原件。</p>}
    </details>
  );
}
