/** Group settings dialog: name, goal, lead, reply mode, hop cap, mute, leave, and delete. */
import { useState, type ReactNode } from 'react'
import {
  Button, ConfirmDialog, QuietArea, Select, SegmentedControl, SettingRow, SettingsDialog, Switch,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { ChatChannelList, ChatChannelView, ChatReplyMode } from './types.ts'

type Danger = 'leave' | 'delete'

/** Props of {@link GroupSettings}. */
export interface GroupSettingsProps {
  /** The group; its `group` field must be present. */
  readonly channel: ChatChannelView
  /** Directory and limits of the page. */
  readonly list: ChatChannelList
  /** Principal id of the signed-in member; only the group's creator may delete it. */
  readonly viewerId: string
  readonly port: SpaceChatPort
  readonly t: SpaceChatTranslate
  readonly accessSignal: AbortSignal | undefined
  /** Called with the changed group after a save or leave. */
  readonly onChanged: (channel: ChatChannelView) => void
  /** Called after a deletion, when the conversation list must reload. */
  readonly onListChanged: () => void
  readonly onClose: () => void
}

/**
 * Edit one group's settings together and save them with one footer action. Muting applies in place. Leaving and
 * deleting ask for confirmation first and state what stays readable or restorable.
 * @param props - the group, limits, port, and callbacks.
 * @returns the settings dialog, with a confirmation dialog while one is pending.
 */
export function GroupSettings({
  channel, list, viewerId, port, t, accessSignal, onChanged, onListChanged, onClose,
}: GroupSettingsProps): ReactNode {
  const group = channel.group
  const [name, setName] = useState(channel.name)
  const [outcome, setOutcome] = useState(group?.outcome ?? '')
  const [leadId, setLeadId] = useState(group?.leadId ?? '')
  const [mode, setMode] = useState<ChatReplyMode>(group?.replyMode ?? 'lead')
  const [hops, setHops] = useState(group?.maxHops ?? list.maxHandoffHops)
  const [confirm, setConfirm] = useState<Danger>()
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  if (group === undefined) return null
  const agents = channel.members.filter(member => member.kind === 'agent')
  const hopOptions = [1, 2, 4, 8].filter(count => count <= list.maxHandoffHops)
  if (!hopOptions.includes(hops)) hopOptions.push(hops)
  const dirty = name.trim() !== channel.name || outcome.trim() !== group.outcome || leadId !== group.leadId
    || mode !== group.replyMode || hops !== group.maxHops
  const canDelete = group.createdById === viewerId
  const run = <T,>(call: () => Promise<RemoteResult<T>>, done: (value: T) => void): void => {
    if (busy) return
    setBusy(true)
    setNotice(undefined)
    void call().then((result) => {
      if (accessSignal?.aborted === true) return
      if (result.ok) done(result.value)
      else { setNotice(failureNotice(result.error)); setConfirm(undefined) }
    }, () => { if (accessSignal?.aborted !== true) { setNotice({ key: 'error.generic' }); setConfirm(undefined) } })
      .finally(() => { setBusy(false) })
  }
  const save = (): void => {
    run(() => port.updateGroup({
      channelId: channel.id, name: name.trim(), outcome: outcome.trim(), leadId, replyMode: mode, maxHops: hops,
    }, accessSignal), (value) => { onChanged(value); onClose() })
  }
  const mute = (muted: boolean): void => {
    run(() => port.setPreference({ channelId: channel.id, muted }, accessSignal), () => { onChanged({ ...channel, muted }) })
  }
  const danger = [
    { title: t('settings.leave'), desc: t('settings.leaveHelp'), label: t('settings.leave'), onClick: () => { setConfirm('leave') } },
    ...(canDelete
      ? [{ title: t('settings.delete'), desc: t('settings.deleteHelp', { days: String(list.groupRetentionDays) }), label: t('settings.delete'), onClick: () => { setConfirm('delete') } }]
      : []),
  ]
  return <>
    <SettingsDialog title={name} onTitle={setName} nameLabel={t('settings.name')} onClose={onClose} closeLabel={t('settings.close')}
      danger={danger} dangerTitle={t('settings.dangerZone')}
      footer={<>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>{t('action.cancel')}</Button>
        <Button variant="primary" size="sm" disabled={busy || !dirty || name.trim() === '' || outcome.trim() === ''} onClick={save}>
          {t('details.save')}
        </Button>
      </>}>
      <SettingRow layout="stacked" label={t('details.outcome')}
        control={<QuietArea value={outcome} onChange={setOutcome} label={t('details.outcome')} maxLength={280} />} />
      <SettingRow label={t('details.lead')}
        control={<Select placeholder={t('details.addPick')} ariaLabel={t('details.lead')} value={leadId} onChange={setLeadId}
          options={agents.map(member => ({ id: member.id, label: member.name }))} />} />
      <SettingRow label={t('settings.replyMode')} desc={t(mode === 'lead' ? 'settings.replyLead' : 'settings.replyMention')}
        control={<SegmentedControl id="space-chat-reply-mode" label={t('settings.replyMode')} value={mode} onChange={setMode}
          options={[{ value: 'lead', label: t('settings.modeLead') }, { value: 'mention', label: t('settings.modeMention') }]} />} />
      <SettingRow label={t('settings.hops')} desc={t('settings.hopsHelp')}
        control={<Select placeholder={t('settings.hops')} ariaLabel={t('settings.hops')} value={String(hops)} onChange={(id) => { setHops(Number(id)) }}
          options={hopOptions.map(count => ({ id: String(count), label: String(count) }))} />} />
      <SettingRow label={t('settings.mute')} desc={t('settings.muteHelp')}
        control={<Switch size="sm" label={t('settings.mute')} checked={channel.muted} disabled={busy} onChange={mute} />} />
      {notice !== undefined && <p role="alert">{t(notice.key, notice.params)}</p>}
    </SettingsDialog>
    {confirm !== undefined && <ConfirmDialog
      title={t(confirm === 'leave' ? 'settings.leaveTitle' : 'settings.deleteTitle', { name: channel.name })}
      confirmLabel={t(confirm === 'leave' ? 'settings.leave' : 'settings.delete')} cancelLabel={t('action.cancel')}
      closeLabel={t('settings.close')} onClose={() => { setConfirm(undefined) }}
      onConfirm={() => {
        if (confirm === 'leave') {
          run(() => port.leaveGroup({ channelId: channel.id }, accessSignal), (value) => {
            onChanged(value.channel)
            onListChanged()
            onClose()
          })
        } else {
          run(() => port.deleteGroup({ channelId: channel.id }, accessSignal), () => { onListChanged(); onClose() })
        }
      }}>
      <p>{t(confirm === 'leave' ? 'settings.leaveConsequence' : 'settings.deleteConsequence', { days: String(list.groupRetentionDays) })}</p>
    </ConfirmDialog>}
  </>
}
