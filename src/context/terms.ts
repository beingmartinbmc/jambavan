/** Split identifiers once for both the SQLite index and Markdown retrieval. */
export function identifierWords(value: string): string {
  return value.normalize('NFC')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/[_$]+/g, ' ').toLowerCase();
}

const stop = new Set('a an and are can do does for from how in is of on or the to we what where which why with'.split(' '));

export function terms(value: string, query = false): string[] {
  const words: string[] = identifierWords(value).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  if (!query) {
    // Keep complete spellings searchable even when the query loses its casing.
    for (const token of value.match(/[\p{L}\p{N}_$]+/gu) ?? []) {
      if (/[\p{Ll}\p{N}]\p{Lu}|\p{Lu}\p{Lu}\p{Ll}|[_$]/u.test(token)) words.push(token.toLowerCase());
    }
    return words;
  }
  const distinct = [...new Set(words)];
  const meaningful = distinct.filter(word => !stop.has(word));
  return (meaningful.length ? meaningful : distinct).slice(0, 64);
}
