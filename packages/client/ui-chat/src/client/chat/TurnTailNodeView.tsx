import { memo } from 'react'
import type { InjectFace, PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type { ChatNodeViewProps, PerformanceUsageInjected, TurnTailOwnerProps, TurnNoticeInjected } from '../contract/slots.ts'
import { MessageIconActions } from './MessageIconActions.tsx'
import { TurnUsagePanel } from './TurnUsagePanel.tsx'
import { assistantText } from './turn-assistant.ts'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import css from './TurnTailNodeView.module.css'

type TurnTailNodeViewProps = ChatNodeViewProps<'turn-tail'>
  & PropsRenderSlots<'conversation.chat.turnTail' | 'conversation.chat.turnNote' | 'conversation.chat.assistant-actions'>
  & InjectFace<PerformanceUsageInjected>
  // Whether this Session is archived and therefore offers no branching.
  & InjectFace<{ hooks: Pick<TurnNoticeInjected['hooks'], 'archived'> }>
  // Text form of the reply for the clipboard: drawn blocks are written out.
  & InjectFace<{ readableText?: (markdown: string) => string }>

function lastContent(snapshot: ChatSnapshot, turn: number): ChatNode | undefined {
  const keys = snapshot.locations.getTurn(turn)
  for (let index = keys.length - 1; index >= 0; index--) {
    const node = snapshot.nodes.get(keys[index] as string) as ChatNode | undefined
    if (node === undefined || node.kind === 'turn-tail' || node.kind === 'turn-process' || node.kind === 'model-switch'
      || node.kind === 'turn-max-tokens' || node.kind === 'turn-stopped') continue
    return node
  }
  return undefined
}

/** Turn-local actions and feature tail over the Location index, independent of Assistant placement. */
export const TurnTailNodeView = memo(function TurnTailNodeView({
  node, openFile, forkAt, renderSlot, t, useAccess, useChat, usePerformanceUsage, useArchived, readableText,
}: TurnTailNodeViewProps) {
  const detailed = usePerformanceUsage(mode => mode) === 'detailed'
  const archived = useArchived(value => value)
  const forkAllowed = useAccess('session/fork') && !archived
  const data = node.data
  const hasLaterChatNode = useChat(snapshot =>
    (lastContent(snapshot, data.turn)?.anchorSeq ?? -1) > (data.closing?.finalNode.seq ?? data.seq))
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  if (turn === undefined) return null
  const closing = data.closing
  const owner: TurnTailOwnerProps = { turn, seq: closing?.finalNode.seq ?? data.seq, openFile }
  const tail = renderSlot('conversation.chat.turnTail', owner)
  if (closing === null) return tail === null ? null : <div className={css.root} data-turn-tail={data.turn}>{tail}</div>
  // Interruption-frozen partials carry no messageId, so they address no
  // durable message and contribute no per-message actions.
  const messageId = closing.finalNode.messageId
  const assistantActions = messageId === undefined
    ? null
    : renderSlot('conversation.chat.assistant-actions', { messageId })
  return (
    <div
      className={css.root}
      data-turn-tail={data.turn}
      data-actions-reveal="hover"
    >
      {tail}
      <MessageIconActions
        text={readableText === undefined ? assistantText(closing.blocks) : readableText(assistantText(closing.blocks))}
        time={closing.time}
        clock="end"
        // The branch action owns boundary resolution: it sends the real
        // turn/end seq it already has, and the Host cuts exactly there.
        onBranch={forkAllowed ? () => { forkAt(data.seq) } : undefined}
        branchUnavailable={data.branchUnavailable || hasLaterChatNode}
        extraActions={assistantActions}
        usageAction={detailed && data.tokenUsage !== undefined
          ? <TurnUsagePanel usage={data.tokenUsage} t={t} />
          : null}
        t={t}
      />
      {renderSlot('conversation.chat.turnNote', owner)}
    </div>
  )
})
