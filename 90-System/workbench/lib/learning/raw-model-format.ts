// Only model business fields are captured; never transport metadata or prompts.
export function rawModelFormat(value: unknown) {
  let raw: string;
  try {
    raw = JSON.stringify(value, null, 2) ?? "null";
  } catch {
    raw = "[无法序列化此内容]";
  }
  return { raw: raw.slice(0, 4000), truncated: raw.length > 4000 };
}
