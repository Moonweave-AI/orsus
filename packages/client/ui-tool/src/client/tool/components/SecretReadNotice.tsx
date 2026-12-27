/** One line per Session, shown once a command ran without secret read protection; dismissing it keeps it away. */
import { useState, type ReactNode } from 'react'
import { Button, IconShieldOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { CONVERSATION_NS } from '../../locale.ts'
import css from './SecretReadNotice.module.css'

const STORE = 'orsus.tool.secret-read-notice.v1'
const KEPT = 200

function dismissedSessions(): readonly string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]')
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  } catch (_unreadable: unknown) {
    return []
  }
}

/**
 * Whether any loaded command result says it could read secret files.
 * @param entries - the Session's loaded log entries.
 * @returns true once one Host-authored result records absent protection.
 */
export function ranUnprotected(entries: readonly { readonly event: { readonly type: string; readonly data: unknown } }[]): boolean {
  return entries.some(({ event }) => {
    const data = event.data
    if (event.type !== 'tool/result' || data === null || typeof data !== 'object') return false
    const meta: unknown = 'meta' in data ? data.meta : undefined
    return meta !== null && typeof meta === 'object' && 'secretReadProtection' in meta && meta.secretReadProtection === 'absent'
  })
}

/** Services injected into {@link SecretReadNotice}. */
export interface SecretReadNoticeInjected {
  readonly hooks: {
    /** Whether the Session shown has run a command without the protection. */
    readonly unprotected: { subscribe(listener: () => void): () => void; getSnapshot(): boolean }
  }
}

/**
 * The quiet line above the transcript.
 * @param props - the Session, its protection fact and locale.
 * @returns the line, or nothing.
 */
export function SecretReadNotice(
  { sessionId, useUnprotected, t }:
  PropsRuntime<'conversation.session.notice'> & PropsLocale<typeof CONVERSATION_NS> & InjectFace<SecretReadNoticeInjected>,
): ReactNode {
  const unprotected = useUnprotected(value => value)
  const [dismissed, setDismissed] = useState<readonly string[]>(dismissedSessions)
  if (!unprotected || dismissed.includes(sessionId)) return null
  const dismiss = (): void => {
    const next = [...dismissed.filter(id => id !== sessionId), sessionId].slice(-KEPT)
    setDismissed(next)
    try {
      localStorage.setItem(STORE, JSON.stringify(next))
    } catch (_full: unknown) {
      // Without storage the line stays away until the page reloads.
    }
  }
  return (
    <div className={css.notice} role="note">
      <IconShieldOutlineRegular size={16} aria-hidden="true" />
      <span>{t('terminal.secretReadUnprotected')}</span>
      <Button size="xs" variant="ghost" onClick={dismiss}>{t('terminal.secretReadDismiss')}</Button>
    </div>
  )
}
