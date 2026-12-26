// A binding control and the resulting shortage are different assertions.
// Keep both so each can be checked against its own final explanation.
function conclusion(text: string) {
  const claims = new Map<string, boolean | undefined>();
  function add(kind: string, positive: boolean) {
    claims.set(
      kind,
      claims.has(kind) && claims.get(kind) !== positive ? undefined : positive,
    );
  }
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

  const market = text.replace(
    /\b(?:consumer|producer|total|social|economic|trade|budget|welfare|fiscal|net|government|operating)(?:s['’]?|['’]s)?\s+surplus\b/gu,
    "",
  );
  if (
    /\bshortage\b|\bexcess demand\b|短缺|供不应求|超额需求|需求量?(?:超过|大于|高于)供[给应]量?/u.test(
      market,
    )
  )
    add("market", true);
  if (
    /\bsurplus\b|\bexcess supply\b|过剩|供过于求|超额供给|供[给应]量?(?:超过|大于|高于)需求/u.test(
      market,
    )
  )
    add("market", false);
  for (const m of market.matchAll(
    /\b((?:quantity )?demand(?:ed)?|(?:quantity )?suppl(?:y|ied)) exceeds? (?:quantity )?(demand(?:ed)?|suppl(?:y|ied))\b/gu,
  )) {
    if (m[1].includes("demand") !== m[2].includes("demand"))
      add("market", m[1].includes("demand"));
  }
  for (const m of text.matchAll(/\b(non[- ]?)?binding\b/gu))
    add("binding", !m[1]);
  if (/有约束力|具有约束性/u.test(text)) add("binding", true);
  if (/无约束力|非约束性/u.test(text)) add("binding", false);
  return claims;
}

// A translation is another assertion of the *same* facts, unlike a
// sequence of worked steps which may consider contrary hypotheses.
export function sameClaims(original: string, translation: string) {
  const claims = conclusion(original.toLowerCase());
  for (const [key, value] of conclusion(translation)) {
    const expected = claims.get(key);
    if (value !== undefined && expected !== undefined && value !== expected)
      return false;
  }
  return true;
}

export function consistentDirection(
  answer: string,
  steps: { text: string }[],
): boolean {
  const normalize = (text: string) =>
    text.normalize("NFKC").toLowerCase().replace(/[‐‑–]/gu, "-").trim();
  const result = normalize(answer);
  const pending = conclusion(result);
  if (!pending.size) return true;
  // Comparisons, discussion of distractors and named submarkets need
  // context beyond a single final step. Leave them to the full review.
  const ambiguous = [
    /\b(?:if|unless|when|either|or|but|whereas|while|instead|rather|versus|vs|initially|previously|case|scenario|first|then|before|after)\b/u,
    /\b(?:no|not|never|without|wrong|incorrect|false|may|might|could|would|possibly|eliminate[sd]?)\b|n['’]t\b/u,
    /\b(?:aggregate|individual|domestic|foreign|option|choice)\b|\b(?:market|good|firm|country) [a-z0-9]\b/u,
    /[?]|如果|若|可能|或者|或是|并不|不是|并非|没有|不会|不能|不具|不再|而非|错误|消除|原先|起初|随后|情形|情况|选项|市场[甲乙ab]|[甲乙]市场/u,
  ];
  for (let i = steps.length - 1; i >= 0 && pending.size; i--) {
    const text = normalize(steps[i].text);
    const both = result + " " + text;
    const claims = conclusion(text);
    for (const [key, value] of claims) {
      if (!pending.has(key)) continue;
      const expected = pending.get(key);
      pending.delete(key);
      if (value === undefined || expected === undefined || value === expected)
        continue;
      if (ambiguous.some((pattern) => pattern.test(both))) continue;
      if (
        /\bceiling\b|最高限价|价格上限/u.test(both) &&
        /\bfloor\b|最低限价|价格下限/u.test(both)
      )
        continue;
      return false;
    }
  }
  return true;
}
