// A recoverable history archive is confirmed only by an authenticated readback.
// Keep the intent for retries so an uncertain response never creates a new write.
export function practiceArchiveIntent(id, opId) {
  return { id, opId, body: null };
}
export async function archivePracticeWithReadback(
  intent,
  { fetcher = fetch, timeoutMs = 20000 } = {},
) {
  async function request(path, init = {}) {
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(path, {
        ...init,
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "暂时无法操作练习记录");
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
  const read = async () => {
    const result = await request(
      "/api/local/history/session?id=" + encodeURIComponent(intent.id),
    );
    if (result.session?.id !== intent.id)
      throw new Error("未能确认这份练习记录，请重新打开");
    return result.session;
  };
  const capability = await request("/api/local/history/capabilities");
  if (capability.version !== 1 || capability.state !== "ready")
    throw new Error(
      capability.state === "migration-required"
        ? "回收站尚未完成升级，暂不能删除；练习记录仍保留。"
        : "暂时无法确认回收站状态，请稍后重试。",
    );
  const before = await read();
  if (before.archivedAt) return before;
  if (!intent.body)
    intent.body = {
      id: intent.id,
      opId: intent.opId,
      updatedAt: before.updatedAt,
      archiveVersion: before.archiveVersion || "",
      archived: true,
    };
  let writeError;
  try {
    await request("/api/local/history/archive", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(intent.body),
    });
  } catch (error) {
    writeError = error;
  }
  try {
    const after = await read();
    if (after.archivedAt) return after;
  } catch (error) {
    if (!writeError) writeError = error;
  }
  if (writeError) throw writeError;
  throw new Error("删除请求已提交，尚未回读确认。请重试确认；原始记录仍保留。");
}
