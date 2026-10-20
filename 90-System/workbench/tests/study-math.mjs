import { test } from "node:test";
import assert from "node:assert/strict";
import {
  splitStudyMath,
  renderStudyMath,
  normalizeMarkdownMath,
} from "../lib/study-math.ts";

test("all four math delimiters retain the exact original mixed-language source", () => {
  const text = String.raw`中文 $\frac{1}{2}$, \(x_i^2 + \alpha\),
$$\sqrt{x+1}$$
\[\sum_{i=1}^{n} x_i\]`;
  const parts = splitStudyMath(text);
  assert.equal(parts.map((part) => part.raw).join(""), text);
  const math = parts.filter((part) => part.expression !== undefined);
  assert.equal(math.length, 4);
  assert.deepEqual(
    math.map((part) => part.display),
    [false, false, true, true],
  );
  for (const part of math)
    assert.match(renderStudyMath(part.expression, part.display), /<math[ >]/);
});
test("currency, escaped dollars, code and unmatched delimiters remain literal", () => {
  for (const text of [
    String.raw`prices $5 and $10`,
    String.raw`\$x\$`,
    "`$x$`",
    "```tex\n$y$\n```",
    "~~~tex\n$x$\n~~~",
    "$not closed",
    "\\[not closed",
  ]) {
    const parts = splitStudyMath(text);
    assert.equal(parts.map((part) => part.raw).join(""), text);
    assert.equal(
      parts.filter((part) => part.expression !== undefined).length,
      0,
    );
  }
  assert.equal(
    splitStudyMath("$5 and $10, then $x$").filter(
      (part) => part.expression !== undefined,
    ).length,
    1,
  );
});
test("bad formulas, expansion loops and oversized input safely decline rendering", () => {
  for (const input of [
    "\\frac{1}{",
    "\\notARealCommand{x}",
    String.raw`\def\loop{\loop}\loop`,
    "x".repeat(4097),
  ])
    assert.equal(renderStudyMath(input), null);
  const many = "$x$ ".repeat(201);
  const parts = splitStudyMath(many);
  assert.equal(
    parts.filter((part) => part.expression !== undefined).length,
    200,
  );
  assert.equal(parts.map((part) => part.raw).join(""), many);
  renderStudyMath(String.raw`\gdef\secret{x}`);
  assert.equal(renderStudyMath(String.raw`\secret`), null);
});
test("untrusted math cannot enable HTML extensions or external image requests", () => {
  for (const input of [
    String.raw`\href{javascript:alert(1)}{x}`,
    String.raw`\includegraphics{https://example.com/x.png}`,
    String.raw`\htmlStyle{position:fixed}{x}`,
  ]) {
    const html = renderStudyMath(input) || "";
    assert.doesNotMatch(html, /<(?:a|img|script)\b|style="position:fixed/);
  }
});
test("Markdown delimiter conversion preserves code and supports TeX inline/display forms", () => {
  assert.equal(normalizeMarkdownMath(String.raw`中 \(x^2\) 文`), "中 $x^2$ 文");
  assert.match(normalizeMarkdownMath(String.raw`\[\sqrt{x}\]`), /\$\$\n\\sqrt/);
  const code = "`\\(x\\)`\n```tex\n\\[x\\]\n```";
  assert.equal(normalizeMarkdownMath(code), code);
  assert.equal(
    normalizeMarkdownMath("价格 $5 and $10, then $x$"),
    "价格 \\$5 and \\$10, then $x$",
  );
});
