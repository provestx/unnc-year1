import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import type { Root, RootContent } from "hast";
import { normalizeMarkdownMath, studyMathOptions } from "../lib/study-math";
import "./study-text.css";

function mathNodes(afterRendering = false) {
  return (tree: Root) => {
    const pending: Array<Root | RootContent> = [tree];
    let formulas = 0;
    while (pending.length) {
      const node = pending.pop()!;
      if (node.type === "element") {
        const classes = node.properties.className;
        if (
          Array.isArray(classes) &&
          !afterRendering &&
          classes.includes("language-math")
        ) {
          const source = node.children
            .map((child) => (child.type === "text" ? child.value : ""))
            .join("");
          if (++formulas > 200 || source.length > 4096)
            node.properties.className = ["study-math-fallback"];
        }
        if (
          Array.isArray(classes) &&
          afterRendering &&
          classes.includes("katex-display")
        ) {
          node.properties.tabIndex = 0;
          node.properties.role = "group";
          node.properties.ariaLabel = "数学公式";
        }
      }
      if ("children" in node) pending.push(...node.children);
    }
  };
}

export function StudyMarkdown({
  children,
  components,
}: {
  children: string;
  components?: Components;
}) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[
        [mathNodes, false],
        [rehypeKatex, studyMathOptions],
        [mathNodes, true],
      ]}
      components={components}
    >
      {normalizeMarkdownMath(children)}
    </ReactMarkdown>
  );
}
