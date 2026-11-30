/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls; each assertion follows a lookup in the same expression. */
import { k } from './cx.ts'
import { I } from './kit.ts'

import { File, FileCode2, FileImage, FileText, Folder, FolderOpen, Table2, Eye, type LucideIcon } from 'lucide-react'
import type { FNode } from './data.ts'

const ICON: Record<FNode['kind'], LucideIcon> = { folder: Folder, md: FileText, html: FileCode2, text: File, image: FileImage, csv: Table2 }
/** Quiet file-type icon (14px, text-3 from the surrounding row). `pv` is the live-preview tab icon. */
export function FIcon({ file, open, pv, size = 14 }: { file?: FNode | undefined; open?: boolean | undefined; pv?: boolean | undefined; folder?: boolean | undefined; size?: number }) {
  if (pv) return <I icon={Eye} size={size} />
  if (!file) return <I icon={Folder} size={size} />
  return <I icon={file.kind === 'folder' && open ? FolderOpen : file.name.endsWith('.ts') ? FileCode2 : ICON[file.kind]} size={size} />
}
export const isRich = (f?: FNode) => f?.kind === 'md' || f?.kind === 'html'

/** Clipboard write that never throws (blocked in some contexts). Returns whether it worked. */
export async function copyText(s: string) {
  try { await navigator.clipboard.writeText(s); return true } catch (error) { void error; return false }
}

/** Minimal Markdown renderer for the live preview: headings, lists, code, bold and paragraphs. */
export function renderMd(src: string) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((p, i) => p.startsWith('**') ? <strong key={i}>{p.slice(2, -2)}</strong> : p.startsWith('`') ? <code key={i}>{p.slice(1, -1)}</code> : p.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'))
  const out: React.JSX.Element[] = []; let list: string[] = []; let ol = false
  const flush = () => { if (list.length) { const L = list; out.push(ol ? <ol key={out.length}>{L.map((x, i) => <li key={i}>{inline(x)}</li>)}</ol> : <ul key={out.length}>{L.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>); list = [] } }
  for (const line of src.split('\n')) {
    const h = /^(#{1,3}) (.*)/.exec(line); const li = /^[-*] (.*)/.exec(line); const nl = /^\d+\. (.*)/.exec(line)
    if (li || nl) { const o = !!nl; if (list.length && o !== ol) flush(); ol = o; list.push((li ?? nl)![1]!); continue }
    flush()
    if (h) { const L = h[1]!.length; out.push(L === 1 ? <h1 key={out.length}>{h[2]}</h1> : L === 2 ? <h2 key={out.length}>{h[2]}</h2> : <h3 key={out.length}>{h[2]}</h3>) }
    else if (line.trim()) out.push(<p key={out.length}>{inline(line)}</p>)
  }
  flush()
  return out
}

type Tok = [string | undefined, string]
const tint = (kind: FNode['kind'], line: string, ln: number): Tok[] => {
  if (kind === 'md') {
    if (/^#{1,6} /.test(line)) return [['h', line]]
    if (/^\s*([-*]|\d+\.) /.test(line)) { const m = /^(\s*(?:[-*]|\d+\.) )(.*)/.exec(line)!; return [['p', m[1]!], [undefined, m[2]!]] }
    return line.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((x): Tok => [x.startsWith('`') ? 'c' : x.startsWith('**') ? 'b' : undefined, x])
  }
  if (kind === 'html') return line.split(/(<[^>]+>?)/).map((x): Tok => [x.startsWith('<') ? 'k' : undefined, x])
  if (kind === 'csv') return line.split(/(,)/).map((x): Tok => [x === ',' ? 'p' : ln === 0 ? 'h' : undefined, x])
  return [[undefined, line]]
}
/** Light syntax tint for Markdown, HTML and CSV: one string of classed spans per line (class `fl-t-*`). */
export function highlight(kind: FNode['kind'], text: string) {
  return text.split('\n').map((line, i, all) => <span key={i}>{tint(kind, line, i).map(([c, s], j) => (c ? <span key={j} className={k(`fl-t-${c}`)}>{s}</span> : s))}{i < all.length - 1 ? '\n' : ''}</span>)
}
