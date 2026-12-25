import { memo } from 'react'
import { IconChevronDownOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-session-turn-outline/client'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatNodeViewProps } from '../contract/slots.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import { turnProcessAlwaysOpen } from '../contract/turn-process.ts'
import { formatRunDuration } from './message-chrome.ts'
import a11yCss from './accessibility.module.css'
import css from './TurnProcessNodeView.module.css'

type TurnProcessNodeViewProps = ChatNodeViewProps<'turn-process'>
  & PropsRenderSlots<'conversation.chat.assistant.identity'>

function collectTurnMeta(snapshot: ChatSnapshot, turn: number): {
  readonly hasAssistant: boolean
  readonly firstAssistantTime: number | undefined
  readonly previousTurnAssistantSeq: number | undefined
} {
  const keys = snapshot.locations.getTurn(turn)
  let hasAssistant = false
  let firstAssistantTime: number | undefined
  let previousTurnAssistantSeq: number | undefined
  for (const key of keys) {
    const item = snapshot.nodes.get(key) as ChatNode | undefined
    if (item === undefined) continue
    if (item.kind === 'assistant-step') {
      hasAssistant = true
      if (firstAssistantTime === undefined && item.data.time > 0) firstAssistantTime = item.data.time
      if (previousTurnAssistantSeq === undefined
        && item.data.previousAssistantSeq !== undefined
        && item.data.turnPreviousAssistantSeq === undefined) {
        previousTurnAssistantSeq = item.data.previousAssistantSeq
      }
    }
  }
  return { hasAssistant, firstAssistantTime, previousTurnAssistantSeq }
}

/**
 * Assistant turn header: the agent identity, then the disclosure that folds a completed Turn's process.
 * Running work and early endings are reported by the running status and by their own notices, so the
 * disclosure appears only while there is a process to fold.
 */
export const TurnProcessNodeView = memo(function TurnProcessNodeView({
  node, turnProcess, useSession, useProjection, useChat, renderSlot, t,
}: TurnProcessNodeViewProps) {
  if (turnProcess === undefined) throw new Error('turn-process node requires Turn process owner state')
  const sessionRunning = useSession(s => s.running)
  const modelSelection = useProjection('modelSelection')
  const sessionStopped = useProjection('turnEnding') === true
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const turnNumber = node.data.turn
  const isOpenTurn = turn?.status === 'open'
  const hasAssistant = useChat(snapshot => collectTurnMeta(snapshot, turnNumber).hasAssistant)
  const firstAssistantTime = useChat(snapshot => collectTurnMeta(snapshot, turnNumber).firstAssistantTime)
  const previousTurnAssistantSeq = useChat(snapshot => collectTurnMeta(snapshot, turnNumber).previousTurnAssistantSeq)

  if (turn === undefined) return null

  const open = !turnProcess.foldable || turnProcess.open
  const canCollapse = turnProcess.foldable && turnProcess.hasContent && !turnProcessAlwaysOpen(node)
  const reason = turn.end?.data.reason.kind
  const endedEarly = reason === 'aborted' || reason === 'interrupted' || reason === 'error'
  const totalTools = node.data.toolCallCount + node.data.subagentCount
  const hasTurnOutput = isOpenTurn || hasAssistant || totalTools > 0 || node.data.messageCount > 0
    || node.data.inlineReasoning || turnProcess.hasContent || node.data.answerAnchorSeq !== null || endedEarly
  const liveSelectedModel = (modelSelection?.next ?? modelSelection?.lastUsed)?.model
  const model = node.data.model ?? (isOpenTurn ? liveSelectedModel : undefined)

  const identity = hasTurnOutput
    ? renderSlot('conversation.chat.assistant.identity', {
      seq: node.anchorSeq,
      previousSeq: previousTurnAssistantSeq,
      turn: turnNumber,
      turnPreviousSeq: undefined,
      time: turn.start?.time ?? firstAssistantTime,
      isCurrentActiveTurn: isOpenTurn && sessionRunning,
      ...(sessionStopped ? { sessionStopped } : {}),
      ...(model === undefined ? {} : { model }),
    })
    : null
  if (identity === null && !canCollapse) return null

  const duration = turn.start === undefined || turn.end === undefined ? undefined
    : formatRunDuration(Math.max(1000, turn.end.time - turn.start.time), t)
  return (
    <div className={css.container}>
      {identity !== null && (
        <div className={css.header} data-chat-turn-header="">
          {identity}
        </div>
      )}
      {canCollapse && (
        <div className={css.disclosure}>
          <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">
            {t('message.turnProcess.worked')}
          </span>
          <button
            type="button"
            className={css.toggle}
            data-open={open || undefined}
            data-turn-process={turnNumber}
            data-turn-process-messages={node.data.messageCount}
            data-turn-process-tool-calls={node.data.toolCallCount}
            data-turn-process-subagents={node.data.subagentCount}
            aria-expanded={open}
            onClick={(event) => {
              event.currentTarget.focus()
              turnProcess.setOpen(!open)
            }}
          >
            <span className={css.label}>
              {totalTools > 0
                ? t(totalTools === 1 ? 'message.turnProcess.usedTools.one' : 'message.turnProcess.usedTools.other', { count: totalTools })
                : t('message.turnProcess.thought')}
              {duration !== undefined && (
                <>
                  {t('message.turnProcess.separator')}
                  {duration.map(part => part.text).join('')}
                </>
              )}
            </span>
            <IconChevronDownOutlineRegular className={css.chevron} />
          </button>
        </div>
      )}
    </div>
  )
})
