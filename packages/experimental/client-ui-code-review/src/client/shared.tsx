/** Pieces the list, summary, and changes views share. */
import { useState } from 'react'
import type { ReactNode } from 'react'
import { CircleCheck, CircleDashed, Clock, CircleX, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react'
import { Button, ErrorState, Menu, MarkdownDelegateProvider, MarkdownText, useMarkdownDelegate } from '@moonweaveai/orsus-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { Ability, LocalText, ReviewState } from '@moonweaveai/orsus-experimental-code-review/types'
import type { Failure } from './controller.ts'
import { HEAD_MOVED } from './controller.ts'
import type { CodeReviewKey } from './locales.ts'
import css from './CodeReview.module.css'

/** Translator of this page's dictionary. */
export type Translate = PropsLocale<'codeReview'>['t']

/**
 * Text the Host sent in both languages, in the page's language.
 * @param text - both languages or one string.
 * @param t - page translator.
 * @returns the text to show.
 */
export function hostText(text: LocalText | string, t: Translate): string {
  return typeof text === 'string' ? text : t('lang') === 'zh' ? text.zh : text.en
}

/**
 * How long ago, in the coarsest unit that is not zero.
 * @param at - Unix milliseconds.
 * @param now - Unix milliseconds.
 * @param t - page translator.
 * @returns the age.
 */
export function ago(at: number, now: number, t: Translate): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return t('time.now')
  if (minutes < 60) return t('time.m', { n: String(minutes) })
  if (minutes < 1440) return t('time.h', { n: String(Math.floor(minutes / 60)) })
  return t('time.d', { n: String(Math.floor(minutes / 1440)) })
}

const STATE_ICON = { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed } as const
const STATE_KEY: Record<ReviewState, CodeReviewKey> = {
  open: 'state.open', draft: 'state.draft', merged: 'state.merged', closed: 'state.closed',
}

/** The glyph of a review's state, colored by the state. */
export function StateIcon({ state }: { state: ReviewState }): ReactNode {
  const Icon = STATE_ICON[state]
  return <Icon size={14} aria-hidden="true" className={css.stateIcon} data-state={state} />
}

/** The state chip of the summary. */
export function StateChip({ state, t }: { state: ReviewState; t: Translate }): ReactNode {
  return <span className={css.chip} data-state={state}><StateIcon state={state} />{t(STATE_KEY[state])}</span>
}

const CHECK_ICON = { passed: CircleCheck, failed: CircleX, running: Clock, skipped: CircleDashed } as const

/** The glyph of one check outcome. */
export function CheckIcon({ state }: { state: keyof typeof CHECK_ICON }): ReactNode {
  const Icon = CHECK_ICON[state]
  return <Icon size={14} aria-hidden="true" className={css.checkIcon} data-state={state} />
}

/**
 * A failed read or change. A moved head commit is named in the member's words and offers to read again.
 */
export function FailureNote({ failure, t, title, onRetry, onDismiss }: {
  failure: Failure
  t: Translate
  title?: string | undefined
  onRetry?: (() => void) | undefined
  onDismiss?: (() => void) | undefined
}): ReactNode {
  const moved = failure.code === HEAD_MOVED
  return (
    <div className={css.notice} role="alert" data-tone="danger">
      <span>{moved ? t('moved') : [title, hostText(failure.message, t)].filter(Boolean).join(' ')}</span>
      {onRetry !== undefined && <Button size="xs" variant="secondary" onClick={onRetry}>{t(moved ? 'moved.reload' : 'retry')}</Button>}
      {onDismiss !== undefined && <Button size="xs" onClick={onDismiss}>{t('close')}</Button>}
    </div>
  )
}

/**
 * A failed read that left its area with nothing to show.
 * @param props - the failure, the translator, the title of the failed read, and the way to read again.
 * @returns the compact error view.
 */
export function FailureState({ failure, t, title, onRetry }: {
  failure: Failure
  t: Translate
  title: string
  onRetry: () => void
}): ReactNode {
  const moved = failure.code === HEAD_MOVED
  return (
    <ErrorState compact title={title} desc={moved ? t('moved') : hostText(failure.message, t)}
      retryLabel={t(moved ? 'moved.reload' : 'retry')} onRetry={onRetry} />
  )
}

/**
 * A button for an action the viewer may lack. An unavailable one stays focusable, says why as its description, and shows
 * the reason when activated, so that touch users can read it too.
 */
export function AbilityButton({ ability, onClick, onReason, t, children, variant = 'secondary', icon, busy, title }: {
  ability: Ability | undefined
  onClick: () => void
  onReason: (reason: string) => void
  t: Translate
  children: ReactNode
  variant?: 'primary' | 'secondary' | undefined
  icon?: ReactNode
  busy?: boolean | undefined
  title?: string | undefined
}): ReactNode {
  const reason = ability === undefined || ability.able || ability.reason === undefined ? undefined : hostText(ability.reason, t)
  const off = ability === undefined || !ability.able || busy === true
  return (
    <Button size="sm" variant={variant} icon={icon} className={css.action} aria-disabled={off || undefined}
      title={reason ?? title} aria-description={reason}
      onClick={() => {
        if (!off) onClick()
        else if (reason !== undefined) onReason(reason)
      }}>
      {children}
    </Button>
  )
}

/** A menu that opens from its own button and closes after a choice. */
export function Dropdown({ anchor, items, onSelect, selectedIds, label }: {
  anchor: (toggle: () => void, open: boolean) => ReactNode
  items: readonly MenuEntry[]
  onSelect: (id: string) => void
  selectedIds?: readonly string[] | undefined
  label?: string | undefined
}): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <span className={css.dropdown} aria-label={label}>
      <Menu open={open} portal align="end" items={items} selectedIds={selectedIds}
        anchor={anchor(() => { setOpen(value => !value) }, open)}
        onClose={() => { setOpen(false) }}
        onSelect={(id) => { setOpen(false); onSelect(id) }} />
    </span>
  )
}

/**
 * Coerce a nullable forge text field from an external wire payload to a string.
 * @param value - raw text field from the forge payload.
 * @returns the string value, or `''` when absent or non-string.
 */
export function coerceText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * Markdown written outside this product: links are sanitized by the renderer and a remote image is requested only when
 * the reader asks for it.
 */
export function OutsideMarkdown({ text, t }: { text: string | null | undefined; t: Translate }): ReactNode {
  const outer = useMarkdownDelegate()
  return (
    <MarkdownDelegateProvider openExternalLink={outer.openExternalLink} openInternalLink={outer.openInternalLink}
      holdRemoteImages={host => t('image.show', { host })}>
      <MarkdownText text={coerceText(text)} variant="compact" labels={{
        code: { copyLabel: t('code.copy'), copiedLabel: t('code.copied') },
        footnotes: t('code.footnotes'),
      }} />
    </MarkdownDelegateProvider>
  )
}
