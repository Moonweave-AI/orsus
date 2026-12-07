import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  IconAgentPresetOutlineRegular, IconApiOutlineRegular, IconBrowseOutlineRegular, IconChevronDownOutlineRegular,
  IconCodeOutlineRegular, IconEditOutlineRegular, IconGlobeOutlineRegular, IconSearchOutlineRegular,
  IconSparkleRegular, IconThinkOutlineRegular,
} from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsRenderSlots } from '@moonweaveai/cantilune-client-ui-slots'
import { isRunningTool, type ChatNode } from '../contract/chat-nodes.ts'
import type { ChatNodeViewProps } from '../contract/slots.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import { turnProcessAlwaysOpen } from '../contract/turn-process.ts'
import { formatRunDuration, LIVE_RUN_CLOCK_INTERVAL_MS } from './message-chrome.ts'
import a11yCss from './accessibility.module.css'
import css from './TurnProcessNodeView.module.css'

type TurnProcessNodeViewProps = ChatNodeViewProps<'turn-process'>
  & PropsRenderSlots<'conversation.chat.assistant.identity'>

type ToolIconKind = 'read' | 'search' | 'edit' | 'commands' | 'code' | 'web' | 'subagent' | 'tool' | 'thinking'

function classifyToolIcon(name: string): ToolIconKind {
  const lower = name.toLowerCase()
  if (lower === 'subagent' || lower.startsWith('subagent_')) return 'subagent'
  if (lower === 'bash' || lower === 'pwsh' || lower.includes('shell') || lower.includes('terminal')) return 'commands'
  if (lower.includes('edit') || lower.includes('write')) return 'edit'
  if (lower.includes('web_search') || lower.includes('web_fetch') || lower.includes('browse')) return 'web'
  if (lower.includes('grep') || lower.includes('glob') || lower.includes('search') || lower.includes('find')) return 'search'
  if (lower.includes('read') || lower.includes('view') || lower.includes('list')) return 'read'
  if (lower.includes('code') || lower.includes('ptc') || lower.includes('eval')) return 'code'
  return 'tool'
}

const TOOL_ICONS: Record<ToolIconKind, ReactNode> = {
  read: <IconBrowseOutlineRegular size={13} />,
  search: <IconSearchOutlineRegular size={13} />,
  edit: <IconEditOutlineRegular size={13} />,
  commands: <IconApiOutlineRegular size={13} />,
  code: <IconCodeOutlineRegular size={13} />,
  web: <IconGlobeOutlineRegular size={13} />,
  subagent: <IconAgentPresetOutlineRegular size={13} />,
  tool: <IconSparkleRegular size={13} />,
  thinking: <IconThinkOutlineRegular size={13} />,
}

interface LiveTraceEntry {
  readonly id: string
  readonly name: string
  readonly kind: ToolIconKind
  readonly running: boolean
}

function collectTurnToolKinds(snapshot: ChatSnapshot, turn: number): string {
  const keys = snapshot.locations.getTurn(turn)
  const seen: ToolIconKind[] = []
  for (const key of keys) {
    const item = snapshot.nodes.get(key) as ChatNode | undefined
    if (item?.kind !== 'tool-call') continue
    const kind = classifyToolIcon(item.data.root.name)
    if (!seen.includes(kind)) {
      seen.push(kind)
      if (seen.length >= 3) break
    }
  }
  return seen.join(',')
}

function collectActiveToolName(snapshot: ChatSnapshot, turn: number): string | undefined {
  const keys = snapshot.locations.getTurn(turn)
  let active: string | undefined
  for (const key of keys) {
    const item = snapshot.nodes.get(key) as ChatNode | undefined
    if (item?.kind === 'tool-call' && isRunningTool(item.data.root)) active = item.data.root.name
  }
  if (active !== undefined) return active
  for (let i = snapshot.legacy.runningCalls.length - 1; i >= 0; i -= 1) {
    const call = snapshot.legacy.runningCalls[i]
    if (call !== undefined && call.turn === turn) return call.name
  }
  return undefined
}

