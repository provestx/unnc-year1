// Only compare an explicit final conclusion. Earlier steps can describe a
// different state, a counterfactual or the cause of the final movement.
function conclusion(text: string) {
  const claims = new Set<string>();
  const add = (kind: string, positive: boolean) =>
    claims.add(kind + (positive ? "+" : "-"));
  for (const m of text.matchAll(
    /\b(quantity demanded|quantity supplied|demand|supply)\s+(?:will\s+)?(rises?|increase[sd]?|grows?|falls?|decrease[sd]?|decline[sd]?|drops?)\b/gu,
  ))
    add(m[1], /^(?:rise|increase|grow)/u.test(m[2]));
  const subjects: Record<string, string> = {
    需求量: "quantity demanded",
    供给量: "quantity supplied",
    供应量: "quantity supplied",
    需求: "demand",
    供给: "supply",
    供应: "supply",
  };
  for (const m of text.matchAll(
    /(需求量?|供给量?|供应量?)(?:将|会|将会)?(增加|上升|上涨|提高|减少|下降|下跌|降低)/gu,
  ))
    add(subjects[m[1]], /增加|上升|上涨|提高/u.test(m[2]));

  if (/\bshortage\b|\bexcess demand\b|短缺|供不应求/u.test(text))
    add("market", true);
  if (
    /(?:^|[.,:;。]\s*|\b(?:a|the|market|is|creates|causes|of|in) )surplus\b|\bexcess supply\b|过剩|供过于求/u.test(
      text,
    )
  )
    add("market", false);
  for (const m of text.matchAll(/\b(non[- ]?)?binding\b/gu))
    add("binding", !m[1]);
  if (/有约束力|具有约束性/u.test(text)) add("binding", true);
  if (/无约束力|非约束性/u.test(text)) add("binding", false);
  return claims.size === 1 ? [...claims][0] : undefined;
}

export function consistentDirection(
  answer: string,
  steps: { text: string }[],
): boolean {
  const normalize = (text: string) =>
    text.normalize("NFKC").toLowerCase().replace(/[‐‑–]/gu, "-").trim();
  const result = normalize(answer);
  const last = normalize(steps.at(-1)?.text ?? "");
  if (!last || !result) return true;
  const both = result + " " + last;
  // Comparisons, discussion of distractors and named submarkets need
  // context beyond a single final step. Leave them to the full review.
  const ambiguous = [
    /\b(?:if|unless|when|either|or|but|whereas|while|instead|rather|versus|vs|initially|previously|case|scenario|first|then|before|after)\b/u,
    /\b(?:no|not|never|without|wrong|incorrect|false|may|might|could|would|possibly|eliminate[sd]?)\b|n['’]t\b/u,
    /\b(?:aggregate|individual|domestic|foreign|option|choice)\b|\b(?:market|good|firm|country) [a-z0-9]\b/u,
    /[?]|如果|若|可能|或者|或是|并不|不是|并非|没有|不会|不能|不具|不再|而非|错误|消除|原先|起初|随后|情形|情况|选项|市场[甲乙ab]|[甲乙]市场/u,
  ];
  if (ambiguous.some((pattern) => pattern.test(both))) return true;
  if (
    /\bceiling\b|最高限价|价格上限/u.test(both) &&
    /\bfloor\b|最低限价|价格下限/u.test(both)
  )
    return true;
  const a = conclusion(result),
    b = conclusion(last);
  return !a || !b || a.slice(0, -1) !== b.slice(0, -1) || a === b;
}
