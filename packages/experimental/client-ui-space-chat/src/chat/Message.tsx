import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconCheckCircleOutlineRegular, IconCheckOutlineRegular, IconCopyOutlineRegular, IconEllipsisOutlineRegular, Input, Menu, MenuItemButton, Modal, Tag, Tooltip, type TagTone } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { MessageAttachments } from './MessageAttachments.tsx'
import { DeliveryResults } from './DeliveryResults.tsx'
import { failureNotice, formatTime, mentionRuns, skipKey, type Notice, type SpaceChatTranslate } from './model.ts'
import type { SpaceChatPort } from './port.ts'
import type {
  ChatCardAct, ChatCardView, ChatChannelView, ChatDeliveryView, ChatMessageView, ChatReassignResult, ChatRunView,
} from './types.ts'
import css from './SpaceChat.module.css'
import { ChatAvatar } from './ChatPlaceholders.tsx'

/** Props of one message row with its card, task link, actions, and delivery results. */
export interface MessageProps {
  /** The message. */
  readonly message: ChatMessageView
  /** The channel the message belongs to. */
  readonly channel: ChatChannelView
  /** Principal id of the signed-in member. */
  readonly viewerId: string
  /** Epoch milliseconds the page was assembled, for short times. */
  readonly generatedAt: number
  /** Port that serves the card actions and the conversion. */
  readonly port: SpaceChatPort
  /** Translate in the chat namespace. */
  readonly t: SpaceChatTranslate
  /** Delivery results kept from posting this message. */
  readonly deliveries: readonly ChatDeliveryView[] | undefined
  /** Called after an action changed server state, so the timeline reloads. */
  readonly onChanged: () => void
  /** Quote this message in the channel composer. */
  readonly onReply?: () => void
  /** Open a new work Session with an unsent draft quoting this message. */
  readonly onStartWork?: (() => void) | undefined
  /** Quoted message when it is loaded in this same timeline. */
  readonly quoted?: ChatMessageView | undefined
  /** Called when the member dismisses the delivery results. */
  readonly onDismissDeliveries: () => void
  /** Active membership used for attachment reads and source navigation. */
  readonly accessSignal?: AbortSignal | undefined
  /** Open a canonical link under the viewing member's current source permissions. */
  readonly openReference?: ((url: string, signal?: AbortSignal) => Promise<void>) | undefined
  /** Native authorized turn output following this message. */
  readonly nativeRuns?: ReactNode
  /** Replies loaded in this timeline; the replies button shows when positive. */
  readonly replyCount?: number
  /** Open the replies of this message. */
  readonly onOpenReplies?: () => void
}

const REACTIONS = ['👍', '❤️', '🎉', '👀', '🙏'] as const

type Panel = 'reassign' | 'freeze' | 'escalate'

interface Outcome {
  readonly tone: 'info' | 'warning' | 'error'
  readonly notice: Notice
}

const ACT_TONE: Readonly<Record<ChatCardAct, TagTone>> = {
  inform: 'neutral', request: 'info', accept: 'success', reject: 'danger', handoff: 'neutral',
  cfp: 'info', bid: 'neutral', award: 'success', escalate: 'warning', meeting: 'info',
}

const STATE_TONE: Readonly<Record<ChatCardView['threadState'], TagTone>> = { open: 'success', frozen: 'warning', closed: 'neutral' }

/**
 * Render one message: author, time, text with mentions, a structured card for a bus envelope, a task link, the
 * actions the viewer may take, and the delivery results kept from posting it. Every action result is shown in place:
 * a refusal or a partial result is never reduced to a silent success.
 * @param props - the message, its channel, the port, and callbacks.
 * @returns the message row.
 */
