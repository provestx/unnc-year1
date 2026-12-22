"use client";
import { createContext, useContext } from "react";

// Use the provider disclosed by the current authenticated session. Never
// keep provider data across accounts or guess a default for unknown values.
export const SessionModelProvider = createContext<unknown>(null);

export function ModelProviderName() {
  const name = useContext(SessionModelProvider);
  return (
    <>
      {name === "DeepSeek" || name === "OpenAI" ? name : "未确认的 AI 服务商"}
    </>
  );
}
