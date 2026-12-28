import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import type { Inputs, ScanProgress } from "../../lib/exams/contract";
import type { Client } from "./client";

export type Coverage = Omit<ScanProgress, "busy">;
export type SetPageTotal = (
  version: string,
  total?: number,
  coverage?: Coverage,
) => void;
export function PageChoice({
  client,
  courseId,
  source,
  choose,
  total,
  unread,
  setPageTotal,
}: {
  client: Client;
  courseId: string;
  source: Inputs["sources"][number];
  choose: (total?: number) => void;
  total?: number;
  unread?: number;
  setPageTotal: SetPageTotal;
}) {
  const { versionId, allPages } = source;

  useEffect(() => {
    if (total !== undefined) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setPageTotal(versionId, 0);
    }, 15000);
    client
      .get({ courseId, coverage: versionId }, controller.signal)
      .then(({ coverage }) => {
        if (!controller.signal.aborted) {
          const n = coverage.total;
          setPageTotal(
            versionId,
            Number.isInteger(n) && n > 0 && n <= 2000 ? n : 0,
            coverage,
          );
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setPageTotal(versionId, 0);
      });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [client, courseId, versionId, total, setPageTotal]);

  return (
    <div className="exam-page-choice">
      <small role="status">
        {total === undefined
          ? "正在读取页数…"
          : total === 0
            ? "页数未知，可手动填写"
            : (allPages ? "已全选 " : "共 ") + total + " 页"}
        {!!unread && " · 全文有 " + unread + " 页待 OCR 识别"}
      </small>
      {total !== undefined ? (
        <Button
          type="button"
          variant={allPages ? "ghost" : "outline"}
          onClick={() =>
            total || allPages
              ? choose(allPages ? undefined : total)
              : setPageTotal(versionId, undefined)
          }
        >
          {allPages ? "自定义页码" : total ? "全选页面" : "重试读取页数"}
        </Button>
      ) : (
        <span aria-hidden />
      )}
    </div>
  );
}