export function Message({
  message, channel, viewerId, generatedAt, port, t, deliveries, onChanged, onDismissDeliveries,
  onReply, quoted, nativeRuns, openReference, accessSignal, onStartWork, replyCount = 0, onOpenReplies,
}: MessageProps): ReactNode {
  const [referenceProblem, setReferenceProblem] = useState(false)
  const [copied, setCopied] = useState(false)
  const [panel, setPanel] = useState<Panel>()
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>()
  const trigger = useRef<HTMLButtonElement | null>(null)
  const result = useRef<HTMLParagraphElement>(null)
  const inflight = useRef(false)
  const mine = message.author.kind === 'human' && message.author.id === viewerId
  const card = message.card
  const open = card?.threadState === 'open'
  const canConvert = channel.canConvert && message.taskId === undefined
  const owners = channel.members.filter(member => member.kind === 'agent')

  useEffect(() => {
    if (outcome !== undefined && panel === undefined) result.current?.focus()
  }, [outcome, panel])

  const close = (): void => {
    setPanel(undefined)
    trigger.current?.focus()
  }
  const show = (next: Panel, button: HTMLButtonElement): void => {
    trigger.current = button
    setOutcome(undefined)
    setPanel(next)
  }
  const finish = <T,>(result: RemoteResult<T>, success: (value: T) => Outcome): void => {
    setBusy(false)
    if (!result.ok) {
      setOutcome({ tone: 'error', notice: failureNotice(result.error) })
      return
    }
    setOutcome(success(result.value))
    setPanel(undefined)
    onChanged()
  }
  const run = <T,>(call: () => Promise<RemoteResult<T>>, success: (value: T) => Outcome): void => {
    if (inflight.current) return
    inflight.current = true
    setBusy(true)
    setOutcome(undefined)
    void call().then((result) => { inflight.current = false; finish(result, success) }, () => {
      inflight.current = false
      setBusy(false)
      setOutcome({ tone: 'error', notice: { key: 'error.generic' } })
    })
  }

  const convert = (): void => {
    run(() => port.convertToTask({ messageId: message.id }), (value) => {
      const params = { id: value.taskId }
      if (value.backlink === 'failed') return { tone: 'warning', notice: { key: 'result.convert.failed', params } }
      return { tone: 'info', notice: { key: value.backlink === 'existing' ? 'result.convert.existing' : 'result.convert.written', params } }
    })
  }
  const reassign = (owner: { readonly id: string; readonly name: string }): void => {
    run(() => port.reassign({ messageId: message.id, residentId: owner.id }), value => reassignOutcome(value, owner.name, t))
  }
  const freeze = (reason: string): void => {
    run(() => port.freeze({ messageId: message.id, reason }), (): Outcome => ({ tone: 'info', notice: { key: 'result.freeze' } }))
  }
  const escalate = (): void => {
    run(() => port.escalate({ messageId: message.id }), (value): Outcome => ({
      tone: 'info', notice: { key: 'result.escalate', params: { name: value.target } },
    }))
  }

  const [editing, setEditing] = useState<string>()
  const [picking, setPicking] = useState(false)
  const react = (emoji: string): void => {
    setPicking(false)
    run(() => port.reactMessage({ messageId: message.id, emoji }), (): Outcome => ({ tone: 'info', notice: { key: 'result.reacted' } }))
  }
  const pin = (): void => {
    run(() => port.pinMessage({ messageId: message.id, pinned: message.pinned === undefined }),
      (): Outcome => ({ tone: 'info', notice: { key: message.pinned === undefined ? 'result.pinned' : 'result.unpinned' } }))
  }
  const saveEdit = (content: string): void => {
    run(() => port.editMessage({ messageId: message.id, content }), (): Outcome => {
      setEditing(undefined)
      return { tone: 'info', notice: { key: 'result.edited' } }
    })
  }
  const remove = (): void => {
    run(() => port.deleteMessage({ messageId: message.id }), (): Outcome => ({ tone: 'info', notice: { key: 'result.deleted' } }))
  }
  const restore = (): void => {
    run(() => port.restoreMessage({ messageId: message.id }), (): Outcome => ({ tone: 'info', notice: { key: 'result.restored' } }))
  }
  const runs = mentionRuns(message.content, channel.members)
  if (message.deleted !== undefined) {
    return (
      <li className={css.message} data-deleted="true">
        <p className={css.hint}>{t('message.deleted')}</p>
        {message.canDelete && <Button variant="ghost" size="sm" disabled={busy} onClick={restore}>{t('message.undo')}</Button>}
        {outcome !== undefined && outcome.tone !== 'info' && <p className={css.problem} role="alert">{t(outcome.notice.key, outcome.notice.params)}</p>}
      </li>
    )
  }
  const copy = (): void => {
    void navigator.clipboard.writeText(runs.map(run => run.text).join('')).then(() => {
      setCopied(true)
      setTimeout(() => { setCopied(false) }, 1500)
    }, () => { setOutcome({ tone: 'error', notice: { key: 'error.generic' } }) })
  }
  return (
    <li className={css.message} data-mine={mine ? 'true' : undefined} data-card={card === undefined ? undefined : card.act}>
      <ChatAvatar member={message.author} />
      <div className={css.byline}>
        <span className={css.author}>{mine ? t('message.you') : message.author.name}</span>
        <time dateTime={new Date(message.createdAt).toISOString()}>{formatTime(message.createdAt, generatedAt, t('locale.tag'))}</time>
        {message.editedAt === undefined ? null : <span>{t('message.edited')}</span>}
        {<div className={css.messageActions}>
          {message.content !== '' && <Tooltip label={t(copied ? 'message.copied' : 'message.copy')}>
            <Button className={css.iconButton} variant="ghost" size="sm" onClick={copy} aria-label={t('message.copy')}
              icon={copied ? <IconCheckOutlineRegular size={16} /> : <IconCopyOutlineRegular size={16} />} />
          </Tooltip>}
          {onReply && <Button variant="ghost" size="sm" onClick={onReply}>{t('message.reply')}</Button>}
          <Menu open={picking} onClose={() => { setPicking(false) }} align="end" portal autoFocus dense
            anchor={<Button variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={picking} disabled={busy}
              onClick={() => { setPicking(value => !value) }}>{t('message.react')}</Button>}>
            {REACTIONS.map(emoji => <MenuItemButton key={emoji} onSelect={() => { react(emoji) }}>{emoji}</MenuItemButton>)}
          </Menu>
          <Button variant="ghost" size="sm" disabled={busy} onClick={pin}>{t(message.pinned === undefined ? 'message.pin' : 'message.unpin')}</Button>
          {message.canEdit && <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setEditing(message.content) }}>{t('message.edit')}</Button>}
          {message.canDelete && <Button variant="ghost" size="sm" disabled={busy} onClick={remove}>{t('message.delete')}</Button>}
          {onStartWork && <Button variant="ghost" size="sm" onClick={onStartWork}>{t('work.fromMessage')}</Button>}
          {canConvert && <Tooltip label={t('action.convert')}>
            <Button className={css.iconButton} variant="ghost" size="sm" disabled={busy} onClick={convert}
              aria-label={t('action.convert')} icon={<IconCheckCircleOutlineRegular size={16} />} />
          </Tooltip>}
        </div>}
      </div>
      {card === undefined ? null : <CardHeader card={card} t={t} />}
      {quoted && <blockquote className={css.quote}>
        <strong>{quoted.author.name}</strong>
        <p>{mentionRuns(quoted.content, channel.members).map(run => run.text).join('')}</p>
      </blockquote>}
      {editing !== undefined && <form className={css.panel} onSubmit={(event) => {
        event.preventDefault()
        if (editing.trim() !== '') saveEdit(editing.trim())
      }}>
        <Input value={editing} aria-label={t('message.edit')} data-modal-autofocus onChange={(event) => { setEditing(event.target.value) }} disabled={busy} />
        <div className={css.panelButtons}>
          <Button variant="primary" size="sm" type="submit" disabled={busy || editing.trim() === ''}>{t('details.save')}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setEditing(undefined) }}>{t('action.cancel')}</Button>
        </div>
      </form>}
      {editing === undefined && message.content !== '' && <p className={css.content}>
        {runs.map((run, index) => run.mention
          ? <span key={index} className={css.mention}>{run.text}</span>
          : <span key={index}>{run.text}</span>)}
      </p>}
      {message.pinned !== undefined && <Tag tone="outline">{t('message.pinned')}</Tag>}
      {message.reactions !== undefined && message.reactions.length > 0 && <ul className={css.refs} aria-label={t('message.reactions')}>
        {message.reactions.map(reaction => <li key={reaction.emoji}>
          <Button size="sm" disabled={busy} aria-label={t('message.reactionCount', { emoji: reaction.emoji, count: String(reaction.by.length) })}
            onClick={() => { react(reaction.emoji) }}>{reaction.emoji} {reaction.by.length}</Button>
        </li>)}
      </ul>}
      {message.attachments !== undefined && message.attachments.length > 0 &&
        <MessageAttachments channelId={channel.id} messageId={message.id} files={message.attachments}
          port={port} accessSignal={accessSignal} t={t} />}
      {message.refs.length === 0 && message.taskId === undefined ? null : (
        <ul className={css.refs}>
          {message.refs.filter(ref => ref.kind !== 'message' || ref.id !== quoted?.id).map(ref => <li key={`${ref.kind}:${ref.id}`}>
            {ref.kind === 'reference' ? <Button size="sm" disabled={openReference === undefined} onClick={() => {
              setReferenceProblem(false)
              void openReference?.(ref.id, accessSignal).catch(() => {
                if (!accessSignal?.aborted) setReferenceProblem(true)
              })
            }}>{ref.label ?? t('composer.sharedReference')}</Button>
              : <Tag tone={ref.kind === 'task' ? 'info' : 'outline'}>{t(`card.ref.${ref.kind}`, { id: ref.id })}</Tag>}
          </li>)}
        </ul>
      )}
      {referenceProblem && <p className={css.problem} role="alert">{t('composer.openReferenceFailed')}</p>}
      {card === undefined ? null : (
        <div className={css.actions} role="group" aria-label={t('action.group', { act: t(`card.act.${card.act}`) })}>
          <Button variant="outline" size="sm" disabled={busy || !open} aria-expanded={panel === 'reassign'} onClick={(event) => { show('reassign', event.currentTarget) }}>
            {t('action.reassign')}
          </Button>
          <Button variant="outline" size="sm" disabled={busy || !open} aria-expanded={panel === 'freeze'} onClick={(event) => { show('freeze', event.currentTarget) }}>
            {t('action.freeze')}
          </Button>
          <Button variant="outline" size="sm" disabled={busy || !open} aria-expanded={panel === 'escalate'} onClick={(event) => { show('escalate', event.currentTarget) }}>
            {t('action.escalate')}
          </Button>
        </div>
      )}
      {card === undefined || open ? null : (
        <p className={css.hint}>{t('card.locked', { state: t(`card.state.${card.threadState}`) })}</p>
      )}
      {panel === undefined ? null : (
        <ActionPanel
          panel={panel} owners={owners} busy={busy} t={t} onCancel={close}
          onReassign={reassign} onFreeze={freeze} onEscalate={escalate}
        />
      )}
      {outcome === undefined ? null : (
        <p ref={result} tabIndex={-1} className={outcome.tone === 'info' ? css.result : css.problem} role={outcome.tone === 'info' ? 'status' : 'alert'}>
          {t(outcome.notice.key, outcome.notice.params)}
        </p>
      )}
      {replyCount > 0 && onOpenReplies !== undefined && <Button variant="ghost" size="sm" className={css.replyCount} onClick={onOpenReplies}>
        {t('replies.count', { count: String(replyCount) })}
      </Button>}
      {deliveries === undefined ? null : <DeliveryResults deliveries={deliveries} t={t} onDismiss={onDismissDeliveries} />}
      {nativeRuns}
    </li>
  )
}

