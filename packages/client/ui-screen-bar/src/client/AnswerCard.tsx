/** What the agent says, directly under the bar: growing while it is written, complete once the turn ended. */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, CircleAlert, CircleCheck, CircleStop, Copy } from 'lucide-react'
import type { ScreenBarReply } from '../types.ts'
import { AnswerText } from './AnswerText.tsx'
import type { ScreenBarTranslate } from './locales.ts'
import css from './AnswerCard.module.css'

/** Distance in pixels from the end within which new words keep the end in view. */
const FOLLOW_SLACK_PX = 24
const COPIED_MS = 1600

/** Props accepted by {@link AnswerCard}. */
export interface AnswerCardProps {
  readonly reply: ScreenBarReply | undefined
  readonly agentName: string
  readonly t: ScreenBarTranslate
  /** Set once the turn ended; adds the headline and the copy button. */
  readonly outcome?: { readonly kind: 'done' | 'stopped' | 'failed'; readonly label: string } | undefined
  readonly onCopy: (text: string) => Promise<void>
  readonly onOpenLink: (url: string) => void
  /** Notices and steps that scroll with the answer. */
  readonly children?: ReactNode
  /** Buttons that stay in view under the answer. */
  readonly actions?: ReactNode
}

/**
 * Show the current answer of the agent.
 * @param props - Answer, outcome, and actions.
 * @returns The card, a sibling of the other sheets under the bar.
 */
export function AnswerCard({ reply, agentName, t, outcome, onCopy, onOpenLink, children, actions }: AnswerCardProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  /** The person scrolled away from the end, so new words must not move the text they read. */
  const readingRef = useRef(false)
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [clamped, setClamped] = useState(false)
  const text = reply?.text ?? ''
  const streaming = reply?.streaming === true
  const ended = outcome !== undefined
  // Between two messages the agent acts: a short reminder of its last words leaves the screen free.
  const compact = !ended && !streaming && !expanded

  useEffect(() => {
    if (!streaming) return
    setExpanded(false)
    readingRef.current = false
  }, [streaming])

  useLayoutEffect(() => {
    const body = bodyRef.current
    if (body === null) return
    if (streaming) {
      if (!readingRef.current) body.scrollTop = body.scrollHeight
    } else if (!readingRef.current) {
      body.scrollTop = 0
    }
    setClamped(compact && body.scrollHeight > body.clientHeight + 1)
  }, [compact, streaming, text])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => { setCopied(false) }, COPIED_MS)
    return () => { clearTimeout(timer) }
  }, [copied])

  const Outcome = outcome?.kind === 'done' ? CircleCheck : outcome?.kind === 'stopped' ? CircleStop : CircleAlert
  return (
    <section
      className={css.card}
      aria-label={t('bar.answerLabel', { agent: agentName })}
      aria-live="polite"
      aria-busy={streaming}
      data-screen-bar-answer={streaming ? 'streaming' : ended ? outcome.kind : 'settled'}
    >
      {ended && (
        <header className={css.header} data-outcome={outcome.kind}>
          <Outcome size={16} aria-hidden="true" />
          <span className={css.outcome}>{outcome.label}</span>
          {text !== '' && (
            <button
              type="button"
              className={css.copy}
              data-copied={copied ? 'true' : undefined}
              aria-label={copied ? t('bar.answerCopied') : t('bar.answerCopy')}
              title={copied ? t('bar.answerCopied') : t('bar.answerCopy')}
              onClick={() => { void onCopy(text).then(() => { setCopied(true) }, () => undefined) }}
            >
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            </button>
          )}
        </header>
      )}
      <div
        ref={bodyRef}
        className={css.body}
        data-compact={compact ? 'true' : undefined}
        data-clamped={clamped ? 'true' : undefined}
        tabIndex={0}
        role="group"
        aria-label={t('bar.answerLabel', { agent: agentName })}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          if (streaming) readingRef.current = scrollHeight - scrollTop - clientHeight > FOLLOW_SLACK_PX
          else if (ended) readingRef.current = true
        }}
      >
        {text !== '' && <AnswerText text={text} onOpenLink={onOpenLink} />}
        {reply?.truncated === true && <p className={css.note}>{t('bar.answerTruncated')}</p>}
        {children}
      </div>
      {!ended && !streaming && (clamped || expanded) && (
        <button type="button" className={css.more} aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>
          {expanded ? t('bar.answerShowLess') : t('bar.answerShowAll')}
        </button>
      )}
      {actions}
    </section>
  )
}
