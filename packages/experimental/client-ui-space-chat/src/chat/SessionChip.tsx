/** Status chip of a work Session started from a conversation. */
import type { ReactNode } from 'react'
import { Button, type AgentAvatarState } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceChatTranslate } from './model.ts'
import type { ChatLinkedSessionView } from './types.ts'
import css from './SpaceChat.module.css'

/** Key under which the shared Session status of a linked Session is published, beside resident ids. */
export function sessionStateKey(sessionId: string): string {
  return `session:${sessionId}`
}

/**
 * One chip per linked Session. It names the Session's current state and opens it when the Client can.
 * @param props - the link, its state, copy, and the open command.
 * @returns a button, or a plain label where the Client cannot open Sessions.
 */
export function SessionChip({ link, state, t, onOpen }: {
  readonly link: ChatLinkedSessionView
  readonly state: AgentAvatarState
  readonly t: SpaceChatTranslate
  readonly onOpen: ((sessionId: string) => void) | undefined
}): ReactNode {
  const label = t('session.chip', { name: link.by.name, state: t(`state.${state}`) })
  return onOpen === undefined
    ? <span className={css.sessionChip} data-state={state}>{label}</span>
    : <Button variant="outline" size="sm" className={css.sessionChip} data-state={state} onClick={() => { onOpen(link.sessionId) }}>{label}</Button>
}
