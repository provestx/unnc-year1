"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ControlIcon } from "./control-icon";
import "./content-loading.css";

/** A content-shaped placeholder for initial reads, with one accessible status. */
export function ContentLoading({
  label,
  rows = 2,
  layout,
  onRetry,
  slowAfterMs = 8000,
}: {
  label: string;
  rows?: number;
  layout?: "records" | "table" | "cards" | "queue";
  onRetry?: () => void;
  slowAfterMs?: number;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), slowAfterMs);
    return () => window.clearTimeout(timer);
  }, [label, slowAfterMs]);
  return (
    <div className="content-loading" data-layout={layout} role="status">
      <span className="content-loading-label">{label}</span>
      <div aria-hidden="true" className="content-loading-rows">
        {Array.from({ length: rows }, (_, index) => (
          <div className="content-loading-row" key={index}>
            {(layout === "queue" || layout === "cards") && (
              <span className="content-loading-emblem" />
            )}
            <div className="content-loading-body">
              <span className="content-loading-line content-loading-title" />
              <span className="content-loading-line content-loading-meta" />
              {(layout === "records" || layout === "queue") && (
                <span className="content-loading-line content-loading-action" />
              )}
            </div>
          </div>
        ))}
      </div>
      {slow && (
        <div className="content-loading-slow">
          <p>加载时间比预期长。可以留在这里，或重试读取。</p>
          {onRetry && (
            <button type="button" onClick={onRetry}>
              <ControlIcon icon={RefreshCw} />
              重试
            </button>
          )}
        </div>
      )}
    </div>
  );
}
