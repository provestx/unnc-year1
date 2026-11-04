// Capture only model business content, never transport headers or credentials.
const protectedKey =
  /^(?:authorization|cookie|headers|secret|api[_-]?key|access[_-]?token|password|system[_-]?prompt|developer[_-]?prompt)$/i;
const protectedText =
  /(?:system\s+prompt|developer\s+(?:message|instructions?)|api[ _-]?key|authorization\s*:|for every item, output answerid)/i;
const unparsed = new WeakMap<object, { raw: string; truncated: boolean }>();
export function rawModelFormat(value: unknown) {
  let raw: string;
  try {
    raw =
      JSON.stringify(
        value,
        (key, item) =>
          protectedKey.test(key) ||
          (typeof item === "string" && protectedText.test(item))
            ? "[受保护内容已隐藏]"
            : item,
        2,
      ) ?? "null";
  } catch {
    raw = "[无法序列化此内容]";
  }
  return { raw: raw.slice(0, 4000), truncated: raw.length > 4000 };
}
// WeakMap proves this fallback was made by the parser, not supplied by a model.
export function unparsedGradeOutput(content: string) {
  const value = { schemaVersion: "unnc-private-grade-v1", items: [] };
  unparsed.set(value, rawModelFormat(content));
  return value;
}
export function unparsedGradeDiagnostic(value: object) {
  return unparsed.get(value);
}
