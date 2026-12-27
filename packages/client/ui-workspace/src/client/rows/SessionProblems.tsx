/**
 * The line under the Session list that says how many stored Sessions could not be read, with a panel naming each one.
 * It reads only the list problems and the titles already known for those Sessions; nothing is deleted or repaired.
 */

import { useEffect, useState } from 'react'
import { Button, Modal, writeClipboard } from '@moonweaveai/orsus-client-ui-primitives'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionProblemActions, WorkspaceBrowserProps } from '../contract/slots.ts'
import css from './SessionProblems.module.css'

type ProblemReason = NonNullable<NonNullable<SessionListState['problems']>['entries']>[number]['reason']

const REASONS = {
  denied: 'problems.reason.denied',
  busy: 'problems.reason.busy',
  io: 'problems.reason.io',
  empty: 'problems.reason.empty',
  damaged: 'problems.reason.damaged',
  unsupported: 'problems.reason.unsupported',
  duplicate: 'problems.reason.duplicate',
  misplaced: 'problems.reason.misplaced',
  'mixed-encoding': 'problems.reason.mixedEncoding',
  'legacy-layout': 'problems.reason.legacyLayout',
} as const satisfies Record<ProblemReason, string>

/** Titles the client already holds for the affected Sessions, in entry order. */
function knownTitles(state: SessionListState): (string | undefined)[] {
  return (state.problems?.entries ?? []).map(({ sessionId }) => {
    if (sessionId === undefined) return undefined
    // Read by key: this package does not declare the title projection's type.
    const values: Readonly<Record<string, unknown>> | undefined = state.projectionsBySession[sessionId]?.values
    const title = values?.['title']
    return typeof title === 'string' && title.trim() !== '' ? title : undefined
  })
}

const sameTitles = (left: readonly (string | undefined)[], right: readonly (string | undefined)[]): boolean =>
  left.length === right.length && left.every((title, index) => title === right[index])

/**
 * Show the unreadable-Session line and its panel.
 * @param props - the Session list hook, locale seat and the retry and reveal actions.
 * @returns nothing while every Session was read.
 */
export function SessionProblems({ useSessions, t, actions }: {
  useSessions: WorkspaceBrowserProps['useSessions']
  t: WorkspaceBrowserProps['t']
  actions: SessionProblemActions
}) {
  const problems = useSessions(state => state.problems)
  const titles = useSessions(knownTitles, sameTitles)
  const [open, setOpen] = useState(false)
  const [canReveal, setCanReveal] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let current = true
    void actions.canReveal().then((value) => { if (current) setCanReveal(value) })
    return () => { current = false }
  }, [open, actions])

  if (problems === undefined) return null
  const summary = t('problems.summary', { count: problems.count })
  return (
    <>
      <button type="button" className={css.line} onClick={() => { setNotice(null); setOpen(true) }}>{summary}</button>
      <Modal
        open={open}
        onClose={() => { setOpen(false) }}
        closeLabel={t('close')}
        title={summary}
        footer={<Button variant="primary" onClick={() => { setNotice(null); void actions.retry() }}>{t('problems.retry')}</Button>}
      >
        <p className={css.intro}>{problems.entries === undefined ? t('problems.ownerOnly') : t('problems.intro')}</p>
        {notice !== null && <p className={css.intro} role="status">{notice}</p>}
        <ul className={css.list}>
          {problems.entries?.map((entry, index) => (
            <li key={entry.path} className={css.entry}>
              <strong>{titles[index] ?? entry.sessionId ?? t('problems.unnamed')}</strong>
              <span>{t(REASONS[entry.reason])}</span>
              <code className={css.path}>{entry.path}</code>
              <span className={css.actions}>
                {canReveal && (
                  <Button size="sm" variant="secondary" onClick={() => {
                    setNotice(null)
                    void actions.reveal(entry.path).then((shown) => { if (!shown) setNotice(t('problems.revealFailed')) })
                  }}>{t('problems.reveal')}</Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => {
                  void writeClipboard(entry.path).then((copied) => { setNotice(t(copied ? 'problems.copied' : 'problems.copyFailed')) })
                }}>{t('problems.copy')}</Button>
              </span>
            </li>
          ))}
        </ul>
      </Modal>
    </>
  )
}