function reassignOutcome(value: ChatReassignResult, name: string, t: SpaceChatTranslate): Outcome {
  switch (value.taskWrite) {
    case 'channel': {
      const { delivery } = value
      if (delivery.status === 'skipped') return {
        tone: 'warning', notice: { key: 'run.handoffSkipped', params: { name, reason: t(skipKey(delivery.reason)) } },
      }
      if (delivery.status === 'failed') return { tone: 'error', notice: { key: 'run.handoffFailed', params: { name } } }
      return { tone: 'info', notice: { key: 'run.handoff', params: { name } } }
    }
    case 'failed':
      return {
        tone: 'warning',
        notice: { key: 'result.reassign.failed', params: { name, id: value.taskId, detail: value.taskError.message } },
      }
    case 'assigned':
      return { tone: 'info', notice: { key: 'result.reassign.assigned', params: { name, id: value.taskId } } }
    case 'not-linked':
      return { tone: 'info', notice: { key: 'result.reassign.notLinked', params: { name } } }
  }
}

/**
 * Present the authorized reply, Session actions, and persistent freeze state for one channel delivery.
 * @param props - the delivery, reply, action port, and timeline callbacks.
 * @returns the run region with its header controls and action feedback.
 */
export function ChannelRun({ run, message, channel, port, t, onChanged, onOpen, children, accessSignal }: {
  readonly run: ChatRunView
  readonly message: ChatMessageView
  readonly channel: ChatChannelView
  readonly port: SpaceChatPort
  readonly t: SpaceChatTranslate
  readonly onChanged: () => void
  readonly onOpen: () => void
  readonly children: ReactNode
  readonly accessSignal?: AbortSignal | undefined
}): ReactNode {
  const [expanded, setExpanded] = useState(false)
  const [panel, setPanel] = useState<Panel>()
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>()
  const inflight = useRef(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  const manageable = run.canManage === true && run.frozenReason === undefined
  const owners = channel.members.filter(member => member.kind === 'agent'
    && member.id !== run.resident.id && !message.runs?.some(delivery => delivery.resident.id === member.id))
  const target = { messageId: message.id, run: { channelId: channel.id, sessionId: run.sessionId } }
  useEffect(() => {
    if (outcome !== undefined && panel === undefined) status.current?.focus()
  }, [outcome, panel])
  function begin(next: Panel): void {
    toggle.current?.focus()
    setExpanded(false)
    setOutcome(undefined)
    setPanel(next)
  }
  function execute<T>(call: () => Promise<RemoteResult<T>>, success: (value: T) => Outcome): void {
    if (inflight.current || accessSignal?.aborted === true) return
    inflight.current = true
    setBusy(true)
    setOutcome(undefined)
    void call().then((response) => {
      if (accessSignal?.aborted === true) return
      if (!response.ok) {
        setOutcome({ tone: 'error', notice: failureNotice(response.error) })
        return
      }
      setOutcome(success(response.value))
      setPanel(undefined)
      setExpanded(false)
      onChanged()
    }, () => {
      if (accessSignal?.aborted !== true) setOutcome({ tone: 'error', notice: { key: 'error.generic' } })
    }).finally(() => {
      inflight.current = false
      if (accessSignal?.aborted !== true) setBusy(false)
    })
  }
  return (
    <section className={css.channelRun} aria-label={t('run.title', { name: run.resident.name })}>
      <div className={css.runHeader}>
        <ChatAvatar member={run.resident} />
        <span className={css.author}>{run.resident.name}</span>
        <div className={css.runControls}>
          <Button variant="ghost" size="sm" onClick={onOpen}>{t('run.open')}</Button>
          {manageable && <Menu open={expanded} onClose={() => { setExpanded(false) }} align="end" portal autoFocus dense
            anchor={<Tooltip label={t('run.actions')} disabled={expanded}>
              <Button ref={toggle} variant="ghost" size="sm" className={css.iconButton} aria-label={t('run.actions')}
                aria-haspopup="menu" aria-expanded={expanded} disabled={busy}
                icon={<IconEllipsisOutlineRegular size={16} />} onClick={() => { setExpanded(!expanded); setPanel(undefined) }} />
            </Tooltip>}>
            <MenuItemButton onSelect={() => { begin('reassign') }}>{t('run.reassign')}</MenuItemButton>
            <MenuItemButton onSelect={() => { begin('escalate') }}>{t('action.escalate')}</MenuItemButton>
            <MenuItemButton separatorBefore danger onSelect={() => { begin('freeze') }}>{t('action.freeze')}</MenuItemButton>
          </Menu>}
        </div>
      </div>
      {children}
      {run.frozenReason === undefined ? null : <p className={css.hint}>{t('card.frozen', { reason: run.frozenReason })}</p>}
      {manageable && panel !== undefined && <ActionPanel key={panel} panel={panel} owners={owners} busy={busy} t={t}
        residentName={run.resident.name} problem={outcome?.tone === 'error' ? outcome.notice : undefined}
        onCancel={() => {
          if (inflight.current) return
          setPanel(undefined)
          setOutcome(undefined)
        }}
        onReassign={(owner) => { execute(() => port.reassign({ ...target, residentId: owner.id }, accessSignal),
          value => reassignOutcome(value, owner.name, t)) }}
        onFreeze={(reason) => { execute(() => port.freeze({ ...target, reason }, accessSignal),
          () => ({ tone: 'info', notice: { key: 'result.freeze' } })) }}
        onEscalate={() => { execute(() => port.escalate(target, accessSignal), value => ({
          tone: 'info', notice: { key: 'run.escalated', params: { name: value.target } },
        })) }} />}
      {panel === undefined && outcome !== undefined && <p ref={status} tabIndex={-1} className={outcome.tone === 'info' ? css.result : css.problem}
        role={outcome.tone === 'info' ? 'status' : 'alert'}>
        {t(outcome.notice.key, outcome.notice.params)}
      </p>}
    </section>
  )
}

function CardHeader({ card, t }: { readonly card: ChatCardView; readonly t: SpaceChatTranslate }): ReactNode {
  return (
    <div className={css.card}>
      <Tag tone={ACT_TONE[card.act]}>{t(`card.act.${card.act}`)}</Tag>
      <Tag tone={STATE_TONE[card.threadState]}>{t(`card.state.${card.threadState}`)}</Tag>
      {card.priority === undefined || card.priority === 'normal' ? null : <Tag tone={card.priority === 'low' ? 'quiet' : 'warning'}>{t(`card.priority.${card.priority}`)}</Tag>}
      <span className={css.cardText}>{t('card.to', { name: card.to })}</span>
      {card.deadline === undefined ? null : <span className={css.cardText}>{t('card.deadline', { date: card.deadline })}</span>}
      {card.frozenReason === undefined ? null : <span className={css.cardText}>{t('card.frozen', { reason: card.frozenReason })}</span>}
    </div>
  )
}

function ActionPanel({
  panel, owners, busy, t, onCancel, onReassign, onFreeze, onEscalate, residentName, problem,
}: {
  readonly panel: Panel
  readonly owners: readonly { readonly id: string; readonly name: string }[]
  readonly busy: boolean
  readonly t: SpaceChatTranslate
  readonly onCancel: () => void
  readonly onReassign: (owner: { readonly id: string; readonly name: string }) => void
  readonly onFreeze: (reason: string) => void
  readonly onEscalate: () => void
  readonly residentName?: string
  readonly problem?: Notice | undefined
}): ReactNode {
  const [ownerId, setOwnerId] = useState('')
  const [reason, setReason] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const formId = useId()
  const nativeRun = residentName !== undefined
  useEffect(() => {
    if (!nativeRun) form.current?.querySelector<HTMLElement>('select, input, button')?.focus()
  }, [nativeRun])
  const chosen = owners.find(member => member.id === ownerId)
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (busy) return
    if (panel === 'reassign') {
      if (chosen !== undefined) onReassign(chosen)
    } else if (panel === 'freeze') {
      if (reason.trim() !== '') onFreeze(reason.trim())
    } else onEscalate()
  }
  const key = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onCancel()
    }
  }
  const ready = panel === 'reassign' ? chosen !== undefined : panel === 'freeze' ? reason.trim() !== '' : true
  const fields = <>
    {panel === 'reassign' ? (
      owners.length === 0 ? <p className={css.hint}>{t('action.reassign.none')}</p> : (
        <label className={css.field}>
          <span>{t('action.reassign.owner')}</span>
          <select data-modal-autofocus={nativeRun || undefined} value={ownerId}
            onChange={(event) => { setOwnerId(event.target.value) }} disabled={busy}>
            <option value="">{t('action.reassign.pick')}</option>
            {owners.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select>
        </label>
      )
    ) : null}
    {panel === 'freeze' ? (
      <label className={css.field}>
        <span>{t('action.freeze.reason')}</span>
        <Input data-modal-autofocus={nativeRun || undefined} value={reason} onChange={(event) => { setReason(event.target.value) }}
          disabled={busy} required />
      </label>
    ) : null}
    {problem !== undefined && <p className={css.problem} role="alert">{t(problem.key, problem.params)}</p>}
  </>
  if (nativeRun) {
    const title = panel === 'freeze' ? t('run.freezeTitle', { name: residentName }) : t(`run.${panel}Title`)
    const description = t(`run.${panel}Help`)
    const confirm = t(panel === 'reassign' ? 'run.reassign' : `action.${panel}`)
    return <Modal open title={title} description={description} closeLabel={t('run.closeConfirmation')} onClose={onCancel}
      footer={<>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}
          data-modal-autofocus={panel === 'escalate' || panel === 'reassign' && owners.length === 0 || undefined}>
          {t('action.cancel')}
        </Button>
        <Button form={formId} variant={panel === 'freeze' ? 'primary' : 'accent'} size="sm" type="submit"
          className={panel === 'freeze' ? css.freezeConfirm : undefined} disabled={busy || !ready}>
          {busy ? t('action.busy') : confirm}
        </Button>
      </>}>
      <form id={formId} className={css.confirmForm} onSubmit={submit} aria-busy={busy}>{fields}</form>
    </Modal>
  }
  return (
    <form ref={form} className={css.panel} onSubmit={submit} onKeyDown={key} aria-busy={busy}>
      {fields}
      {panel === 'escalate' ? <p className={css.hint}>{t('action.escalate.help')}</p> : null}
      <div className={css.panelButtons}>
        <Button variant="primary" size="sm" type="submit" disabled={busy || !ready}>
          {busy ? t('action.busy') : t('action.confirm')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>{t('action.cancel')}</Button>
      </div>
    </form>
  )
}
