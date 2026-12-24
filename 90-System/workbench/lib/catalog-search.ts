// Match display text only. Keep identifiers, filenames and stored titles unchanged.
function normalized(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase();
}

export function searchWords(query: string) {
  return normalized(query).split(/\s+/u).filter(Boolean);
}

export function matchesWords(
  words: string[],
  ...fields: (string | null | undefined)[]
) {
  if (!words.length) return true;
  const text = normalized(fields.join(" "));
  return words.every((word) => text.includes(word));
}
