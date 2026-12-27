/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- Markup and handlers ported from the design lab stay single-expression lines and return state-setter calls; each assertion follows a lookup in the same expression. */
import { k } from './cx.ts'
import { I } from './kit.ts'

import { File, FileCode2, FileImage, FileText, Folder, FolderOpen, Table2, Eye, type LucideIcon } from 'lucide-react'
import type { FNode } from './data.ts'

const ICON: Record<FNode['kind'], LucideIcon> = { folder: Folder, md: FileText, html: FileCode2, text: File, image: FileImage, csv: Table2 }
const CODE_EXT = /\.(?:tsx?|jsx?|mjs|cjs|json|css|py|sh|bash|zsh|ya?ml)$/i
/** Quiet file-type icon (14px, text-3 from the surrounding row). `pv` is the live-preview tab icon. */
export function FIcon({ file, open, pv, size = 14 }: { file?: Pick<FNode, 'name' | 'kind'> | undefined; open?: boolean | undefined; pv?: boolean | undefined; folder?: boolean | undefined; size?: number }) {
  if (pv) return <I icon={Eye} size={size} />
  if (!file) return <I icon={Folder} size={size} />
  return <I icon={file.kind === 'folder' && open ? FolderOpen : file.kind !== 'folder' && CODE_EXT.test(file.name) ? FileCode2 : ICON[file.kind]} size={size} />
}
export const isRich = (f?: FNode) => f?.kind === 'md' || f?.kind === 'html'

/**
 * Clipboard write that never throws (blocked in some contexts).
 * @param s - text to copy to the system clipboard.
 * @returns whether the clipboard write succeeded.
 */
export async function copyText(s: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(s); return true } catch (error) { void error; return false }
}

/**
 * Resolve a browser download MIME type for a workspace file node.
 * @param file - target file node.
 * @returns MIME type string.
 */
export function mimeOf(file: FNode): string {
  switch (file.kind) {
    case 'md': return 'text/markdown;charset=utf-8'
    case 'html': return 'text/html;charset=utf-8'
    case 'csv': return 'text/csv;charset=utf-8'
    default: return /\.json$/i.test(file.name) ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8'
  }
}

/**
 * Trigger a real browser Blob download for one file.
 * @param name - downloaded filename.
 * @param content - UTF-8 text or a prepared Blob.
 * @param mime - content MIME type.
 * @returns true when the browser download anchor was dispatched.
 */
export function downloadBlob(name: string, content: string | Blob, mime = 'text/plain;charset=utf-8'): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false
  }
  try {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    if (typeof URL.revokeObjectURL === 'function') {
      window.setTimeout(() => { URL.revokeObjectURL(url) }, 1_000)
    }
    return true
  } catch (_downloadFailed) {
    return false
  }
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
type Pattern = readonly [string, RegExp]

