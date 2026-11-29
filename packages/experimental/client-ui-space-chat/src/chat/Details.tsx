/** Collapsible right panel: outcome, lead agent, members, recent files, linked sessions. */
import { useState, type ReactNode } from 'react'
import { Button, IconCloseOutlineRegular, Tag, Tooltip, type AgentAvatarState } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { ChatAvatar } from './ChatPlaceholders.tsx'
import { GroupSettings } from './GroupSettings.tsx'
import { SessionChip, sessionStateKey } from './SessionChip.tsx'
import { MessageAttachments } from './MessageAttachments.tsx'
import { failureNotice, recentFiles, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { ChatChannelList, ChatChannelView, ChatDetachResult, ChatLinkedSessionView, ChatMemberView, ChatMessageView, ChatRunView } from './types.ts'
import css from './SpaceChat.module.css'

/** Most files the Files section lists. */
const RECENT_FILES = 6

/** One work Session reachable from this conversation. */
export interface LinkedSession {
  readonly run: ChatRunView
  readonly messageId: string
}

/**
 * Show who and what the conversation is for. A group's outcome and lead are editable; members can be added and
 * removed through the Host, which keeps the lead and the minimum size.
 * @param props - the conversation, directory, states, linked sessions, port, and callbacks.
 * @returns the aside landmark.
 */
export function Details({
  channel, messages, list, viewerId, states, sessions, links, onOpenLink, port, t, accessSignal, onClose, onChanged, onListChanged,
  onOpenSession, onStop,
}: {
  readonly channel: ChatChannelView
  /** Loaded timeline, for the recent files list. */
  readonly messages: readonly ChatMessageView[]
  readonly list: ChatChannelList
  readonly viewerId: string
  readonly states: Readonly<Record<string, AgentAvatarState>>
  readonly sessions: readonly LinkedSession[]
  readonly links: readonly ChatLinkedSessionView[]
  readonly onOpenLink: ((sessionId: string) => void) | undefined
  readonly port: SpaceChatPort
  readonly t: SpaceChatTranslate
  readonly accessSignal: AbortSignal | undefined
  readonly onClose: () => void
  readonly onChanged: (channel: ChatChannelView) => void
  readonly onListChanged: () => void
  readonly onOpenSession: (session: LinkedSession) => void
  readonly onStop: (member: ChatMemberView) => void
}): ReactNode {
  const group = channel.group
  const files = recentFiles(messages, RECENT_FILES)
  const [editing, setEditing] = useState(false)
  const [outcome, setOutcome] = useState(group?.outcome ?? '')
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const [settings, setSettings] = useState(false)
  const addable = list.candidates.filter(candidate =>
    !channel.members.some(member => member.kind === candidate.kind && member.id === candidate.id))
  const run = (call: () => Promise<RemoteResult<ChatChannelView | ChatDetachResult>>, done?: () => void): void => {
    if (busy) return
    setBusy(true)
    setNotice(undefined)
    void call().then((result) => {
      if (accessSignal?.aborted === true) return
      if (result.ok) {
        if ('channel' in result.value) {
          onChanged(result.value.channel)
          if (result.value.cancelledHandoffs > 0) setNotice({ key: 'details.removedFrozen', params: { count: String(result.value.cancelledHandoffs) } })
        } else onChanged(result.value)
        done?.()
      }
      else setNotice(failureNotice(result.error))
    }, () => { if (accessSignal?.aborted !== true) setNotice({ key: 'error.generic' }) }).finally(() => { setBusy(false) })
  }
  const agents = channel.members.filter(member => member.kind === 'agent')
  return (
    <aside id="space-chat-members" className={css.members} aria-label={t('details.title')}>
      <div className={css.membersHead}>
        <h2>{t('details.title')}</h2>
        <Tooltip label={t('details.hide')}>
          <Button size="sm" className={css.iconButton} aria-label={t('details.hide')} icon={<IconCloseOutlineRegular size={14} />} onClick={onClose} />
        </Tooltip>
      </div>
      {group !== undefined && <section className={css.detailBlock}>
        <h3>{t('details.outcome')}</h3>
        {editing
          ? <form className={css.detailForm} onSubmit={(event) => {
            event.preventDefault()
            run(() => port.updateGroup({ channelId: channel.id, outcome: outcome.trim() }, accessSignal), () => { setEditing(false) })
          }}>
            <textarea className={css.channelTopicInput} rows={3} maxLength={280} value={outcome} aria-label={t('details.outcome')}
              onChange={(event) => { setOutcome(event.target.value) }} disabled={busy} />
            <Button type="submit" size="sm" variant="primary" disabled={busy || outcome.trim() === ''}>{t('details.save')}</Button>
          </form>
          : <p className={css.detailText}>{group.outcome}
            <Button variant="ghost" size="sm" onClick={() => { setOutcome(group.outcome); setEditing(true) }}>{t('details.edit')}</Button></p>}
        <label className={css.detailLabel} htmlFor="space-chat-lead">{t('details.lead')}</label>
        <select id="space-chat-lead" className={css.leadSelect} value={group.leadId} disabled={busy}
          onChange={(event) => { run(() => port.updateGroup({ channelId: channel.id, leadId: event.target.value }, accessSignal)) }}>
          {agents.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
        <p className={css.hint}>{t('details.private')}</p>
        <Button variant="outline" size="sm" onClick={() => { setSettings(true) }}>{t('settings.open')}</Button>
      </section>}
      <section className={css.detailBlock}>
        <h3>{t('channel.members', { count: channel.members.length })}</h3>
        <ul>
          {channel.members.map((member) => {
            const state = member.kind === 'agent' ? states[member.id] : undefined
            return <li key={`${member.kind}:${member.id}`}>
              <ChatAvatar member={member} {...(state === undefined ? {} : { state, stateLabel: t(`state.${state}`) })} />
              <div className={css.memberName}>
                <span>{member.name}</span>
                <span className={css.memberRole}>{t(member.kind === 'agent' ? 'member.agent' : 'member.person')}</span>
              </div>
              {group?.leadId === member.id && <Tag tone="outline">{t('details.leadBadge')}</Tag>}
              {state !== undefined && (state === 'thinking' || state === 'working') &&
                <Button variant="ghost" size="sm" aria-label={t('details.stopAgent', { name: member.name })} onClick={() => { onStop(member) }}>
                  {t('action.stop')}
                </Button>}
              {group !== undefined && group.leadId !== member.id &&
                <Button variant="ghost" size="sm" className={css.iconButton} disabled={busy} aria-label={t('details.removeMember', { name: member.name })}
                  icon={<IconCloseOutlineRegular size={14} />}
                  onClick={() => {
                    run(() => port.removeMember({ channelId: channel.id, member: { kind: member.kind, id: member.id } }, accessSignal))
                  }} />}
            </li>
          })}
        </ul>
        {group !== undefined && addable.length > 0 && <select className={css.leadSelect} value="" disabled={busy} aria-label={t('details.addMember')}
          onChange={(event) => {
            const [kind, id] = event.target.value.split(':')
            if ((kind === 'agent' || kind === 'human') && id !== undefined) {
              run(() => port.addMember({ channelId: channel.id, member: { kind, id } }, accessSignal))
            }
          }}>
          <option value="">{t('details.addPick')}</option>
          {addable.map(member => <option key={`${member.kind}:${member.id}`} value={`${member.kind}:${member.id}`}>{member.name}</option>)}
        </select>}
      </section>
      <section className={css.detailBlock}>
        <h3>{t('details.files')}</h3>
        {files.length === 0 ? <p className={css.hint}>{t('details.noFiles')}</p> : <ul>
          {files.map(({ message, file }) => <li key={`${message.id}:${file.id}`}>
            <MessageAttachments channelId={channel.id} messageId={message.id} files={[file]} port={port}
              accessSignal={accessSignal} t={t} />
            <span className={css.memberRole}>{message.author.name}</span>
          </li>)}
        </ul>}
      </section>
      <section className={css.detailBlock}>
        <h3>{t('details.sessions')}</h3>
        {links.length > 0 && <ul>
          {links.map(link => <li key={link.sessionId}>
            <SessionChip link={link} state={states[sessionStateKey(link.sessionId)] ?? 'idle'} t={t} onOpen={onOpenLink} />
          </li>)}
        </ul>}
        {sessions.length === 0 && links.length === 0 ? <p className={css.hint}>{t('details.noSessions')}</p> : sessions.length === 0 ? null : <ul>
          {sessions.map(session => <li key={session.run.sessionId}>
            <Button variant="ghost" size="sm" onClick={() => { onOpenSession(session) }}>{t('run.title', { name: session.run.resident.name })}</Button>
          </li>)}
        </ul>}
      </section>
      {notice !== undefined && <p className={notice.key === 'details.removedFrozen' ? css.result : css.problem} role="alert">{t(notice.key, notice.params)}</p>}
      {settings && <GroupSettings channel={channel} list={list} viewerId={viewerId} port={port} t={t} accessSignal={accessSignal}
        onChanged={onChanged} onListChanged={onListChanged} onClose={() => { setSettings(false) }} />}
    </aside>
  )
}
