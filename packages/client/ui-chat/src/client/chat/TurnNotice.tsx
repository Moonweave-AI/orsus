/** Notices for Turns that ended before completing. */
import { memo, type ReactNode } from 'react'
import {
  Button, IconPlayOutlineRegular, IconRefreshOutlineRegular, IconShieldCheckOutlineRegular,
  IconWarningOutlineRegular, IconWarningTriangleOutlineRegular, IconWifiOffOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace } from '@moonweaveai/orsus-client-ui-slots'
import type { ChatNodeViewProps, TurnNoticeInjected } from '../contract/slots.ts'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatSnapshot } from '../contract/snapshot.ts'
import { failureMessage, needsModelSettings } from './failure-message.ts'
import { toolDuration } from './step-process.ts'
import css from './TurnNotice.module.css'

function abortedCall(snapshot: ChatSnapshot, turn: number): boolean {
  return snapshot.locations.getTurn(turn).some((key) => {
    const node = snapshot.nodes.get(key) as ChatNode | undefined
    if (node?.kind !== 'tool-call' || !('kind' in node.data.root)) return false
    const code = node.data.root.error?.code
    return code === 'ABORTED' || code === 'interrupted'
  })
}

/** One notice card: icon, title, explanation, and the action that continues the work. */
function TurnNotice({ tone, icon, title, text, details, action }: {
  readonly tone: 'neutral' | 'danger' | 'warning'
  readonly icon: ReactNode
  readonly title: string
  readonly text?: string | undefined
  /** The recorded failure, kept out of sight until the reader asks for it. */
  readonly details?: { readonly label: string; readonly body: string } | undefined
  readonly action?: ReactNode
}) {
  return (
    <div className={css.notice} data-tone={tone} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className={css.icon} aria-hidden="true">{icon}</span>
      <div className={css.copy}>
        <strong className={css.title}>{title}</strong>
        {text !== undefined && text !== '' && <span className={css.text}>{text}</span>}
        {details !== undefined && (
          <details>
            <summary>{details.label}</summary>
            <code className={css.code}>{details.body}</code>
          </details>
        )}
      </div>
      {action}
    </div>
  )
}

/** The stop line; an unnamed agent has its own sentences so Chinese copy takes no inner spaces. */
function stoppedTitle(byUser: boolean, agent: string | undefined, time: string | undefined, t: ChatNodeViewProps<'turn-stopped'>['t']): string {
  if (byUser) {
    if (agent === undefined) return time === undefined ? t('message.stoppedByYouUnnamed') : t('message.stoppedByYouUnnamedAt', { time })
    return time === undefined ? t('message.stoppedByYou', { agent }) : t('message.stoppedByYouAt', { agent, time })
  }
  if (agent === undefined) return time === undefined ? t('message.stoppedUnnamed') : t('message.stoppedUnnamedAt', { time })
  return time === undefined ? t('message.stoppedAgent', { agent }) : t('message.stoppedAgentAt', { agent, time })
}

/** The stop line's elapsed time; from one minute it is written in the compact minute and second units in every locale. */
function stoppedDuration(ms: number, t: ChatNodeViewProps<'turn-stopped'>['t']): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return toolDuration(ms, t)
  return t('message.stoppedDuration', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
}

/** Whether this Turn is the Session's latest and nothing is running, so its work can continue. */
function useResumable(
  { useChat, useSession, useAccess, useArchived }: Pick<ChatNodeViewProps<'turn-error'>, 'useChat' | 'useSession' | 'useAccess'>
    & Pick<InjectFace<TurnNoticeInjected>, 'useArchived'>,
  turn: number,
): boolean {
  const latest = useChat(snapshot => snapshot.timeline.turnOrder.at(-1) === turn)
  const canPromptSession = useSession(session => !session.running && !session.removed
    && (session.subagent === null || session.subagent.address.mode === 'continuable'))
  const archived = useArchived(value => value)
  const allowed = useAccess('session/prompt')
  return latest && canPromptSession && !archived && allowed
}

/** Notice for a Turn that failed, or that restart recovery closed. */
export const TurnErrorNodeView = memo(function TurnErrorNodeView({
  node, useChat, useSession, useAccess, useArchived, resume, openModelSettings, t,
}: ChatNodeViewProps<'turn-error'> & InjectFace<TurnNoticeInjected>) {
  const { message, code, turn } = node.data
  const resumable = useResumable({ useChat, useSession, useAccess, useArchived }, turn)
  const stopped = code === 'ACCOUNT_SIGNED_OUT' || code === 'INTERRUPTED'
  const text = failureMessage(message, code, t)
  const recorded = [code, message].filter(Boolean).join(' · ')
  return (
    <TurnNotice
      tone="danger"
      icon={code === 'INTERRUPTED' ? <IconWifiOffOutlineRegular size={16} /> : <IconWarningOutlineRegular size={16} />}
      title={stopped ? t('message.taskStopped') : t('message.turnError')}
      text={text}
      details={code === 'INTERRUPTED' || recorded === text ? undefined : { label: t('message.failure.details'), body: recorded }}
      action={<>
        {openModelSettings !== undefined && needsModelSettings(code) && (
          <Button variant="secondary" size="sm" onClick={openModelSettings}>{t('message.failure.settings')}</Button>
        )}
        {resumable && (
          <Button variant="secondary" size="sm" icon={<IconRefreshOutlineRegular size={14} />} onClick={resume}>
            {t('message.resume')}
          </Button>
        )}
      </>}
    />
  )
})

/** Notice for a Turn that a cancellation request ended. */
export const TurnStoppedNodeView = memo(function TurnStoppedNodeView({
  node, useChat, useSession, useAccess, useArchived, useAgentName, resume, t,
}: ChatNodeViewProps<'turn-stopped'> & InjectFace<TurnNoticeInjected>) {
  const { turn, byUser, elapsedMs } = node.data
  const resumable = useResumable({ useChat, useSession, useAccess, useArchived }, turn)
  const agent = useAgentName(name => name)
  const aborted = useChat(snapshot => abortedCall(snapshot, turn))
  const time = elapsedMs === undefined ? undefined : stoppedDuration(elapsedMs, t)
  return (
    <TurnNotice
      tone="neutral"
      icon={<IconShieldCheckOutlineRegular size={16} />}
      title={stoppedTitle(byUser, agent, time, t)}
      text={aborted ? t('message.stoppedCall') : undefined}
      action={resumable && (
        <Button variant="secondary" size="sm" icon={<IconPlayOutlineRegular size={14} />} onClick={resume}>
          {t('message.resume')}
        </Button>
      )}
    />
  )
})

/** Notice for a Turn that ended at the output-token cap. */
export const TurnMaxTokensNodeView = memo(function TurnMaxTokensNodeView({ t }: ChatNodeViewProps<'turn-max-tokens'>) {
  return (
    <TurnNotice tone="warning" icon={<IconWarningTriangleOutlineRegular size={16} />}
      title={t('message.maxTokens')} text={t('message.maxTokens.hint')} />
  )
})
