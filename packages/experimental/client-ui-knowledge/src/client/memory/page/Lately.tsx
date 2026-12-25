/** 'Lately' on Summary: what was learned, changed, paused or forgotten, and where it came from. */
import type { ReactElement } from 'react'
import type { MemoryExplorerDeletionReceipt, MemoryExplorerFact, MemoryExplorerSnapshot } from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryIcon, type MemoryIconName } from '../design/icons.tsx'
import { formatDateTime } from '../state/local-time.ts'
import { formatMemoryDate } from './data.ts'
import css from './Summary.module.css'

/** One change to the memories. */
export interface LatelyEntry {
  readonly id: string
  readonly verb: 'latelyLearned' | 'latelyChanged' | 'latelyPaused' | 'latelyForgotten'
  readonly text: string
  readonly at: string
  readonly fact?: MemoryExplorerFact | undefined
  readonly receipt?: MemoryExplorerDeletionReceipt | undefined
}

const ICONS: Readonly<Record<LatelyEntry['verb'], MemoryIconName>> = {
  latelyLearned: 'plus', latelyChanged: 'pencil', latelyPaused: 'pause', latelyForgotten: 'trash-2',
}
const LIMIT = 6

/**
 * Collect the newest changes from the stored facts and deletion receipts.
 * @param t - translator.
 * @param facts - every loaded fact, replaced ones included.
 * @param receipts - stored deletion receipts.
 * @returns at most six entries, newest first.
 */
export function latelyEntries(
  t: KnowledgeTranslate,
  facts: readonly MemoryExplorerFact[],
  receipts: MemoryExplorerSnapshot['deletionReceipts'] = [],
): readonly LatelyEntry[] {
  const byId = new Map(facts.map(fact => [fact.id, fact]))
  const live = facts.filter(fact => fact.invalidAt === undefined && fact.archivedAt === undefined)
  const entries: LatelyEntry[] = live.map((fact) => {
    const before = fact.supersedesFactId === undefined ? undefined : byId.get(fact.supersedesFactId)
    if (fact.paused === true && fact.pausedAt !== undefined) {
      return { id: fact.id, verb: 'latelyPaused', text: fact.statement, at: fact.pausedAt, fact }
    }
    const at = fact.recordedFrom ?? fact.validFrom
    return before === undefined
      ? { id: fact.id, verb: 'latelyLearned', text: fact.statement, at, fact }
      : { id: fact.id, verb: 'latelyChanged', text: t('memory.summary.latelyFromTo', { before: before.statement, after: fact.statement }), at, fact }
  })
  // One deletion is listed once, however many facts it removed.
  const listed = new Set<string>()
  for (const item of receipts) {
    const receiptId = item.receipt.deletionReceiptId
    if (receiptId !== undefined) {
      if (listed.has(receiptId)) continue
      listed.add(receiptId)
    }
    const count = item.receipt.purgedFactsCount
    entries.push({
      id: `forgot:${item.factId}`,
      verb: 'latelyForgotten',
      text: count === 1 ? t('memory.summary.memoryOne') : t('memory.summary.memoriesCount', { count }),
      at: item.at,
      receipt: item.receipt,
    })
  }
  return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, LIMIT)
}

/**
 * Render the newest changes. A row opens its memory or its deletion receipt; the source name opens the conversation.
 * @param props - translator, entries and navigation callbacks.
 * @returns the section.
 */
export function Lately({ t, entries, onOpenFact, onOpenReceipt, onOpenSource }: {
  readonly t: KnowledgeTranslate
  readonly entries: readonly LatelyEntry[]
  readonly onOpenFact: (factId: string) => void
  readonly onOpenReceipt: (receipt: MemoryExplorerDeletionReceipt) => void
  readonly onOpenSource?: ((sessionId: string, seq: number) => void) | undefined
}): ReactElement {
  return (
    <section className={css.lately} aria-label={t('memory.summary.lately')}>
      <h3 className={css.heading}>{t('memory.summary.lately')}</h3>
      {entries.length === 0 ? <p className={css.muted}>{t('memory.summary.latelyEmpty')}</p> : (
        <ul className={css.latelyList}>
          {entries.map((entry) => {
            const fact = entry.fact
            const source = fact?.sourceTitle
            return (
              <li key={entry.id} className={css.latelyRow}>
                <span className={css.latelyIcon} aria-hidden="true"><MemoryIcon name={ICONS[entry.verb]} size={16} /></span>
                <span className={css.latelyVerb}>{t(`memory.summary.${entry.verb}`)}</span>
                <button
                  type="button"
                  className={css.latelyText}
                  onClick={() => {
                    if (fact !== undefined) onOpenFact(fact.id)
                    else if (entry.receipt !== undefined) onOpenReceipt(entry.receipt)
                  }}
                >
                  {entry.text}
                </button>
                {fact !== undefined && source !== undefined && (onOpenSource === undefined
                  ? <span className={css.latelySource}>{source}</span>
                  : (
                    <button type="button" className={css.latelySource} onClick={() => { onOpenSource(fact.sourceSessionId, fact.sourceSeq) }}>
                      {source}
                    </button>
                  ))}
                <time className={css.latelyTime} dateTime={entry.at} title={formatDateTime(entry.at)}>{formatMemoryDate(t, entry.at)}</time>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
