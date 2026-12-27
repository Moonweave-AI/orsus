/**
 * The bar and review dialog shown after an agent wrote the open page. The changes are the difference between the text
 * the agent replaced and the current text, block by block; undoing one writes the page with that block restored.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/AgentChanges
 */

import { useState, type ReactNode } from 'react'
import { Button, Dialog, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsT } from './locales.ts'
import { ago } from './people.ts'
import { parseBlocks, serializeBlocks, type Block, newBlockId } from './markdown.ts'
import type { AgentChange, Person } from './types.ts'
import css from './Docs.module.css'

const { PersonAvatar, useRemembered } = kit

/** One run of blocks: unchanged when `before` and `after` are the same list. */
export interface ChangeSegment {
  readonly changed: boolean
  readonly before: readonly Block[]
  readonly after: readonly Block[]
}

const keyOf = (block: Block): string => serializeBlocks([block])

/**
 * Split two texts into unchanged and replaced runs of blocks.
 * @param before - Markdown the agent replaced.
 * @param after - current Markdown.
 * @returns segments in page order.
 */
export function changeSegments(before: string, after: string): readonly ChangeSegment[] {
  return blockSegments(parseBlocks(before), parseBlocks(after))
}

/** Kinds whose row holds only its text, so the editor can show another version of it in place. */
const TEXT_KINDS: ReadonlySet<Block['type']> = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'bullet', 'num', 'todo', 'quote'])

/**
 * Give another version of the shown page the ids of the blocks already on screen, so the editor redraws only what
 * changed and the caret and selection stay.
 * @param shown - blocks on screen.
 * @param next - blocks of the version to show.
 * @returns `next` with kept ids for unchanged blocks and for text blocks changed in place.
 */
export function keepIds(shown: readonly Block[], next: readonly Block[]): Block[] {
  const taken = new Set(shown.map(block => block.id))
  return blockSegments(shown, next).flatMap(segment => segment.after.map((block, index) => {
    const old = segment.before[index]
    if (old !== undefined && (!segment.changed || (old.type === block.type && TEXT_KINDS.has(block.type)))) return { ...block, id: old.id }
    return taken.has(block.id) ? { ...block, id: newBlockId() } : block
  }))
}

/**
 * Split two block lists into unchanged and replaced runs of blocks.
 * @param a - prior blocks.
 * @param b - next blocks.
 * @returns segments in page order.
 */
export function blockSegments(a: readonly Block[], b: readonly Block[]): readonly ChangeSegment[] {
  const ak = a.map(keyOf), bk = b.map(keyOf)
  // Longest common subsequence lengths of the suffixes.
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  // Every index read is inside the table.
  const length = (i: number, j: number): number => Number(lcs[i]?.[j])
  for (const [i, row] of [...lcs.entries()].slice(0, a.length).reverse()) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      row[j] = ak[i] === bk[j] ? length(i + 1, j + 1) + 1 : Math.max(length(i + 1, j), length(i, j + 1))
    }
  }
  const out: { changed: boolean; before: Block[]; after: Block[] }[] = []
  const push = (changed: boolean, from: Block | undefined, to: Block | undefined): void => {
    let last = out.at(-1)
    if (last === undefined || last.changed !== changed) { last = { changed, before: [], after: [] }; out.push(last) }
    if (from !== undefined) last.before.push(from)
    if (to !== undefined) last.after.push(to)
  }
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && ak[i] === bk[j]) { push(false, a[i], b[j]); i += 1; j += 1 }
    else if (j >= b.length || (i < a.length && length(i + 1, j) >= length(i, j + 1))) { push(true, a[i], undefined); i += 1 }
    else { push(true, undefined, b[j]); j += 1 }
  }
  return out
}

/** Props of {@link AgentChangeBar}. */
export interface AgentChangeBarProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly docId: string
  readonly agent: Person
  readonly change: AgentChange
  /** Current Markdown of the page. */
  readonly text: string
  /**
   * Write the page with some changes undone.
   * @param text - the page Markdown to store.
   * @returns whether the Host stored it.
   */
  readonly onWrite: (text: string) => Promise<boolean>
}

/**
 * Offer review and undo of an agent's latest changes until the reader finishes with them.
 * @param props - the agent, the change, the current text and the write command.
 * @returns the bar, or nothing once reviewed.
 */
export function AgentChangeBar({ t, lang, now, docId, agent, change, text, onWrite }: AgentChangeBarProps): ReactNode {
  const [reviewed, setReviewed] = useRemembered(`docs.reviewed.${docId}`, '')
  const [open, setOpen] = useState(false)
  const [undone, setUndone] = useState<ReadonlySet<number>>(new Set())
  const segments = changeSegments(change.before, text)
  const changes = segments.flatMap((segment, index) => segment.changed ? [index] : [])
  if (reviewed === change.revisionId || changes.length === 0) return null
  const count = segments.reduce((sum, s) => sum + (s.changed ? Math.max(s.before.length, s.after.length) : 0), 0)
  const write = async (indexes: ReadonlySet<number>): Promise<void> => {
    if (indexes.size > 0) {
      const next = segments.flatMap((segment, index) => indexes.has(index) ? segment.before : segment.after)
      if (!await onWrite(serializeBlocks(next))) return
    }
    setOpen(false)
    setReviewed(change.revisionId)
  }
  const lines = (blocks: readonly Block[]): string => blocks.map(keyOf).join('\n')
  return (
    <div className={css.bar} role="status">
      <PersonAvatar id={agent.id} name={agent.name} kind={agent.kind} avatar={agent.avatar} size={18} presence />
      <span className={css.grow}>{t('bar.changes', { name: agent.name, count, when: ago(lang, change.at, now) })}</span>
      <Button variant="ghost" size="xs" onClick={() => { setOpen(true) }}>{t('bar.review')}</Button>
      <Button variant="ghost" size="xs" onClick={() => { void write(new Set(changes)) }}>{t('bar.undoAll')}</Button>
      {open ? (
        <Dialog
          title={t('review.title', { name: agent.name })}
          description={t('review.desc')}
          size="md"
          onClose={() => { setOpen(false) }}
          closeLabel={t('close')}
          footer={<>
            <Button variant="ghost" onClick={() => { setUndone(new Set(changes)) }}>{t('bar.undoAll')}</Button>
            <span className={css.grow} />
            <Button variant="primary" onClick={() => { void write(undone) }}>{t('review.finish')}</Button>
          </>}
        >
          <div className={css.chgList} role="list">
            {segments.map((segment, index) => {
              if (!segment.changed) return null
              const gone = undone.has(index)
              return (
                <div key={index} role="listitem" className={css.chg}>
                  <div className={css.diffBox}>
                    {segment.before.length === 0 ? null : <div className={css.diffLine} data-k="del"><span>−</span><span>{lines(segment.before)}</span></div>}
                    {segment.after.length === 0 ? null : <div className={css.diffLine} data-k="add"><span>+</span><span>{lines(segment.after)}</span></div>}
                  </div>
                  <div className={css.chgActions}>
                    {gone ? <span className={css.caption}>{t('review.undone')}</span> : null}
                    <Button variant="ghost" size="xs" onClick={() => {
                      const next = new Set(undone)
                      if (gone) next.delete(index)
                      else next.add(index)
                      setUndone(next)
                    }}>{t(gone ? 'review.keep' : 'undo')}</Button>
                  </div>
                </div>
              )
            })}
          </div>
        </Dialog>
      ) : null}
    </div>
  )
}
