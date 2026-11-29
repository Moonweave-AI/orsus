/** One "New message" sheet: a To field where one recipient opens a direct message and 2 or more create a group. */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Input, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import { ChatAvatar } from './ChatPlaceholders.tsx'
import type { ChatChannelList, ChatChannelView, ChatMemberView } from './types.ts'
import css from './SpaceChat.module.css'

const MAX_NAME = 80
const MAX_OUTCOME = 280

/**
 * Pick recipients and start a conversation. One recipient reuses or opens the direct message through `onOpenDirect`;
 * two to the Host's cap create a group with a name, an outcome, and a lead agent.
 * @param props - Space candidates, the port, copy, and the callbacks for each outcome.
 * @returns the sheet.
 */
export function NewMessage({ list, port, t, onClose, onCreated, onOpenDirect }: {
  readonly list: ChatChannelList
  readonly port: SpaceChatPort
  readonly t: SpaceChatTranslate
  readonly onClose: () => void
  readonly onCreated: (channel: ChatChannelView) => void
  readonly onOpenDirect: (member: ChatMemberView) => void
}): ReactNode {
  const formId = useId()
  const [chosen, setChosen] = useState<readonly ChatMemberView[]>([])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<'all' | 'agent'>('all')
  const [name, setName] = useState('')
  const [named, setNamed] = useState(false)
  const [outcome, setOutcome] = useState('')
  const [leadId, setLeadId] = useState('')
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const operation = useRef<AbortController>()
  useEffect(() => () => { operation.current?.abort() }, [])

  const agents = chosen.filter(member => member.kind === 'agent')
  const group = chosen.length >= 2
  const tooMany = chosen.length > list.maxGroupRecipients
  const lead = agents.find(member => member.id === leadId) ?? agents[0]
  const suggested = useMemo(() => chosen.map(member => member.name).join(', ').slice(0, MAX_NAME), [chosen])
  const groupName = named ? name : suggested
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return list.candidates.filter(member => !chosen.some(row => row.kind === member.kind && row.id === member.id)
      && (kind === 'all' || member.kind === 'agent') && (needle === '' || member.name.toLowerCase().includes(needle)))
  }, [list.candidates, chosen, query, kind])
  const groupRequest = group && !tooMany && lead !== undefined && groupName.trim() !== '' && outcome.trim() !== ''
    ? {
      name: groupName.trim(), outcome: outcome.trim(), leadId: lead.id,
      members: chosen.map(member => ({ kind: member.kind, id: member.id })),
    }
    : undefined
  const ready = chosen.length === 1 || groupRequest !== undefined

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const first = chosen[0]
    if (operation.current !== undefined || !ready || first === undefined) return
    if (groupRequest === undefined) {
      onOpenDirect(first)
      return
    }
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setNotice(undefined)
    try {
      const result = await port.createGroup(groupRequest, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) onCreated(result.value)
      else setNotice(failureNotice(result.error))
    } catch {
      if (!controller.signal.aborted) setNotice({ key: 'error.generic' })
    } finally {
      if (!controller.signal.aborted) {
        operation.current = undefined
        setBusy(false)
      }
    }
  }
  const close = (): void => { if (!busy) onClose() }
  const submitLabel = group ? t('new.createGroup') : chosen[0] === undefined ? t('new.title') : t('new.dm', { name: chosen[0].name })

  return <Sheet open title={t('new.title')} description={t('new.description', { count: String(list.maxGroupRecipients) })}
    {...(css.channelSheet === undefined ? {} : { className: css.channelSheet })}
    {...(css.channelSheetContent === undefined ? {} : { contentClassName: css.channelSheetContent })}
    closeLabel={t('action.cancel')} onClose={close}
    footer={<>
      <Button disabled={busy} variant="ghost" onClick={close}>{t('action.cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} disabled={busy || !ready}>{submitLabel}</Button>
    </>}>
    <form id={formId} className={css.channelForm} onSubmit={(event) => { void submit(event) }}>
      <div className={css.channelField}>
        <label htmlFor={`${formId}-to`}>{t('new.to')}</label>
        <div className={css.toField}>
          {chosen.map(member => <span key={`${member.kind}:${member.id}`} className={css.token}>
            <ChatAvatar member={member} size={20} />
            <span>{member.name}</span>
            <button type="button" className={css.tokenRemove} aria-label={t('new.remove', { name: member.name })} disabled={busy}
              onClick={() => { setChosen(current => current.filter(row => row !== member)) }}>×</button>
          </span>)}
          <Input id={`${formId}-to`} value={query} data-modal-autofocus autoComplete="off" disabled={busy}
            placeholder={chosen.length === 0 ? t('new.toPlaceholder') : ''} onChange={(event) => { setQuery(event.target.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Backspace' && query === '') setChosen(current => current.slice(0, -1))
              if (event.key === 'Enter' && matches[0] !== undefined && query.trim() !== '') {
                event.preventDefault()
                const pick = matches[0]
                setChosen(current => [...current, pick])
                setQuery('')
              }
            }} />
        </div>
        <div className={css.pickerTabs} role="tablist" aria-label={t('new.kind')}>
          {(['all', 'agent'] as const).map(value => <Button key={value} variant={kind === value ? 'primary' : 'ghost'} size="sm" role="tab"
            aria-selected={kind === value} disabled={busy} onClick={() => { setKind(value) }}>{t(`new.kind.${value}`)}</Button>)}
        </div>
        <ul className={css.candidates} aria-label={t('new.to')}>
          {matches.map(member => <li key={`${member.kind}:${member.id}`}>
            <button type="button" disabled={busy} onClick={() => { setChosen(current => [...current, member]); setQuery('') }}>
              <ChatAvatar member={member} size={24} />
              <span>{member.name}</span>
              <span className={css.memberRole}>{t(member.kind === 'agent' ? 'member.agent' : 'member.person')}</span>
            </button>
          </li>)}
          {matches.length === 0 && <li className={css.hint}>{t('new.noMatch')}</li>}
        </ul>
        <p>{tooMany ? t('new.tooMany', { count: String(list.maxGroupRecipients) }) : t('new.hintOne')}</p>
      </div>
      {group && <>
        <div className={css.channelField}>
          <label htmlFor={`${formId}-name`}>{t('new.name')} <span aria-hidden="true">*</span></label>
          <Input id={`${formId}-name`} value={groupName} maxLength={MAX_NAME} disabled={busy} required autoComplete="off"
            onChange={(event) => { setName(event.target.value); setNamed(true) }} />
        </div>
        <div className={css.channelField}>
          <label htmlFor={`${formId}-outcome`}>{t('new.outcome')} <span aria-hidden="true">*</span></label>
          <textarea id={`${formId}-outcome`} value={outcome} className={css.channelTopicInput} rows={2} maxLength={MAX_OUTCOME}
            disabled={busy} required onChange={(event) => { setOutcome(event.target.value) }} />
          <p>{t('new.outcomeHelp')}</p>
        </div>
        <div className={css.channelField}>
          <label htmlFor={`${formId}-lead`}>{t('new.lead')}</label>
          {lead === undefined ? <p>{t('new.leadNone')}</p> : <>
            <select id={`${formId}-lead`} className={css.leadSelect} value={lead.id} disabled={busy}
              onChange={(event) => { setLeadId(event.target.value) }}>
              {agents.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
            <p>{t('new.leadHelp')}</p>
          </>}
        </div>
      </>}
      {notice !== undefined && <p className={css.problem} role="alert">{t(notice.key, notice.params)}</p>}
    </form>
  </Sheet>
}
