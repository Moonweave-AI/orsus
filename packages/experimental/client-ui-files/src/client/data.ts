/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- Markup and handlers ported from the design lab stay single-expression lines; each assertion follows a lookup in the same expression. */
/** Pure helpers over the file list of the Space directory. */

import type { EntityOf } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { FileKind } from './kinds.ts'

export type FKind = FileKind
/** A file or folder entity from the workspace store; `by` is the agent that last wrote it. */
export type FNode = EntityOf<'file'>
/** Above this size the editor does not open a file in the browser. */
export const MAX_EDIT = 5 * 1048576
/** Dictionary key of the language label per file kind. */
export const LANG = { folder: 'langFolder', md: 'langMarkdown', html: 'langHtml', text: 'langText', image: 'langImage', csv: 'langCsv' } as const satisfies Record<FKind, string>
/** Dictionary key of the language label of a file: TypeScript for .ts, otherwise by kind. */
export const langOf = (f: FNode): (typeof LANG)[FKind] | 'langTypescript' => (f.name.endsWith('.ts') ? 'langTypescript' : LANG[f.kind])
/** Slash path of a node relative to the Files root, e.g. `src/auth/login.ts`. */
export const pathStr = (fs: FNode[], id: string | null) => pathOf(fs, id).map(f => f.name).join('/')
/** Kind from a file name for new files and renames. */
export const kindOf = (name: string): FKind => (/\.md$/i.test(name) ? 'md' : /\.html?$/i.test(name) ? 'html' : /\.csv$/i.test(name) ? 'csv' : /\.(png|jpe?g|gif|svg|webp)$/i.test(name) ? 'image' : 'text')
/** Ancestor folder ids of a node, nearest last. */
export const ancestors = (fs: FNode[], id: string): string[] => pathOf(fs, id).slice(0, -1).map(f => f.id)
/** Subsequence fuzzy score of `q` in `s` (higher is better, -1 = no match); rewards word starts and consecutive hits. */
export function fuzzy(q: string, s: string): number {
  q = q.toLowerCase(); s = s.toLowerCase(); let i = 0; let score = 0; let run = 0
  for (let j = 0; j < s.length && i < q.length; j++) { if (s[j] === q[i]) { run++; score += 1 + run + (j === 0 || '/._- '.includes(s[j - 1]!) ? 4 : 0); i++ } else run = 0 }
  return i === q.length ? score - s.length * 0.01 : -1
}
export const kids = (fs: FNode[], p: string | null) => fs.filter(f => f.parent === p)
export const pathOf = (fs: FNode[], id: string | null): FNode[] => { const out: FNode[] = []; let c = fs.find(f => f.id === id); while (c) { out.unshift(c); c = fs.find(f => f.id === c!.parent) } return out }
export const fmtSize = (n?: number) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)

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