function collectLiveTrace(snapshot: ChatSnapshot, turn: number): readonly LiveTraceEntry[] {
  const keys = snapshot.locations.getTurn(turn)
  const out: LiveTraceEntry[] = []
  for (const key of keys) {
    const item = snapshot.nodes.get(key) as ChatNode | undefined
    if (item?.kind !== 'tool-call') continue
    const root = item.data.root
    const id = 'callId' in root ? root.callId : key
    out.push({
      id,
      name: root.name,
      kind: classifyToolIcon(root.name),
      running: isRunningTool(root),
    })
  }
  return out
}

function collectLiveReasoningPreview(snapshot: ChatSnapshot, turn: number): string | undefined {
  const keys = snapshot.locations.getTurn(turn)
  for (let i = keys.length - 1; i >= 0; i -= 1) {
    const item = snapshot.nodes.get(keys[i] as string) as ChatNode | undefined
    if (item?.kind !== 'assistant-step') continue
    for (let j = item.data.blocks.length - 1; j >= 0; j -= 1) {
      const block = item.data.blocks[j]
      if (block?.kind === 'reasoning' && block.text.trim() !== '') {
        const line = block.text.trim().split('\n').find(part => part.trim() !== '') ?? ''
        return line.length > 160 ? `${line.slice(0, 160)}…` : line
      }
    }
  }
  return undefined
}

function collectTurnMeta(snapshot: ChatSnapshot, turn: number): {
  readonly hasAssistant: boolean
  readonly firstAssistantTime: number | undefined
  readonly model: string | undefined
  readonly previousTurnAssistantSeq: number | undefined
} {
  const keys = snapshot.locations.getTurn(turn)
  let hasAssistant = false
  let firstAssistantTime: number | undefined
  let model: string | undefined
  let previousTurnAssistantSeq: number | undefined
  for (const key of keys) {
    const item = snapshot.nodes.get(key) as ChatNode | undefined
    if (item === undefined) continue
    if (item.kind === 'assistant-step') {
      hasAssistant = true
      if (firstAssistantTime === undefined && item.data.time > 0) firstAssistantTime = item.data.time
      if (model === undefined) {
        model = item.data.finalNode?.providerMetadata?.model
          ?? item.data.finalNode?.requestConfig?.model
      }
      if (previousTurnAssistantSeq === undefined
        && item.data.previousAssistantSeq !== undefined
        && item.data.turnPreviousAssistantSeq === undefined) {
        previousTurnAssistantSeq = item.data.previousAssistantSeq
      }
    } else if (item.kind === 'turn-tail' && model === undefined) {
      model = item.data.tokenUsage?.routes?.[0]?.model
        ?? item.data.closing?.finalNode.providerMetadata?.model
        ?? item.data.closing?.finalNode.requestConfig?.model
    }
  }
  return { hasAssistant, firstAssistantTime, model, previousTurnAssistantSeq }
}

/**
 * Assistant turn header and inline Turn-process disclosure pill.
 * Renders the 2-column agent identity header at the top of every assistant turn,
 * a live kinetic pill while the turn runs, and a compact tool-summary pill once
 * settled when the turn used tools or reasoning.
 */
