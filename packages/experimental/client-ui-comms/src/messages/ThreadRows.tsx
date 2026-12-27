import { Fragment, useLayoutEffect, type ReactNode } from 'react'
import { useRowWindow } from '@moonweaveai/orsus-client-ui-primitives'
import type { MessageEntity } from './entities.ts'
import css from './Messages.module.css'

/** Height taken for a message that was not drawn yet. */
const MESSAGE_HEIGHT = 72

/** Props of {@link ThreadRows}. */
export interface ThreadRowsProps {
  /** Messages of the thread, oldest first. */
  readonly messages: readonly MessageEntity[]
  /** Message to bring into view when it is not drawn, after a jump. */
  readonly highlighted?: string | undefined
  /** Message that stays drawn while it is being edited. */
  readonly editing?: string | undefined
  /** Everything one message puts into the thread: its day line, itself and the cards under it. */
  readonly render: (message: MessageEntity, index: number) => ReactNode
}

/**
 * The messages of one conversation; a long one draws only those near the window.
 * @param props - messages and how one is drawn.
 * @returns the rows.
 */
export function ThreadRows({ messages, highlighted, editing, render }: ThreadRowsProps) {
  const rows = useRowWindow({
    keys: messages.map(message => message.id), estimate: MESSAGE_HEIGHT, end: true, pinned: [editing],
  })
  const { windowed, reveal } = rows
  useLayoutEffect(() => {
    if (!windowed || highlighted === undefined) return
    const escaped = highlighted.replace(/["\\]/gu, '\\$&')
    if (document.querySelector(`[data-mid="${escaped}"]`) === null) reveal(highlighted)
  }, [highlighted, windowed, reveal])
  if (!windowed) return messages.map((message, index) => <Fragment key={message.id}>{render(message, index)}</Fragment>)
  return (
    <div ref={rows.ref} className={css.windowList}>
      {rows.segments.map(segment => segment.index === undefined
        ? <div key={segment.key} aria-hidden="true" style={{ height: segment.space, flex: 'none' }} />
        : (
          <div key={segment.key} role="article" className={css.windowRow} {...rows.row(segment.index)}>
            {render(messages[segment.index] as MessageEntity, segment.index)}
          </div>
        ))}
    </div>
  )
}
