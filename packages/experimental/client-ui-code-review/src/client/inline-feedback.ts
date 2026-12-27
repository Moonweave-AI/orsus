/** Turn explicit Markdown findings into optional comments on visible new-side additions. */
import { hunkRows, renderedHunks } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReviewFiles } from '@moonweaveai/orsus-experimental-code-review/types'

interface Finding {
  readonly path: string
  readonly line: number
  readonly body: string
}

/**
 * Resolve one finding per changed line, preserving order. Unmatched lines remain in the full review only.
 * @param body - Edited Markdown without the publication header.
 * @param files - Differences for the same commit as the draft.
 * @returns Distinct, previewable new-side comments.
 */
export function inlineFeedback(body: string, files: ReviewFiles): readonly Finding[] {
  const byPath = new Map(files.files.map(file => [file.path, file]))
  const additions = new Map<string, Set<number>>()
  const comments: Finding[] = []
  let fence = ''
  const lines = body.split(/\r?\n/u)
  for (const [index, text] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(text)
    if (fence || marker) {
      if (!fence) fence = marker?.[1] ?? ''
      else if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = ''
      continue
    }
    const finding = /^- \[(P[0-3])\] `([^`:\r\n]+):([1-9][0-9]*)` (\S.*)$/u.exec(text)
    if (!finding) continue
    const [, severity, path, position, evidence] = finding
    const next = lines[index + 1]
    if (!severity || !path || !evidence || (next?.trim() && !/^(?:- |#{1,6} |`{3,}|~{3,})/u.test(next))) continue
    const line = Number(position)
    if (!Number.isSafeInteger(line)) continue
    const file = byPath.get(path)
    if (!file || file.status === 'deleted' || file.diff.kind !== 'text' || file.diff.coarse) continue
    let available = additions.get(path)
    if (!available) {
      available = new Set()
      for (const hunk of renderedHunks(file.diff.hunks).hunks) {
        for (const row of hunkRows(hunk)) if (row.kind === 'add' && row.new !== undefined) available.add(row.new)
      }
      additions.set(path, available)
    }
    if (available.delete(line)) comments.push({ path, line, body: '[' + severity + '] ' + evidence })
  }
  return comments
}