export const TurnProcessNodeView = memo(function TurnProcessNodeView({
  node, turnProcess, useSession, useProjection, useChat, renderSlot, t,
}: TurnProcessNodeViewProps) {
  if (turnProcess === undefined) throw new Error('turn-process node requires Turn process owner state')
  const sessionRunning = useSession(s => s.running)
  const modelSelection = useProjection('modelSelection')
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const turnNumber = node.data.turn
  const isOpenTurn = turn?.status === 'open'
  const isRunning = isOpenTurn && sessionRunning
  const startTime = turn?.start?.time

  const [now, setNow] = useState(Date.now)
  const [liveExpanded, setLiveExpanded] = useState(false)
  useEffect(() => {
    if (!isRunning || startTime === undefined) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, LIVE_RUN_CLOCK_INTERVAL_MS)
    return () => { clearInterval(timer) }
  }, [isRunning, startTime])

  const activeToolName = useChat(snapshot => (isRunning ? collectActiveToolName(snapshot, turnNumber) : undefined))
  const toolKindsKey = useChat(snapshot => collectTurnToolKinds(snapshot, turnNumber))
  const hasAssistant = useChat(snapshot => collectTurnMeta(snapshot, turnNumber).hasAssistant)
  const firstAssistantTime = useChat(snapshot => collectTurnMeta(snapshot, turnNumber).firstAssistantTime)
  const turnModel = useChat(snapshot => collectTurnMeta(snapshot, turnNumber).model)
  const previousTurnAssistantSeq = useChat(snapshot => collectTurnMeta(snapshot, turnNumber).previousTurnAssistantSeq)
  const liveTraceSerialized = useChat((snapshot) => {
    if (!isRunning || !liveExpanded) return ''
    return JSON.stringify(collectLiveTrace(snapshot, turnNumber))
  })
  const liveTrace = useMemo<readonly LiveTraceEntry[]>(() => {
    if (liveTraceSerialized === '') return []
    return JSON.parse(liveTraceSerialized) as readonly LiveTraceEntry[]
  }, [liveTraceSerialized])
  const liveReasoning = useChat(snapshot => (isRunning && liveExpanded ? collectLiveReasoningPreview(snapshot, turnNumber) : undefined))

  if (turn === undefined) return null

  const open = !turnProcess.foldable || turnProcess.open
  const canCollapse = turnProcess.foldable && turnProcess.hasContent && !turnProcessAlwaysOpen(node)
  const reason = turn.end?.data.reason.kind
  const stopped = reason === 'aborted' || reason === 'interrupted'
  const totalTools = node.data.toolCallCount + node.data.subagentCount
  const hasWork = totalTools > 0 || node.data.messageCount > 0 || node.data.inlineReasoning || turnProcess.hasContent
  const hasTurnOutput = isOpenTurn || hasAssistant || hasWork || node.data.answerAnchorSeq !== null || stopped || reason === 'error'
  const headerTime = startTime ?? firstAssistantTime
  const liveSelectedModel = (modelSelection?.next ?? modelSelection?.lastUsed)?.model
  const effectiveModel = turnModel ?? (isOpenTurn ? liveSelectedModel : undefined)

  const identity = hasTurnOutput
    ? renderSlot('conversation.chat.assistant.identity', {
      seq: node.anchorSeq,
      previousSeq: previousTurnAssistantSeq,
      turn: turnNumber,
      turnPreviousSeq: undefined,
      time: headerTime,
      isCurrentActiveTurn: isRunning,
      ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
    })
    : null

  const toolIcons = toolKindsKey === ''
    ? []
    : (toolKindsKey.split(',') as ToolIconKind[])

  let pill: ReactNode = null

  if (isOpenTurn) {
    if (isRunning) {
      const liveElapsedMs = startTime === undefined ? undefined : Math.max(1000, now - startTime)
      const liveDuration = liveElapsedMs === undefined ? undefined : formatRunDuration(liveElapsedMs, t)
      const runningLabel = activeToolName !== undefined
        ? t('message.turnProcess.runningTool', { tool: activeToolName })
        : totalTools > 0
          ? t(totalTools === 1 ? 'message.turnProcess.usedTools.one' : 'message.turnProcess.usedTools.other', { count: totalTools })
          : t('message.turnProcess.thinking')
      const canExpandLive = totalTools > 0 || turnProcess.hasContent || activeToolName !== undefined
      const runningIcon = activeToolName !== undefined ? TOOL_ICONS[classifyToolIcon(activeToolName)] : null
      pill = (
        <div className={css.pillWrap}>
          <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">{runningLabel}</span>
          <button
            type="button"
            className={css.pill}
            data-running="true"
            data-open={liveExpanded || undefined}
            data-turn-process={turnNumber}
            data-turn-process-running=""
            data-turn-process-messages={node.data.messageCount}
            data-turn-process-tool-calls={node.data.toolCallCount}
            data-turn-process-subagents={node.data.subagentCount}
            disabled={!canExpandLive}
            aria-expanded={canExpandLive ? liveExpanded : undefined}
            onClick={() => { if (canExpandLive) setLiveExpanded(prev => !prev) }}
          >
            <span className={css.dots} aria-hidden="true"><i /><i /><i /></span>
            {runningIcon !== null && <span className={css.icon} aria-hidden="true">{runningIcon}</span>}
            <span className={css.label}>
              {runningLabel}
              {liveDuration !== undefined && (
                <>
                  {t('message.turnProcess.separator')}
                  {liveDuration.map((part, index) => (
                    <span key={index} className={part.numeric ? css.durationNumber : undefined}>{part.text}</span>
                  ))}
                </>
              )}
            </span>
            {canExpandLive && <IconChevronDownOutlineRegular className={css.chevron} />}
          </button>
          {liveExpanded && (
            <div className={css.liveTrace} data-turn-process-live-trace="">
              {liveReasoning !== undefined && (
                <div className={css.liveTraceRow}>
                  <span className={css.icon} aria-hidden="true">{TOOL_ICONS.thinking}</span>
                  <span className={css.liveTraceText}>{liveReasoning}</span>
                </div>
              )}
              {liveTrace.map(entry => (
                <div key={entry.id} className={css.liveTraceRow} data-running={entry.running || undefined}>
                  <span className={css.icon} aria-hidden="true">{TOOL_ICONS[entry.kind]}</span>
                  <span className={css.liveTraceName}>{entry.name}</span>
                  {entry.running && <span className={css.dotsSmall} aria-hidden="true"><i /><i /><i /></span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )
    }
  } else if (hasWork || stopped || reason === 'error') {
    const elapsedMs = turn.start === undefined || turn.end === undefined ? undefined
      : Math.max(1000, turn.end.time - turn.start.time)
    const duration = elapsedMs === undefined || stopped || reason === 'error' ? undefined
      : formatRunDuration(elapsedMs, t)
    const label = stopped
      ? t('message.stopped')
      : reason === 'error'
        ? t('message.turnProcess.failed')
        : totalTools > 0
          ? t(totalTools === 1 ? 'message.turnProcess.usedTools.one' : 'message.turnProcess.usedTools.other', { count: totalTools })
          : t('message.turnProcess.thought')
    const announcement = stopped ? t('message.stopped')
      : reason === 'error' ? t('message.turnProcess.failed')
        : t('message.turnProcess.worked')
    const iconsToShow: readonly ToolIconKind[] = toolIcons.length > 0
      ? toolIcons
      : (totalTools === 0 && !stopped && reason !== 'error' ? ['thinking'] : [])
    pill = (
      <div className={css.pillWrap}>
        <span className={a11yCss.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
        <button
          type="button"
          className={css.pill}
          data-open={open || undefined}
          data-tone={reason === 'error' ? 'error' : stopped ? 'stopped' : undefined}
          data-turn-process={turnNumber}
          data-turn-process-messages={node.data.messageCount}
          data-turn-process-tool-calls={node.data.toolCallCount}
          data-turn-process-subagents={node.data.subagentCount}
          disabled={!canCollapse}
          aria-expanded={turnProcess.hasContent ? open : undefined}
          onClick={(event) => {
            event.currentTarget.focus()
            turnProcess.setOpen(!open)
          }}
        >
          {iconsToShow.length > 0 && (
            <span className={css.iconStack} aria-hidden="true">
              {iconsToShow.map(kind => (
                <span key={kind} className={css.icon}>{TOOL_ICONS[kind]}</span>
              ))}
            </span>
          )}
          <span className={css.label}>
            {label}
            {duration !== undefined && (
              <>
                {t('message.turnProcess.separator')}
                {duration.map((part, index) => (
                  <span key={index} className={part.numeric ? css.durationNumber : undefined}>{part.text}</span>
                ))}
              </>
            )}
          </span>
          {canCollapse && <IconChevronDownOutlineRegular className={css.chevron} />}
        </button>
      </div>
    )
  }

  if (identity === null && pill === null) return null

  return (
    <div className={css.container}>
      {identity !== null && (
        <div className={css.header} data-chat-turn-header="">
          {identity}
        </div>
      )}
      {pill}
    </div>
  )
})
