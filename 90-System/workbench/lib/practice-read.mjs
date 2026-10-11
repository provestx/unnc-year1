// Bound both the response headers and body, even if a transport ignores abort.
export async function readPracticeSession(
  id,
  {
    controller = new AbortController(),
    fetchImpl = fetch,
    timeoutMs = 15_000,
  } = {},
) {
  const { signal } = controller;
  if (signal.aborted) throw new DOMException("读取已取消", "AbortError");
  let timer, onAbort;
  const deadline = new Promise((_, reject) => {
    onAbort = () => reject(new DOMException("读取已取消", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      const error = new Error(
        "完整练习读取超时，已保留当前回答。请重新读取练习。",
      );
      error.name = "PracticeReadTimeoutError";
      reject(error);
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetchImpl(
          "/api/local/history/session?id=" + encodeURIComponent(id),
          { signal },
        );
        const value = await response.json();
        return { response, value };
      })(),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}
