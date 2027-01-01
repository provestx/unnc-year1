import { memo, useMemo } from "react";
import { renderStudyMath, splitStudyMath } from "../lib/study-math";
import "./study-text.css";

export const StudyText = memo(function StudyText({
  children,
  focusableMath = true,
}: {
  children?: string | null;
  focusableMath?: boolean;
}) {
  const parts = useMemo(
    () =>
      splitStudyMath(children ?? "").map((part) => ({
        ...part,
        html:
          part.expression === undefined
            ? null
            : renderStudyMath(part.expression, part.display),
      })),
    [children],
  );
  return (
    <span className="study-text">
      {parts.map((part, index) =>
        part.html ? (
          <span
            key={index}
            className={`study-math${part.display ? " study-math-block" : ""}`}
            data-math-source={part.raw}
            tabIndex={focusableMath ? 0 : undefined}
            role="group"
            aria-label="数学公式"
            // Only bounded, untrusted-mode KaTeX output reaches this sink.
            dangerouslySetInnerHTML={{ __html: part.html }}
          />
        ) : (
          <span
            key={index}
            className={
              part.expression === undefined ? undefined : "study-math-fallback"
            }
          >
            {part.raw}
          </span>
        ),
      )}
    </span>
  );
});
