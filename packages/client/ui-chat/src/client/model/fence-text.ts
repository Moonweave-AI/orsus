/** Replace fenced blocks of a message with the text form their owner gives. */

/**
 * Rewrite the fences an owner can write as text; every other line stays as it is.
 * @param markdown - message source.
 * @param readable - the text form of one fence, or undefined to keep the fence.
 * @returns the rewritten source.
 */
export function readableFences(
  markdown: string, readable: (lang: string, code: string) => string | undefined,
): string {
  const lines = markdown.split('\n')
  const out: string[] = []
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? ''
    const open = /^ {0,3}(`{3,}|~{3,})\s*([\w-]*)/.exec(line)
    if (open === null) {
      out.push(line)
      continue
    }
    const [, fence = '', lang = ''] = open
    let end = at + 1
    while (end < lines.length && !(lines[end] ?? '').trim().startsWith(fence)) end++
    const text = lang === '' ? undefined : readable(lang, lines.slice(at + 1, end).join('\n'))
    if (text === undefined) out.push(...lines.slice(at, end + 1))
    else out.push(text)
    at = end
  }
  return out.join('\n')
}
