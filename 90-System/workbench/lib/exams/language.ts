// The same confirmed field controls the preview, authoring and optional
// Chinese supplement. An explicit opt-out wins over a mention of "bilingual".
export function examLanguage(value: string) {
  const text = value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
  const noPair =
    /(?:不(?:需要|想要|用|要|必|加|做|含|带|提供|使用|采用)?|无需|无须|取消|拒绝|禁止|非|别|去掉)\s*(?:中英|英中|双语|翻译|补译|中文翻译)|\b(?:no|not|without|avoid|skip|non|never)(?: a| any| use| need for)?[ -]*(?:bilingual|translations?|chinese)\b/u.test(
      text,
    );
  const en =
    /(?:仅|只|全|纯)(?:限|需要|要|使用|用|保留|部用|提供)?\s*英[文语]|(?:不要|不用|无需|不需要|去掉|不含|禁止)\s*中文|\b(?:english[ -]only|only (?:in )?english|no chinese)\b|^(?:english|英[文语])$/u.test(
      text,
    );
  const zh =
    /(?:仅|只|全|纯)(?:限|需要|要|使用|用|保留|部用|提供)?\s*(?:中文|汉语)|(?:不要|不用|无需|不需要|去掉|不含|禁止)\s*英[文语]|\b(?:chinese[ -]only|only (?:in )?chinese|no english)\b|^(?:chinese|中文|汉语)$/u.test(
      text,
    );
  if (noPair)
    return zh ||
      (!en &&
        !/英[文语]|english/u.test(text) &&
        /中文|汉语|chinese only/u.test(text))
      ? "zh"
      : "en";
  if (
    en &&
    !zh &&
    !/(?:english only|全英文|只用英文)\s*(?:questions|题目|试题)/u.test(text)
  )
    return "en";
  if (zh && !en) return "zh";
  if (
    /\bbilingual\b|english\s*(?:and|[+&/])\s*chinese|chinese\s*(?:and|[+&/])\s*english|双语|中英|英中/u.test(
      text,
    )
  )
    return "bilingual";
  return en ? "en" : "custom";
}

export function withChinese(original: string | undefined, chinese?: string) {
  return chinese && original ? original + "\n" + chinese : (original ?? "");
}
