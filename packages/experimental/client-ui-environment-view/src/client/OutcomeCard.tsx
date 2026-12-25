/**
 * The closing answer of a completed computer task, shown as the result it states: the first line as the headline and
 * the list items as what was checked. An answer with anything else in it keeps its Markdown.
 */

import type { ReactNode } from 'react'
import type { HostObservable, InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { IconCheckOutlineMedium, IconCheckCircleOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import { NS } from './locales.ts'
import css from './environment-view.module.css'

/** What the outcome card reads from its Session. */
export interface OutcomeCardInjected {
  readonly hooks: {
    /** Completed turns that operated a computer. */
    readonly doneTurns: HostObservable<readonly number[]>
  }
}

/** Props of the outcome card: the Session's completed computer turns and the answer the Chat view offers. */
export type OutcomeCardProps = InjectFace<OutcomeCardInjected> & PropsLocale<typeof NS> & {
  /** The finished turn whose answer the text closes; undefined for every other text. */
  readonly turn: number | undefined
  readonly text: string
  readonly children: ReactNode
}

/** Headline and checked items of an answer. */
export interface Outcome {
  readonly headline: string
  readonly checks: readonly string[]
}

/** Drop the inline marks of one Markdown line. */
const plain = (line: string): string => line.replace(/^#{1,6}\s+/u, '').replace(/(\*\*|__|`)/gu, '').trim()

/**
 * Read an answer that states an outcome: one headline, optionally followed by a list.
 * @param text - the answer in Markdown.
 * @returns the outcome, or `undefined` when the answer holds anything else.
 */
export function outcomeOfAnswer(text: string): Outcome | undefined {
  const [first, ...rest] = text.split('\n').filter(line => line.trim() !== '')
  if (first === undefined) return undefined
  const checks: string[] = []
  for (const line of rest) {
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/u.exec(line)?.[1]
    if (item === undefined) return undefined
    checks.push(plain(item))
  }
  return { headline: plain(first), checks }
}

/**
 * Render the closing answer of a completed computer turn as an outcome card, and any other answer as it is.
 * @param props - completed computer turns, locale, and the offered answer.
 * @returns the card or the answer's own rendering.
 */
export function OutcomeCard({ turn, text, children, useDoneTurns, t }: OutcomeCardProps) {
  const computer = useDoneTurns(turns => turn !== undefined && turns.includes(turn))
  const outcome = computer ? outcomeOfAnswer(text) : undefined
  if (outcome === undefined) return children
  return (
    <section className={css.outcome} aria-label={t('control.done')}>
      <div className={css.outcomeHead}><IconCheckCircleOutlineRegular size={16} />{outcome.headline}</div>
      {outcome.checks.length > 0 && (
        <ul className={css.outcomeChecks}>
          {outcome.checks.map((check, index) => <li key={index}><IconCheckOutlineMedium size={14} />{check}</li>)}
        </ul>
      )}
    </section>
  )
}

/** What the header state reads from its Session. */
export interface ComputerDoneStatusInjected {
  readonly hooks: {
    /** Whether the latest turn completed a computer task. */
    readonly finished: HostObservable<boolean>
  }
}

/** Props of the header state of a finished computer task. */
export type ComputerDoneStatusProps = InjectFace<ComputerDoneStatusInjected> & PropsLocale<typeof NS>

/**
 * Say Done beside the Session title once its computer task finished. Waiting and running states belong to the header.
 * @param props - whether the task finished, and locale.
 * @returns the state, or `null`.
 */
export function ComputerDoneStatus({ useFinished, t }: ComputerDoneStatusProps) {
  if (!useFinished(value => value)) return null
  return <span className={css.headerDone} data-session-outcome=""><span className={css.dot} data-tone="success" aria-hidden="true" />{t('control.done')}</span>
}
