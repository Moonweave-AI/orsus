/** Channel creation using the authenticated Space membership directory. */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Button, Checkbox, Input, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import { failureNotice, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type { ChatChannelList, ChatChannelView } from './types.ts'
import css from './SpaceChat.module.css'

/**
 * Create a named group channel and open it immediately after the Host stores it.
 * @param props - verified candidates, the creation endpoint, feedback, and dismissal commands.
 * @returns the channel creation sheet.
 */
export function CreateChannel({ list, port, t, onClose, onCreated }: {
  readonly list: ChatChannelList
  readonly port: SpaceChatPort
  readonly t: SpaceChatTranslate
  readonly onClose: () => void
  readonly onCreated: (channel: ChatChannelView) => void
}) {
  const formId = useId()
  const [name, setName] = useState('')
  const [topic, setTopic] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const operation = useRef<AbortController>()
  const slug = name.trim()
  const valid = /^[a-z0-9][a-z0-9-]{0,31}$/.test(slug)
  const duplicate = list.channels.some(channel => channel.scopeKind === 'group' && channel.name === slug)

  useEffect(() => () => { operation.current?.abort() }, [])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (operation.current !== undefined || !valid || duplicate) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setNotice(undefined)
    const members = list.candidates.filter(member => selected.has(`${member.kind}:${member.id}`))
    try {
      const result = await port.createChannel({
        scopeKind: 'group',
        scopeRef: slug,
        ...(topic.trim() === '' ? {} : { topic: topic.trim() }),
        humanIds: members.filter(member => member.kind === 'human').map(member => member.id),
        residentIds: members.filter(member => member.kind === 'agent').map(member => member.id),
      }, controller.signal)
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

  return <Sheet open title={t('create.title')} description={t('create.description')}
    {...(css.channelSheet === undefined ? {} : { className: css.channelSheet })}
    {...(css.channelSheetContent === undefined ? {} : { contentClassName: css.channelSheetContent })}
    closeLabel={t('action.cancel')} onClose={close}
    footer={<>
      <Button disabled={busy} variant="ghost" onClick={close}>{t('action.cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} disabled={busy || !valid || duplicate}>{t('create.submit')}</Button>
    </>}>
    <form id={formId} className={css.channelForm} onSubmit={(event) => { void submit(event) }}>
      <div className={css.channelField}>
        <label htmlFor={`${formId}-name`}>{t('create.name')} <span aria-hidden="true">*</span></label>
        <Input id={`${formId}-name`} value={name} required data-modal-autofocus autoComplete="off"
          icon={<span aria-hidden="true">#</span>}
          maxLength={32} disabled={busy} aria-invalid={slug !== '' && (!valid || duplicate)}
          aria-describedby={`${formId}-hint`} onChange={(event) => { setName(event.target.value.toLowerCase()) }} />
        <p id={`${formId}-hint`}>{t(duplicate ? 'create.duplicate' : 'create.format')}</p>
      </div>
      <div className={css.channelField}>
        <label htmlFor={`${formId}-topic`}>{t('create.topic')}</label>
        <textarea id={`${formId}-topic`} value={topic} className={css.channelTopicInput}
          rows={2} maxLength={200} disabled={busy} onChange={(event) => { setTopic(event.target.value) }} />
        <p>{t('create.topicHelp')}</p>
      </div>
      {list.candidates.length > 0 && <fieldset className={css.channelCandidates} disabled={busy}>
        <legend>{t('create.members')}</legend>
        <details>
          <summary>{selected.size === 0 ? t('create.memberPicker') : t('channel.members', { count: selected.size })}</summary>
          {list.candidates.map((member) => {
            const key = `${member.kind}:${member.id}`
            return <Checkbox key={key} label={member.name} checked={selected.has(key)} onChange={(checked) => {
              /* jscpd:ignore-start -- sharing would need a new package dependency. */
              setSelected((current) => {
                const next = new Set(current)
                if (checked) next.add(key)
                else next.delete(key)
                return next
              })
              /* jscpd:ignore-end */
            }} />
          })}
        </details>
      </fieldset>}
      {notice !== undefined && <p className={css.problem} role="alert">{t(notice.key, notice.params)}</p>}
    </form>
  </Sheet>
}
