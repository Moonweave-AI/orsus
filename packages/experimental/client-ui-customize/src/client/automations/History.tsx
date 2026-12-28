/** The runs of one rule: time, duration, result in words, steps, why a run was skipped or refused, and links to what it made. */
import type { ReactNode } from 'react'
import { Button, EmptyState, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { ActionReceiptView, AutomationHistoryEntry } from '../controller.ts'
import type { OutcomeNotice } from '../outcome-notice.ts'
import type { CustomizeKey, CustomizeT } from '../locales.ts'
import { formatShortTime } from './format.ts'
import { detailWords, NOTHING_NEW, stepWords, toneOf } from './summary.tsx'
import css from '../Automations.module.css'

const { Disclosure } = kit

const OUTCOMES = ['running', 'succeeded', 'partial', 'failed', 'skipped', 'denied', 'pending-approval', 'cancelled'] as const
const STATUSES = ['done', 'failed', 'skipped', 'denied', 'pending-approval', 'delivered', 'deferred', 'dropped', 'working'] as const

/**
 * A run result in words.
 * @param t - copy.
 * @param run - run.
 * @returns the result.
 */
export function outcomeWords(t: CustomizeT, run: AutomationHistoryEntry): string {
  if (run.outcome === 'succeeded' && run.receipts?.some(
    receipt => receipt.detail === 'already-there' || receipt.detail?.startsWith(NOTHING_NEW) === true,
  ) === true) {
    return t('au.outcome.nothing-new')
  }
  const known = OUTCOMES.find(outcome => outcome === run.outcome)
  if (known !== undefined) return t(`au.outcome.${known}`)
  return t(run.status === 'ok' ? 'succeeded' : 'failed')
}

/** Report only a newly observed manual run. Scheduled or old runs do not confirm this request.
 * @param t - Translator.
 * @param result - Updated rule from the workspace action.
 * @param before - Runs visible before requesting execution.
 * @returns Status and optional Inbox shortcut.
 */
export function manualRunNotice(t: CustomizeT, result: unknown, before: readonly AutomationHistoryEntry[]): OutcomeNotice {
  if (typeof result === 'object' && result !== null && 'history' in result && Array.isArray(result.history)) {
    const history: readonly unknown[] = result.history
    for (const row of history) {
      if (typeof row !== 'object' || row === null || !('manual' in row) || row.manual !== true) continue
      if (!('id' in row) || typeof row.id !== 'string' || before.some(run => run.id === row.id) || !('outcome' in row)) continue
      const outcome = OUTCOMES.find(value => value === row.outcome)
      if (outcome === undefined) continue
      return {
        text: t(`au.outcome.${outcome}`),
        tone: outcome === 'succeeded' || outcome === 'running' ? 'success' : 'danger',
        openInbox: outcome === 'pending-approval',
      }
    }
  }
  return { text: t('au.runRequested') }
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

function receiptDetail(t: CustomizeT, receipt: ActionReceiptView): ReactNode {
  // Notification and page creation receipts store internal references in the legacy detail field.
  if (receipt.status === 'done' && (receipt.kind === 'notify' || receipt.kind === 'create-record')) return null
  const lowered = receipt.fullAccessRefused === true ? <span className={css.help}>{t('au.fullRefused')}</span> : null
  return receipt.detail ? <>{lowered}<span className={css.help}>{detailWords(t, receipt.detail)}</span></> : lowered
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
            {run.reason !== undefined && run.reason !== '' && <p className={css.note}>{t('au.why', { reason: detailWords(t, run.reason) })}</p>}
            {(run.receipts ?? []).length === 0 ? <p className={css.note}>{t('autoNoReceipts')}</p> : (
              <ol className={css.receipts}>
                {(run.receipts ?? []).map(receipt => (
                  <li key={receipt.index} className={css.receipt}>
                    <span className={css.dot} data-tone={toneOf(receipt.status)} />
                    <span className={css.grow}>
                      <span>{t('au.step', { n: receipt.index + 1 })} · {stepWords(t, receipt.kind)} · {statusWords(t, run.outcome === 'running' && receipt.status === 'delivered' ? 'working' : receipt.status)}</span>
                      {receiptDetail(t, receipt)}
                    </span>
                    {receipt.durationMs !== undefined && (
                      <span className={css.meta}>{durationWords(t, receipt.durationMs)}</span>
                    )}
                    {receipt.sessionId !== undefined && onOpenSession !== undefined && (
                      <Button variant="ghost" size="xs" onClick={() => { onOpenSession(receipt.sessionId ?? '') }}>
                        {t('au.seeSession')}
                      </Button>
                    )}
                    {receipt.kind === 'notify' && receipt.status === 'done' && (
                      <Button variant="ghost" size="xs" onClick={() => { window.location.hash = '#/inbox' }}>
                        {t('openInboxAction')}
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
