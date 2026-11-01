export function modelProviderName(
  value: unknown,
): "DeepSeek" | "OpenAI" | null {
  if (value === undefined || value === "deepseek") return "DeepSeek";
  if (value === "openai") return "OpenAI";
  return null;
}
