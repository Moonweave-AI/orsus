/** Local link analysis over explicit note selections. Link text never becomes a request. */
import { clip } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'

type Format = 'obsidian' | 'logseq' | 'siyuan'
type Citation = { source: string; target: string; line: number; quote: string; kind: string }

function vaultPath(source: string, raw: string): string | undefined {
  let path: string
  try {
    path = decodeURIComponent(raw)
  } catch (error) {
    if (error instanceof URIError) return undefined
    throw error
  }
  if (/^(?:[a-z][\w+.-]*:|\/)|[\\\0]/iu.test(path) || !/\.md$/iu.test(path)) return undefined
  const parts = source.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return undefined
    } else if (part !== '.') {
      if (part.startsWith('.') || !part) return undefined
      parts.push(part)
    }
  }
  return parts.join('/')
}

function* citations(format: Format, source: string, text: string): Generator<Citation> {
  let fence = ''
  for (const [index, original] of text.split(/\r?\n/u).entries()) {
    const line = format === 'logseq' ? original.replace(/^\s*- /u, '') : original
    const marker = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1]
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = ''
      continue
    }
    if (marker) {
      fence = marker
      continue
    }
    const visible = line.replace(/`[^`]*`/gu, match => ' '.repeat(match.length))
    const patterns = {
      obsidian: /\[\[([^\[\]|#]+)(?:[|#][^\[\]]*)?\]\]|\[[^\[\]]*\]\(([^()#]+)(?:#[^()]*)?\)/gu,
      logseq: /\[\[([^\[\]]+)\]\]|\(\(([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\)\)/giu,
      siyuan: /\(\((\d{14}-[a-z0-9]{7})(?:\s+(?:"[^"]*"|'[^']*'))?\)\)|siyuan:\/\/blocks\/(\d{14}-[a-z0-9]{7})\b/gu,
    }
    for (const match of visible.matchAll(patterns[format])) {
      if (visible[match.index - 1] === '\\') continue
      const raw = (match[1] ?? match[2])?.trim()
      if (!raw) continue
      const markdown = format === 'obsidian' && match[2] !== undefined
      const target = markdown ? vaultPath(source, raw) : raw
      if (!target) continue
      const kind = format === 'siyuan' || (format === 'logseq' && match[2]) ? 'block' : markdown ? 'path' : 'wiki'
      yield { source, target, kind, line: index + 1, quote: line.slice(Math.max(0, match.index - 60), match.index + 160) }
    }
  }
}

function pointsTo(format: Format, ref: Citation, focus: string, sources: string[], blocks: Set<string>) {
  if (ref.kind === 'block') return blocks.has(ref.target.toLowerCase())
  if (format === 'logseq') return ref.kind === 'wiki' && ref.target.toLowerCase() === focus.toLowerCase()
  if (ref.kind === 'path') return ref.target === focus
  const target = ref.target.replace(/\.md$/iu, '')
  const matches = sources.filter((name) => {
    const path = name.replace(/\.md$/iu, '')
    return path === target || path.endsWith('/' + target)
  })
  return matches.length === 1 && matches[0] === focus
}

/**
 * Read only the scoped input array. The first note is the focus and all selected notes supply cited edges.
 * @param format - Source markup.
 * @param selection - Authorized paths or IDs in focus-first order.
 * @param maxItems - Connection limit on sources and citations.
 * @param read - Fetch a selected document without following its links.
 * @returns Focus text, source list, directed references and matching backlinks within the selection.
 */
export async function noteGraph(
  format: Format, selection: string[], maxItems: number, read: (name: string, blocks?: Set<string>) => Promise<string>,
): Promise<{
  data: { title: string; path: string; text: string; sources: string[]; references: Citation[]; backlinks: Citation[] }
  more: boolean
}> {
  const sources = [...new Set(selection)]
  const focus = sources[0]
  if (!focus || sources.length > maxItems) {
    const local = { en: `Choose 1 to ${maxItems} notes.`, zh: `请选择 1 到 ${maxItems} 篇笔记。` }
    throw new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
  }
  const blocks = new Set<string>()
  const references: Citation[] = []
  const backlinks: Citation[] = []
  let text = ''
  let more = false
  for (const source of sources) {
    const body = await read(source, source === focus ? blocks : undefined)
    const excerpt = clip(body, 20_000)
    if (source === focus) {
      text = excerpt
      if (format === 'siyuan') {
        blocks.add(focus)
        for (const match of text.matchAll(/\{:[^{}\n]*?\sid="(\d{14}-[a-z0-9]{7})"[^{}\n]*\}/gu)) {
          if (match[1]) blocks.add(match[1])
        }
      }
    }
    if (body !== excerpt) more = true
    for (const ref of citations(format, source, excerpt)) {
      if (references.length < maxItems) references.push(ref)
      else more = true
      if (source !== focus && backlinks.length < maxItems && pointsTo(format, ref, focus, sources, blocks)) backlinks.push(ref)
      if (more && references.length === maxItems && backlinks.length === maxItems) break
    }
  }
  return { data: { title: focus, path: focus, text, sources, references, backlinks }, more }
}
