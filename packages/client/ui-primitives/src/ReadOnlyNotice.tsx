/** The notice above a Session that cannot take input here: archived, or opened by a viewer. */

import type { ReactNode } from 'react'
import { IconArchiveOutlineMedium, IconLockOutlineMedium } from './icons/index.tsx'
import css from './ReadOnlyNotice.module.css'

/** Why the Session is read-only. */
export type ReadOnlyKind = 'archived' | 'viewer'

/** Props of {@link ReadOnlyNotice}. */
export interface ReadOnlyNoticeProps {
  /** The reason, which selects the icon. */
  readonly kind: ReadOnlyKind
  readonly title: string
  /** One line below the title. */
  readonly text: string
  /** Contributed line that replaces `text` when it renders something. */
  readonly note?: ReactNode
  /** Buttons at the end of the notice. */
  readonly actions?: ReactNode
}

/**
 * Say why a Session is read-only, with the actions that change it.
 * @param props - the reason, its words and the actions.
 * @returns the notice.
 */
export function ReadOnlyNotice({ kind, title, text, note, actions }: ReadOnlyNoticeProps): ReactNode {
  return (
    <div className={css.banner} data-read-only={kind} role="status">
      {kind === 'archived' ? <IconArchiveOutlineMedium size={16} /> : <IconLockOutlineMedium size={16} />}
      <span className={css.copy}>
        <span className={css.title}>{title}</span>
        {note === undefined ? null : <span className={`${css.text} ${css.note}`}>{note}</span>}
        <span className={css.text}>{text}</span>
      </span>
      {actions}
    </div>
  )
}
