/**
 * Agent identity and plan progress shown in conversations and the sidebar.
 * @module @moonweaveai/orsus-client-ui-space/client/SpaceConversationIdentity
 */

import { Avatar as DsAvatar, ProgressTrack, PropertyPill, Tooltip } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { AgentRecord } from '@moonweaveai/orsus-api-space-controller/types'
import type { SpaceInjected } from './index.ts'
import css from './SpacePage.module.css'
import { SpaceIconValue } from './SpaceIconPicker.tsx'

/**
 * Render an agent's persisted glyph, image, or initial.
 * @param props - avatar metadata, display name, and loaded image URL.
 * @returns the decorative avatar.
 */
export function Avatar({
  avatar,
  name,
  src,
  kind = 'agent',
  size = 24,
}: {
  readonly avatar: AgentRecord['avatar']
  readonly name: string
  readonly src: string | undefined
  /** Agents render as rounded squares and people as circles, matching every other surface. */
  readonly kind?: 'human' | 'agent'
  readonly size?: 20 | 24 | 28 | 32
}) {
  return <span className={css.avatarSlot} aria-hidden="true"><DsAvatar kind={kind} name={name} size={size} {...(src === undefined ? {} : { src })}
    {...(avatar.kind === 'emoji' ? { artwork: <SpaceIconValue value={avatar.value} size={Math.round(size * 0.7)} /> } : {})} /></span>
}

/** Agent identity at the beginning of a consecutive run of that agent's replies. */
export function TurnIdentity({
  sessionId,
  seq,
  previousSeq,
  useSpace,
}: Pick<PropsRuntime<'conversation.chat.assistant.identity'>, 'sessionId' | 'seq' | 'previousSeq'> & Pick<SpaceInjected, 'useSpace'>) {
  const screen = useSpace(value => value)
  const binding = screen.bindings.find(item => item.sessionId === sessionId)
  const history = binding?.identityHistory ?? screen.snapshot?.assignments
    .filter(item => item.sessionId === sessionId).map(item => ({ seqFrom: item.seqFrom,
      agent: screen.snapshot?.agents.find(agent => agent.id === item.agentId) })) ?? []
  const assignedAt = (position: number) => history
    .filter(item => item.seqFrom <= position).sort((left, right) => right.seqFrom - left.seqFrom)[0]?.agent
  const currentAgent = binding === undefined ? undefined : { ...binding, id: binding.agentId }
  const agent = history.length === 0 ? currentAgent : assignedAt(seq)
  const previous = previousSeq === undefined ? undefined : history.length === 0 ? currentAgent : assignedAt(previousSeq)
  if (agent == null || (previous != null && previous.id === agent.id)) return null
  return (
    <p className={css.badge}>
      <Avatar
        avatar={agent.avatar}
        name={agent.name}
        src={agent.avatar.kind === 'image' ? screen.avatars[agent.avatar.blobId] : undefined}
      />
      <span>{agent.name}</span>
    </p>
  )
}

/** Weighted accepted progress for the active task; dropped items do not count. */
export function PlanMeter({
  sessionId,
  useSpace,
  t,
  openPage,
}: Pick<PropsRuntime<'conversation.input.overlay'>, 'sessionId'> & Pick<SpaceInjected, 'useSpace' | 't' | 'openPage'>) {
  const screen = useSpace(value => value)
  const run = screen.snapshot?.runs.find(item => item.sessionId === sessionId)
  const task = screen.snapshot?.taskMeta.find(item => item.pageId === run?.taskPageId)
  const items =
    screen.snapshot?.planItems.filter(
      item =>
        item.taskPageId === run?.taskPageId &&
        item.planRevision === task?.planRevision &&
        item.countable &&
        item.state !== 'dropped',
    ) ?? []
  const planned = items.reduce((sum, item) => sum + item.weight, 0)
  if (run === undefined || planned === 0) return null
  const accepted = items.reduce((sum, item) => sum + (item.state === 'accepted' ? item.weight : 0), 0)
  const countText = t('plan.count', { done: accepted, total: planned })
  return (
    <button
      type="button"
      className={css.planMeter}
      onClick={() => {
        openPage(run.taskPageId)
      }}
    >
      <ProgressTrack
        className={css.planTrack}
        value={accepted / planned}
        label={t('plan.progress', { ratio: Math.round((accepted / planned) * 100) })}
        valueText={countText}
      />
      <span>{countText}</span>
    </button>
  )
}

/**
 * Agent name and avatar for a conversation header.
 * @param props - binding and copy.
 * @returns the badge, or null when this session has no agent.
 */
export function AgentBadge({
  sessionId,
  useSpace,
  t,
  openPage,
}: Pick<PropsRuntime<'conversation.session.header.utilities'>, 'sessionId'> & Pick<SpaceInjected, 'useSpace' | 't' | 'openPage'>) {
  const screen = useSpace(value => value)
  const binding = screen.bindings.find(item => item.sessionId === sessionId)
  if (binding === undefined) return null
  return (
    <PropertyPill
      label={t('agent.badge', { name: binding.name })}
      onClick={() => {
        openPage(binding.pageId)
      }}
      icon={<Avatar
        avatar={binding.avatar}
        name={binding.name}
        src={binding.avatar.kind === 'image' ? screen.avatars[binding.avatar.blobId] : undefined}
      />}
    >
      {t('agent.badge', { name: binding.name })}
    </PropertyPill>
  )
}

/**
 * Display the persisted agent identity beside a sidebar topic without replacing its title or state.
 * @param props - row session and the shared permission-filtered workspace screen.
 * @returns the current avatar and name, or null for an unbound session.
 */
export function SidebarAgentIdentity({ sessionId, useSpace }:
Pick<PropsRuntime<'sidebar.session.row.identity'>, 'sessionId'> & Pick<SpaceInjected, 'useSpace'>) {
  const screen = useSpace(value => value)
  const binding = screen.bindings.find(item => item.sessionId === sessionId)
  if (binding === undefined) return null
  return <Tooltip label={binding.name} portal>
    <span className={css.sessionIdentity} aria-label={binding.name}>
      <Avatar avatar={binding.avatar} name={binding.name}
        src={binding.avatar.kind === 'image' ? screen.avatars[binding.avatar.blobId] : undefined} />
    </span>
  </Tooltip>
}
