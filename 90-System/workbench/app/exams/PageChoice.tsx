import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Inputs } from "../../lib/exams/contract";
import type { Client } from "./client";

export function PageChoice({
  client,
  courseId,
  source,
  choose,
}: {
  client: Client;
  courseId: string;
  source: Inputs["sources"][number];
  choose: (total?: number) => void;
}) {
  const { versionId, allPages } = source;
  const [total, setTotal] = useState(allPages ? source.to : undefined);
  useEffect(() => {
    if (total !== undefined) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      setTotal(0);
    }, 15000);
    client
      .get({ courseId, coverage: versionId }, controller.signal)
      .then(({ coverage }) => {
        if (!controller.signal.aborted) {
          const n = coverage.total;
          setTotal(Number.isInteger(n) && n > 0 && n <= 2000 ? n : 0);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setTotal(0);
      });
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [client, courseId, versionId, total]);

  return (
    <div className="exam-page-choice">
      <small role="status">
        {total === undefined
          ? "正在读取页数…"
          : total === 0
            ? "页数未知，可手动填写"
            : (allPages ? "已全选 " : "共 ") + total + " 页"}
      </small>
      {total !== undefined && (
        <Button
          type="button"
          variant={allPages ? "ghost" : "outline"}
          onClick={() =>
            total ? choose(allPages ? undefined : total) : setTotal(undefined)
          }
        >
          {allPages ? "自定义页码" : total ? "全选页面" : "重试读取页数"}
        </Button>
      )}
    </div>
  );
}