const JS_PAT: readonly Pattern[] = [
  ['m', /\/\/.*|\/\*.*?\*\//y],
  ['s', /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/y],
  ['k', /\b(?:import|export|from|const|let|var|function|return|if|else|for|while|switch|case|default|break|continue|class|extends|interface|type|enum|async|await|try|catch|finally|throw|new|typeof|keyof|readonly|as|in|of|true|false|null|undefined|void)\b/y],
  ['n', /\b\d+(?:\.\d+)?\b/y],
]
const JSON_PAT: readonly Pattern[] = [
  ['k', /"(?:[^"\\]|\\.)*"(?=\s*:)/y],
  ['s', /"(?:[^"\\]|\\.)*"/y],
  ['h', /\b(?:true|false|null)\b/y],
  ['n', /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y],
]
const CSS_PAT: readonly Pattern[] = [
  ['m', /\/\*.*?\*\//y],
  ['s', /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/y],
  ['k', /@[a-z-]+|[a-z-]+(?=\s*:)/y],
  ['n', /#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms|fr)?\b/y],
]
const PY_PAT: readonly Pattern[] = [
  ['m', /#.*/y],
  ['s', /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/y],
  ['k', /\b(?:def|class|return|if|elif|else|for|while|in|not|and|or|import|from|as|try|except|finally|raise|with|pass|break|continue|lambda|yield|async|await|True|False|None)\b/y],
  ['n', /\b\d+(?:\.\d+)?\b/y],
]
const SH_PAT: readonly Pattern[] = [
  ['m', /#.*/y],
  ['s', /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/y],
  ['c', /\$\{?[A-Za-z_]\w*\}?/y],
  ['k', /\b(?:if|then|else|elif|fi|for|do|done|while|case|esac|in|function|local|export|return|exit|echo|set)\b/y],
]
const YAML_PAT: readonly Pattern[] = [
  ['m', /#.*/y],
  ['s', /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/y],
  ['h', /\b(?:true|false|null|yes|no)\b/y],
  ['n', /-?\b\d+(?:\.\d+)?\b/y],
]
const SQL_PAT: readonly Pattern[] = [
  ['m', /--.*|\/\*.*?\*\//y],
  ['s', /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/y],
  ['k', /\b(?:SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|DROP|ALTER|JOIN|LEFT|RIGHT|INNER|OUTER|ON|GROUP|BY|ORDER|ASC|DESC|LIMIT|OFFSET|HAVING|UNION|ALL|AS|AND|OR|NOT|NULL|IS|IN|EXISTS|DISTINCT|CASE|WHEN|THEN|ELSE|END|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|COUNT|SUM|AVG|MIN|MAX)\b/iy],
  ['n', /\b\d+(?:\.\d+)?\b/y],
]

const scan = (line: string, patterns: readonly Pattern[]): Tok[] => {
  const out: Tok[] = []
  let i = 0
  let plain = ''
  const flush = () => { if (plain) { out.push([undefined, plain]); plain = '' } }
  while (i < line.length) {
    let hit: Tok | null = null
    for (const [cls, re] of patterns) {
      re.lastIndex = i
      const m = re.exec(line)
      if (m && m.index === i && m[0].length > 0) { hit = [cls, m[0]]; break }
    }
    if (hit) { flush(); out.push(hit); i += hit[1].length }
    else { plain += line[i]!; i++ }
  }
  flush()
  return out.length > 0 ? out : [[undefined, line]]
}

const extOf = (name?: string): string => {
  if (!name) return ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

const tint = (kind: FNode['kind'], line: string, ln: number, ext: string): Tok[] => {
  if (kind === 'md' || ext === 'md' || ext === 'mdx' || ext === 'markdown') {
    if (/^#{1,6} /.test(line)) return [['h', line]]
    if (/^\s*```/.test(line)) return [['c', line]]
    if (/^\s*([-*]|\d+\.) /.test(line)) { const m = /^(\s*(?:[-*]|\d+\.) )(.*)/.exec(line)!; return [['p', m[1]!], [undefined, m[2]!]] }
    return line.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((x): Tok => [x.startsWith('`') ? 'c' : x.startsWith('**') ? 'b' : undefined, x])
  }
  if (kind === 'html' || ext === 'html' || ext === 'htm') return line.split(/(<[^>]+>?)/).map((x): Tok => [x.startsWith('<') ? 'k' : undefined, x])
  if (kind === 'csv' || ext === 'csv' || ext === 'tsv') return line.split(ext === 'tsv' ? /(\t)/ : /(,)/).map((x): Tok => [x === ',' || x === '\t' ? 'p' : ln === 0 ? 'h' : undefined, x])
  if (ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts' || ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return scan(line, JS_PAT)
  if (ext === 'json') return scan(line, JSON_PAT)
  if (ext === 'css' || ext === 'scss') return scan(line, CSS_PAT)
  if (ext === 'py') return scan(line, PY_PAT)
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh') return scan(line, SH_PAT)
  if (ext === 'sql') return scan(line, SQL_PAT)
  if (ext === 'yml' || ext === 'yaml') {
    const m = /^(\s*(?:-\s+)?)([^:#\s][^:#]*)(:)(.*)$/.exec(line)
    if (m) return [[undefined, m[1]!], ['k', m[2]!], ['p', m[3]!], ...scan(m[4]!, YAML_PAT)]
    return scan(line, YAML_PAT)
  }
  return [[undefined, line]]
}
/**
 * Light syntax tint for Markdown, HTML, CSV and common code/config formats: one span per line (classes `fl-t-*`).
 * @param kind - file kind from the workspace entity.
 * @param text - full file contents.
 * @param name - optional file name used to refine syntax highlighting by extension.
 * @returns syntax-highlighted line elements.
 */
export function highlight(kind: FNode['kind'], text: string, name?: string) {
  const ext = extOf(name)
  return text.split('\n').map((line, i, all) => <span key={i}>{tint(kind, line, i, ext).map(([c, s], j) => (c ? <span key={j} className={k(`fl-t-${c}`)}>{s}</span> : s))}{i < all.length - 1 ? '\n' : ''}</span>)
}
