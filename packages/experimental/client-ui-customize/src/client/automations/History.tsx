/** The runs of one rule: time, duration, result in words, steps, why a run was skipped or refused, and links to what it made. */
import type { ReactNode } from 'react'
import { Button, EmptyState, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AutomationHistoryEntry } from '../controller.ts'
import type { CustomizeKey, CustomizeT } from '../locales.ts'
import { formatShortTime } from './format.ts'
import { detailWords, stepWords, toneOf } from './summary.tsx'
import css from '../Automations.module.css'

const { Disclosure } = kit

const OUTCOMES = ['running', 'succeeded', 'partial', 'failed', 'skipped', 'denied', 'pending-approval', 'cancelled'] as const
const STATUSES = ['done', 'failed', 'skipped', 'denied', 'pending-approval', 'delivered', 'deferred', 'dropped'] as const

/**
 * A run result in words.
 * @param t - copy.
 * @param run - run.
 * @returns the result.
 */
export function outcomeWords(t: CustomizeT, run: AutomationHistoryEntry): string {
  const known = OUTCOMES.find(outcome => outcome === run.outcome)
  if (known !== undefined) return t(`au.outcome.${known}`)
  return t(run.status === 'ok' ? 'succeeded' : 'failed')
}

/**
 * Format a recorded duration in milliseconds into plain time words.
 * @param t - copy.
 * @param ms - duration in milliseconds.
 * @returns readable duration such as `<1 s`, `4.2 s`, or `1m 15s`.
 */
export function durationWords(t: CustomizeT, ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return t('au.durationSubSec')
  if (ms < 60_000) {
    const seconds = Math.round(ms / 100) / 10
    return t('au.durationSec', { n: String(seconds) })
  }
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1000)
  return seconds === 0
    ? t('au.durationMin', { m: String(minutes) })
    : t('au.durationMinSec', { m: String(minutes), s: String(seconds) })
}

function statusWords(t: CustomizeT, status: string): string {
  const known = STATUSES.find(candidate => candidate === status)
  return known === undefined ? status : t(`au.status.${known}` satisfies CustomizeKey)
}

/**
 * Render the run history with result in words, duration, and time.
 * @param props - copy, runs newest first, the rule's zone, and the session opener.
 * @returns the list or its empty state.
 */
export function RunHistory({ t, runs, timeZone, onOpenSession }: {
  readonly t: CustomizeT
  readonly runs: readonly AutomationHistoryEntry[]
  readonly timeZone?: string | undefined
  /** Absent where no Session can be opened. */
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
}): ReactNode {
  if (runs.length === 0) return <EmptyState compact illustration="history" title={t('au.last.never')} body={t('notRunYet')} />
  return (
    <ul className={css.runs} aria-label={t('runHistory')}>
      {runs.map(run => (
        <li key={run.id} className={css.runItem}>
          <Disclosure summary={(
            <span className={css.runHead}>
              <span className={css.dot} data-tone={toneOf(run.outcome ?? run.status)} />
              <span className={css.runResult}>
                {outcomeWords(t, run)}{run.manual === true ? ` · ${t('au.manualRun')}` : ''}
              </span>
              {run.durationMs !== undefined && <span className={css.runDuration}>{durationWords(t, run.durationMs)}</span>}
              <span className={css.runTime}>{formatShortTime(run.at, timeZone)}</span>
            </span>
          )}>
            {run.reason !== undefined && run.reason !== '' && <p className={css.note}>{t('au.why', { reason: run.reason })}</p>}
            {(run.receipts ?? []).length === 0 ? <p className={css.note}>{t('autoNoReceipts')}</p> : (
              <ol className={css.receipts}>
                {(run.receipts ?? []).map(receipt => (
                  <li key={receipt.index} className={css.receipt}>
                    <span className={css.dot} data-tone={toneOf(receipt.status)} />
                    <span className={css.grow}>
                      <span>{t('au.step', { n: receipt.index + 1 })} · {stepWords(t, receipt.kind)} · {statusWords(t, receipt.status)}</span>
                      {receipt.detail !== undefined && receipt.detail !== '' && (
                        <span className={css.help}>{detailWords(t, receipt.detail)}</span>
                      )}
                    </span>
                    {receipt.durationMs !== undefined && (
                      <span className={css.meta}>{durationWords(t, receipt.durationMs)}</span>
                    )}
                    {receipt.sessionId !== undefined && onOpenSession !== undefined && (
                      <Button variant="ghost" size="xs" onClick={() => { onOpenSession(receipt.sessionId ?? '') }}>
                        {t('au.seeSession')}
                      </Button>
                    )}
                    {receipt.inboxItem !== undefined && receipt.status === 'pending-approval' && (
                      <Button variant="ghost" size="xs" onClick={() => { window.location.hash = '#/inbox' }}>
                        {t('au.seeInbox')}
                      </Button>
                    )}
                    {receipt.createdPageId !== undefined && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => { window.location.hash = `#/docs/${encodeURIComponent(receipt.createdPageId ?? '')}` }}
                      >
                        {t('au.seePage')}
                      </Button>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </Disclosure>
          {run.outcome === 'pending-approval' && (
            <Button variant="secondary" size="xs" onClick={() => { window.location.hash = '#/inbox' }}>{t('au.answer')}</Button>
          )}
        </li>
      ))}
    </ul>
  )
}
