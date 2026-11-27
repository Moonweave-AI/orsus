/** The side-peek body that shows one Inbox item and resolves it in place. */
import type { ReactNode } from 'react'
import type { PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { Inbox, type InboxProps } from './Inbox.tsx'

/** The Inbox page's props plus the previewed item and the heading's naming command. */
export type InboxPeekProps = InboxProps & {
  /** Previewed item. */
  readonly id: PeekId
  /** Name the item in the peek's heading. */
  readonly renamePeek: (id: PeekId, title: string) => void
}

/**
 * Show one item with the Inbox page's own detail, decisions and undo window.
 * @param props - the Inbox ports, the previewed item and the naming command.
 * @returns the item's detail, or a notice that it left the member's Inbox.
 */
export function InboxPeek({ id, renamePeek, ...inbox }: InboxPeekProps): ReactNode {
  return <Inbox {...inbox} key={id} detailItem={id} onItemTitle={(title) => { renamePeek(id, title) }} />
}
