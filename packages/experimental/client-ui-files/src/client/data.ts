/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- Markup and handlers ported from the design lab stay single-expression lines; each assertion follows a lookup in the same expression. */
/** Pure helpers over the file list of the Space directory. */

import type { EntityOf } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { FileKind } from './kinds.ts'

/** File kind alias matching the workspace file entity kind. */
export type FKind = FileKind
/** A file or folder entity from the workspace store; `by` is the agent that last wrote it. */
export type FNode = EntityOf<'file'>
/** Above this byte size the editor and inline upload match the Host `maxInlineBytes` limit (1.5 MB). */
export const MAX_EDIT = 1_500_000
/** Dictionary key of the language label per file kind. */
export const LANG = { folder: 'langFolder', md: 'langMarkdown', html: 'langHtml', text: 'langText', image: 'langImage', csv: 'langCsv' } as const satisfies Record<FKind, string>
/** Extended language dictionary keys inferred from file extensions. */
export type LangKey =
  | (typeof LANG)[FKind]
  | 'langTypescript'
  | 'langTsx'
  | 'langJavascript'
  | 'langJsx'
  | 'langJson'
  | 'langCss'
  | 'langPython'
  | 'langShell'
  | 'langYaml'
const EXT_LANG: Readonly<Record<string, LangKey>> = {
  ts: 'langTypescript',
  mts: 'langTypescript',
  cts: 'langTypescript',
  tsx: 'langTsx',
  js: 'langJavascript',
  mjs: 'langJavascript',
  cjs: 'langJavascript',
  jsx: 'langJsx',
  json: 'langJson',
  css: 'langCss',
  py: 'langPython',
  sh: 'langShell',
  bash: 'langShell',
  zsh: 'langShell',
  yml: 'langYaml',
  yaml: 'langYaml',
  md: 'langMarkdown',
  markdown: 'langMarkdown',
  html: 'langHtml',
  htm: 'langHtml',
  csv: 'langCsv',
}
/**
 * Dictionary key of the language label of a file inferred from its extension, falling back to its kind.
 * @param f - file node.
 * @returns locale key for the language label.
 */
export const langOf = (f: Pick<FNode, 'kind' | 'name'>): LangKey => {
  if (f.kind === 'folder' || f.kind === 'image') return LANG[f.kind]
  const dot = f.name.lastIndexOf('.')
  const ext = dot > 0 ? f.name.slice(dot + 1).toLowerCase() : ''
  return EXT_LANG[ext] ?? LANG[f.kind]
}
/**
 * Slash path of a node relative to the Files root, e.g. `src/auth/login.ts`.
 * @param fs - flat list of file nodes.
 * @param id - target node id, or null for the root.
 * @returns slash-separated relative path.
 */
export const pathStr = (fs: FNode[], id: string | null): string => pathOf(fs, id).map(f => f.name).join('/')
/**
 * Kind from a file name for new files and renames.
 * @param name - file name with extension.
 * @returns inferred file kind.
 */
export const kindOf = (name: string): FKind => (/\.md$/i.test(name) ? 'md' : /\.html?$/i.test(name) ? 'html' : /\.csv$/i.test(name) ? 'csv' : /\.(png|jpe?g|gif|svg|webp)$/i.test(name) ? 'image' : 'text')
/**
 * Ancestor folder ids of a node, nearest last.
 * @param fs - flat list of file nodes.
 * @param id - target node id.
 * @returns ancestor folder ids from root downward.
 */
export const ancestors = (fs: FNode[], id: string): string[] => pathOf(fs, id).slice(0, -1).map(f => f.id)
/**
 * Subsequence fuzzy score of `q` in `s` (higher is better, -1 = no match); rewards word starts and consecutive hits.
 * @param q - search query.
 * @param s - candidate string.
 * @returns match score, or -1 when `q` is not a subsequence of `s`.
 */
export function fuzzy(q: string, s: string): number {
  q = q.toLowerCase(); s = s.toLowerCase(); let i = 0; let score = 0; let run = 0
  for (let j = 0; j < s.length && i < q.length; j++) { if (s[j] === q[i]) { run++; score += 1 + run + (j === 0 || '/._- '.includes(s[j - 1]!) ? 4 : 0); i++ } else run = 0 }
  return i === q.length ? score - s.length * 0.01 : -1
}
/**
 * Direct children of a folder in `fs`.
 * @param fs - flat list of file nodes.
 * @param p - parent folder id, or null for the root.
 * @returns child file nodes.
 */
export const kids = (fs: FNode[], p: string | null): FNode[] => fs.filter(f => f.parent === p)
/**
 * Node chain from the root down to `id`.
 * @param fs - flat list of file nodes.
 * @param id - target node id, or null for the root.
 * @returns ordered ancestor-to-target nodes.
 */
export const pathOf = (fs: FNode[], id: string | null): FNode[] => { const out: FNode[] = []; let c = fs.find(f => f.id === id); while (c) { out.unshift(c); c = fs.find(f => f.id === c!.parent) } return out }
/**
 * Human-readable byte size string, or empty string when omitted.
 * @param n - byte count.
 * @returns formatted size string.
 */
export const fmtSize = (n?: number): string => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)

/**
 * Next free copy name: "a copy.md", "a copy 2.md".
 * @param name - name of the original.
 * @param taken - whether a candidate name is already used in the folder.
 * @returns the first free name.
 */
export function copyName(name: string, taken: (candidate: string) => boolean): string {
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  let n = 1
  let out = `${base} copy${ext}`
  while (taken(out)) out = `${base} copy ${++n}${ext}`
  return out
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/iu
const AUDIO_EXT_RE = /\.(?:mp3|wav|ogg|m4a|flac|aac)$/iu
const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|mkv|avi|m4v)$/iu
const PDF_EXT_RE = /\.pdf$/iu
const OFFICE_EXT_RE = /\.(?:docx|xlsx|pptx)$/iu

/**
 * Select the in-app viewer for files which the text editor must not decode.
 * @param name - filename including its extension.
 * @returns the matching viewer, if any.
 */
export function binaryViewer(name: string): 'image' | 'audio' | 'video' | 'pdf' | 'office' | undefined {
  if (PDF_EXT_RE.test(name)) return 'pdf'
  if (OFFICE_EXT_RE.test(name)) return 'office'
  if (IMAGE_EXT_RE.test(name)) return 'image'
  if (AUDIO_EXT_RE.test(name)) return 'audio'
  if (VIDEO_EXT_RE.test(name)) return 'video'
  return undefined
}
