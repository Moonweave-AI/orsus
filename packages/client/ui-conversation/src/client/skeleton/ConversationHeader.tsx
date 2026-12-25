/** Resident conversation navigation and Session-specific header content. */
import clsx from 'clsx'
import type { ConversationHeaderProps } from '../contract/slots.ts'
import css from './ConversationRoot.module.css'

/**
 * Keeps global navigation available before a Session exists.
 * @param props - Optional Session sources and authorized header slots.
 * @returns The persistent header with any selected Session's title and views.
 */
export function ConversationHeader({ sessionId, renderSlot, t }: ConversationHeaderProps) {
  return (
    <header className={css.header} data-window-drag>
      <div className={css.headerLeading} data-conversation-header-leading="">
        {renderSlot('conversation.header.leading', {})}
      </div>
      {sessionId === undefined
        ? (
          <div className={css.titleRow}>
            <nav className={clsx(css.crumbs, css.crumbsWithoutSession)} aria-label={t('session.hierarchy')}>
              <span className={css.crumbSeg}><span className={clsx(css.crumb, css.crumbCurrent)}>{t('session.newSession')}</span></span>
            </nav>
          </div>
        )
        : renderSlot('conversation.session.header', { hideChrome: false })}
    </header>
  )
}
