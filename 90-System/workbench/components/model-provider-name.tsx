"use client";
import { useEffect, useState } from "react";

export function ModelProviderName() {
  const [name, setName] = useState("未确认的 AI 服务商");
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/auth/me", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then((r) =>
        r.ok ? (r.json() as Promise<{ modelProvider?: unknown }>) : null,
      )
      .then((v) => {
        if (v?.modelProvider === "DeepSeek" || v?.modelProvider === "OpenAI")
          setName(v.modelProvider);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return <>{name}</>;
}
