/** Visible agent-to-agent exchanges of a group, one pill per exchange. */
import type { ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import { ChatAvatar } from './ChatPlaceholders.tsx'
import type { SpaceChatTranslate } from './model.ts'
import type { ChatHandoffView } from './types.ts'
import css from './SpaceChat.module.css'

/**
 * Render one status pill per exchange. A finished or stopped exchange stays visible as a quiet pill; an open one offers
 * Stop. `needs-you` and `capped` are emphasized.
 * @param props - the exchanges, copy, and the stop command.
 * @returns the status strip, or nothing when there are no exchanges.
 */
export function Handoffs({ handoffs, t, onStop }: {
  readonly handoffs: readonly ChatHandoffView[]
  readonly t: SpaceChatTranslate
  readonly onStop: (threadId: string) => void
}): ReactNode {
  if (handoffs.length === 0) return null
  return (
    <ul className={css.handoffs} role="status" aria-label={t('handoff.region')}>
      {handoffs.map((handoff) => {
        const names = { from: handoff.from.name, to: handoff.to.name }
        const open = handoff.state === 'asking' || handoff.state === 'working' || handoff.state === 'needs-you'
        return <li key={handoff.threadId} className={css.handoff} data-state={handoff.state}>
          <ChatAvatar member={handoff.from} size={20} />
          <ChatAvatar member={handoff.to} size={20} />
          <span>{t(`handoff.${handoff.state}`, names)}</span>
          {open && <Button variant="ghost" size="sm" aria-label={t('handoff.stop', names)} onClick={() => { onStop(handoff.threadId) }}>
            {t('action.stop')}
          </Button>}
        </li>
      })}
    </ul>
  )
}
