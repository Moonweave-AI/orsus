/** A source entry is a visible Markdown link. Its destination identifies it across automation runs. */
import { WorkspaceActionInvalid } from '@moonweaveai/orsus-experimental-workspace-domain'

function source(raw: string) {
  if (!/^https?:\/\/[^\s\\]+$/iu.test(raw) || !URL.canParse(raw)) return undefined
  const url = new URL(raw)
  if (url.username || url.password) return undefined
  const href = url.href.replaceAll('(', '%28').replaceAll(')', '%29')
  const params = new URLSearchParams()
  for (const [key, value] of url.searchParams) {
    if (!/^(?:utm_.+|fbclid|gclid)$/iu.test(key)) params.append(key, value)
  }
  url.search = params.toString()
  if (!url.hash.startsWith('#/')) url.hash = ''
  return { href, key: url.href.replaceAll('(', '%28').replaceAll(')', '%29') }
}

/**
 * @param existing - Current body of the authorized page.
 * @param items - Source links and their plain text labels in input order.
 * @returns Markdown lines to add, keeping the first label for each new source.
 * @throws WorkspaceActionInvalid before any write if a source URL is unusable.
 */
export function newSourceLines(existing: string, items: readonly { sourceUrl: string; text: string }[]): string[] {
  const known = new Set<string>()
  // Read link destinations independently of labels, which may themselves contain URLs.
  for (const [, target] of existing.matchAll(/\]\((https?:\/\/[^\s()]+)\)/giu)) {
    if (!target) continue
    const found = source(target)
    if (found) known.add(found.key)
  }
  for (const [raw] of existing.matchAll(/https?:\/\/[^\s<>"\]]+/giu)) {
    const found = source(raw)
    if (found) known.add(found.key)
    if (/[).,;!?，。；！？」）]$/u.test(raw)) {
      const bare = source(raw.slice(0, -1))
      if (bare) known.add(bare.key)
    }
  }
  const lines: string[] = []
  for (const item of items) {
    const entry = source(item.sourceUrl)
    if (!entry) throw new WorkspaceActionInvalid({ key: 'doc.invalid-source-url' })
    if (known.has(entry.key)) continue
    known.add(entry.key)
    const label = item.text.replace(/\s+/gu, ' ').replace(/[\\\[\]*_<>~`]/gu, '\\$&')
    lines.push('- [' + label + '](' + entry.href + ')')
  }
  return lines
}
