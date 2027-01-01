"use client";

import { lazyView } from "./lazy-view";

// A failed formula/Markdown dependency must not take down the course list,
// the upload workspace or the answer editor. Keep the source text readable.
export const StudyMarkdown = lazyView<
  Parameters<typeof import("./StudyMarkdown").StudyMarkdown>[0]
>(() => import("./StudyMarkdown").then((m) => ({ default: m.StudyMarkdown })), {
  retryImport: true,
  fallback: ({ children, retry }) => (
    <div>
      <button type="button" onClick={retry}>
        重新加载排版
      </button>
      <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {children}
      </div>
    </div>
  ),
});
