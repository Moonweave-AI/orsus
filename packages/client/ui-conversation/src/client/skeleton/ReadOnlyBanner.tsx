/** Notice above a Session that cannot take input: archived, with its restore action, or opened without the right to send. */

import { useState, type ReactNode } from 'react'
import { Button, kit, ReadOnlyNotice, type ReadOnlyKind } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'

/**
 * Render the read-only notice. A failed restore keeps the notice and reports the failure.
 * @param props - reason, restore action of an archived Session, contributed parts, and locale face.
 * @returns the notice.
 */
export function ReadOnlyBanner({ kind, restore, note, actions, t }: {
  kind: ReadOnlyKind
  restore: () => Promise<void>
  /** Contributed caption that replaces the archived one when it renders. */
  note?: ReactNode
  /** Contributed actions of the viewer notice. */
  actions?: ReactNode
} & PropsLocale<'conversation'>) {
  const push = kit.useLabToast()
  const [pending, setPending] = useState(false)
  if (kind === 'viewer') {
    return <ReadOnlyNotice kind={kind} title={t('readOnly.viewerTitle')} text={t('readOnly.viewerText')} actions={actions} />
  }
  return <ReadOnlyNotice kind={kind} title={t('readOnly.archivedTitle')} text={t('readOnly.archivedText')} note={note} actions={(
    <Button size="xs" variant="secondary" disabled={pending} onClick={() => {
      setPending(true)
      restore().catch(() => { push({ v: 'error', title: t('readOnly.restoreFailed') }) })
        .finally(() => { setPending(false) })
    }}>{t('readOnly.restore')}</Button>
  )} />
}
