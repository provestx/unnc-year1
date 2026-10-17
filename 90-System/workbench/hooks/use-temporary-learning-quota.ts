"use client";
import { useEffect, useState } from "react";

// Display only. The server checks its own clock and current quota on every send.
export function useTemporaryLearningQuota(until?: string): string {
  const [now, setNow] = useState(() => Date.now());
  const deadline = until ? Date.parse(until) : Number.NaN;
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [deadline]);
  if (!Number.isFinite(deadline) || deadline <= now) return "";
  const local = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(deadline);
  return `临时不限额至北京时间${local}，费用照常记录。`;
}
