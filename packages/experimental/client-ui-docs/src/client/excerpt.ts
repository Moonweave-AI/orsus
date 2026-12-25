/**
 * Plain words for a page card: recorded excerpts carry Markdown marks and often open with the page's own title.
 * @param excerpt - recorded excerpt, possibly flattened onto one line.
 * @param title - title of the page.
 * @returns the excerpt without marks and without a leading repeat of the title, or an empty string.
 */
export function cardExcerpt(excerpt: string, title: string): string {
  const plain = excerpt
    .replace(/```[\s\S]*?(?:```|$)/gu, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, ' ')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/gu, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/(^|\s)(?:#{1,6}|>|(?:[-*+]\s+)?\[[ xX]?\]|[-*+])(?=\s|$)/gu, '$1')
    .replace(/[*~`]|__/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  for (const name of [title.trim(), title.split('·')[0]?.trim() ?? '']) {
    if (name === '' || !plain.toLowerCase().startsWith(name.toLowerCase())) continue
    const rest = plain.slice(name.length)
    // A sentence that merely begins with the title goes on in lower case and stays whole.
    if (rest === '' || /^\s+[^\p{Ll}\s]/u.test(rest)) return rest.trim()
  }
  return plain
}
