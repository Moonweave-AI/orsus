import { useState, type ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular, IconPaperPlaneOutlineRegular, IconPinOutlineRegular, IconSettingsOutlineRegular, IconSearchOutlineRegular,
  IconSlidersTwoOutlineRegular, IconWarningTriangleOutlineRegular, IconRefreshOutlineRegular, Menu, IconUserOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import { Badge, Button, IconButton } from './ui.ts'
import type { ActOutcome, MessagesT } from './types.ts'
import type { GroupEntity, MessageEntity } from './entities.ts'
import { dmPeer, hhmm, leadOf, repliesOf, type Directory } from './model.ts'
import { ConvFace, PersonAvatar } from './Faces.tsx'
import { EditBox, MsgActions, MsgMarks, Reactions, Tomb } from './Msgx.tsx'
import css from './Messages.module.css'

/** Props of {@link ThreadHeader}. */
export interface ThreadHeaderProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  readonly detailsOpen: boolean
  readonly onDetails: () => void
  /** Number of pinned messages. */
  readonly pinned: number
  readonly onPins: () => void
  readonly onSearch: () => void
  readonly onSettings: () => void
}

/**
 * Thread header: face, name, subtitle, pinned count, settings and details toggle.
 * @param props - conversation, viewer and callbacks.
 * @returns the header.
 */
export function ThreadHeader({ t, dir, self, group, detailsOpen, onDetails, pinned, onPins, onSearch, onSettings }: ThreadHeaderProps) {
  const peer = dmPeer(group, self)
  const name = peer !== undefined ? dir.name(peer) : group.name
  const peerKind = peer === undefined ? undefined : dir.person(peer)?.kind
  return (
    <header className={css.th}>
      <ConvFace group={group} dir={dir} self={self} large />
      <div className={`${css.grow} ${css.col}`} style={{ gap: 1 }}>
        <div className={css.ttl}>
          <span className={css.trunc}>{name}</span>{peerKind === 'agent' && <Badge v="outline">{t('agent')}</Badge>}
        </div>
        <div className={`${css.sub} ${css.trunc}`}>
          {group.kind === 'group'
            ? t('membersLeads', { length: group.members.length, p2: dir.name(leadOf(group)) })
            : peerKind === 'human' ? t('member') : t('agent')}
        </div>
      </div>
      {pinned > 0 && (
        <button type="button" className={css.pinsBtn} onClick={onPins} aria-label={t('pinned2', { pinned })}>
          <IconPinOutlineRegular size={12} />{t('pinned2', { pinned })}
        </button>
      )}
      <IconButton icon={IconSearchOutlineRegular} label={t('searchThisConversation')} onClick={onSearch} />
      {group.kind === 'group' && <IconButton icon={IconSettingsOutlineRegular} label={t('settings')} onClick={onSettings} />}
      <IconButton icon={IconSlidersTwoOutlineRegular} label={t('details')} pressed={detailsOpen} onClick={onDetails} />
    </header>
  )
}

/** Props of {@link ThreadBody}. */
export interface ThreadBodyProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  /** Top-level messages, oldest first. */
  readonly messages: readonly MessageEntity[]
  /** Every cached message, for thread replies. */
  readonly all: readonly MessageEntity[]
  /** Id of the message being edited. */
  readonly editing: string | undefined
  /** Conversation of the agent that needs the viewer, opened from the strip. */
  readonly needsDm: string | undefined
  readonly onOpenConv: (id: string) => void
  readonly onReact: (id: string, emoji: string) => void
  readonly onPin: (message: MessageEntity) => void
  readonly onEdit: (id: string) => void
  readonly onSaveEdit: (id: string, text: string) => void
  readonly onCancelEdit: () => void
  readonly onDelete: (id: string) => void
  readonly onRestore: (id: string) => void
  readonly onThread: (id: string) => void
}

/**
 * Scrollable message list of one conversation.
 * @param props - messages, edit state and per-message callbacks.
 * @returns the strip and the message list.
 */
export function ThreadBody(props: ThreadBodyProps) {
  const { t, dir, self, group, messages, all, needsDm, onOpenConv } = props
  const attn = group.needs ? group.attn : undefined
  return (
    <>
      {attn !== undefined && (
        <div className={css.strip} role="status" aria-live="polite">
          <button type="button" className={css.quiet} onClick={() => { if (needsDm !== undefined) onOpenConv(needsDm) }}
            aria-label={t('needsYouOpenDm', { p1: dir.name(attn) })}>
            <span className={css.dot} data-v="warning" />{t('needsYou2', { p1: dir.name(attn) })}
            <span className={css.c3}> · {t('openDm')}</span>
          </button>
        </div>
      )}
      <div className={css.scroll} data-thread-scroll>
        <div className={css.chat}>
          {group.readOnly && <div className={css.tomb}>{t('readOnlyHistoryAMember')}</div>}
          <div className={css.day}>{t('today')}</div>
          {messages.map(message => (
            <Bubble key={message.id} {...props} message={message} replies={repliesOf(all, message.id)} mine={message.from === self} />
          ))}
          {messages.length === 0 && <p className={`${css.uiReg} ${css.c3}`} style={{ textAlign: 'center' }}>{t('noMessagesYetSendThe')}</p>}
        </div>
      </div>
    </>
  )
}

interface BubbleProps extends ThreadBodyProps {
  readonly message: MessageEntity
  readonly replies: readonly MessageEntity[]
  readonly mine: boolean
}

function renderRichMessage(text: string): ReactNode {
  const lines = text.split('\n')
  return (
    <div className={css.prose}>
      {lines.map((line, index) => {
        const step = /^\[step:([^\]]+)\]$/u.exec(line.trim())
        if (step !== null) {
          return <div key={index} className={css.tomb} style={{ textAlign: 'left', margin: '4px 0' }}>{step[1]}</div>
        }
        const handoff = /^\[handoff:([^:\]]+):([^\]]+)\]$/u.exec(line.trim())
        if (handoff !== null) {
          return (
            <div key={index} className={css.strip} style={{ margin: '4px 0' }}>
              <Badge v="outline">{handoff[1]}</Badge>
              <span>{handoff[2]}</span>
            </div>
          )
        }
        const run = /^\[run:([^:\]]+):([^\]]+)\]$/u.exec(line.trim())
        if (run !== null) {
          return (
            <div key={index} className={css.strip} style={{ margin: '4px 0' }}>
              <Badge v="accent">{run[1]}</Badge>
              <span>{run[2]}</span>
            </div>
          )
        }
        const file = /^\[file:([^\]]+)\]$/u.exec(line.trim())
        if (file !== null) {
          return <div key={index} style={{ margin: '4px 0' }}><Badge v="outline">{file[1]}</Badge></div>
        }
        return <p key={index}>{line}</p>
      })}
    </div>
  )
}

function Bubble(props: BubbleProps) {
  const { t, dir, self, message, replies, mine, editing, onReact, onPin, onEdit, onSaveEdit } = props
  const { onCancelEdit, onDelete, onRestore, onThread } = props
  if (message.deleted) return <Tomb t={t} onRestore={() => { onRestore(message.id) }} />
  const actions = (author?: string) => (
    <MsgActions t={t} message={message} mine={mine} {...(author === undefined ? {} : { author })}
      onReact={(emoji) => { onReact(message.id, emoji) }} onThread={() => { onThread(message.id) }}
      onPin={() => { onPin(message) }} onEdit={() => { onEdit(message.id) }}
      onDelete={() => { onDelete(message.id) }} />
  )
  const reactions = (
    <Reactions t={t} dir={dir} self={self} message={message} replies={replies} onToggle={(emoji) => { onReact(message.id, emoji) }}
      onOpenThread={() => { onThread(message.id) }} />
  )
  if (mine) {
    const editingThis = editing === message.id
    return (
      <div className={`${css.msg} ${css.msgUser}`} data-mid={message.id}>
        {editingThis
          ? <EditBox t={t} initial={message.text} onSave={(text) => { onSaveEdit(message.id, text) }} onCancel={onCancelEdit} />
          : <div className={css.bubble}>{message.text}</div>}
        {!editingThis && <div className={css.uacts}><MsgMarks t={t} dir={dir} message={message} />{reactions}{actions()}</div>}
      </div>
    )
  }
  return (
    <div className={css.msg} data-mid={message.id}>
      <PersonAvatar dir={dir} id={message.from} size={28} />
      <div className={css.msgBody}>
        <div className={css.msgMeta}>
          <span className={`${css.ui} ${css.c1}`}>{dir.name(message.from)}</span>
          <span className={`${css.caption} ${css.c3} ${css.tnum}`}>{hhmm(message.at)}</span>
          <MsgMarks t={t} dir={dir} message={message} />
        </div>
        {renderRichMessage(message.text)}
        {reactions}
        {actions(dir.human(message.from) ? undefined : dir.name(message.from))}
      </div>
    </div>
  )
}

/** Props of {@link ThreadComposer}. */
export interface ThreadComposerProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly group: GroupEntity
  /** Send a message; `route` is the agent chosen to answer, absent for automatic routing. */
  readonly onSend: (conv: string, text: string, route?: string) => Promise<ActOutcome>
}

/**
 * Composer: text box, mention list, reply routing of a group, and the send button.
 * @param props - conversation, viewer and send callback.
 * @returns the composer.
 */
export function ThreadComposer({ t, dir, self, group, onSend }: ThreadComposerProps) {
  const [value, setValue] = useState('')
  const [route, setRoute] = useState('auto')
  const [menu, setMenu] = useState(false)
  const [error, setError] = useState('')
  const isGroup = group.kind === 'group'
  const peer = dmPeer(group, self)
  const target = isGroup ? (route === 'auto' ? leadOf(group) : route) : peer ?? self
  const mention = /(?:^|\s)@([\w一-龥]*)$/.exec(value)
  const mentionable = mention === null ? [] : dir.all.filter(person => person.status === 'active' && person.id !== self
    && person.name.toLowerCase().startsWith(mention[0].replace(/^\s*@/, '').toLowerCase()))
  const locked = group.readOnly
  const send = (): void => {
    const text = value.trim()
    if (text === '' || locked) return
    void onSend(group.id, text, isGroup && route !== 'auto' ? route : undefined).then((outcome) => {
      if (outcome.ok) { setError(''); setValue('') } else setError(failureText(t, outcome))
    })
  }
  return (
    <div className={css.foot}>
      <div className={css.footIn}>
        <div className={css.composer} data-s={locked ? 'disabled' : undefined}>
          {mention !== null && mentionable.length > 0 && (
            <div className={`${css.pop} ${css.mentionList}`} role="listbox" aria-label={t('mention')}>
              {mentionable.map(person => (
                <button key={person.id} type="button" className={css.popItem} role="option" aria-selected={false}
                  onClick={() => { setValue(value.replace(/@[\w一-龥]*$/, `@${person.name} `)) }}>
                  <PersonAvatar dir={dir} id={person.id} size={24} />
                  <span className={css.grow}>{person.name}</span>
                  {isGroup && !group.members.includes(person.id) && <Badge v="warning">{t('notInGroup')}</Badge>}
                </button>
              ))}
            </div>
          )}
          <textarea rows={1} value={value} disabled={locked} aria-label={t('message')}
            placeholder={locked
              ? t('readOnlyHistoryNoNew')
              : isGroup ? t('describeTheNextStepOr') : t('message2', { p1: dir.name(target) })}
            onChange={(event) => { setValue(event.target.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() }
            }} />
          {error !== '' && <div className={`${css.caption}`} style={{ color: 'var(--dsw-danger-fg)' }} role="alert">{error}</div>}
          <div className={`${css.row} ${css.gap1}`}>
            {isGroup && (
              <Menu open={menu} onClose={() => { setMenu(false) }} side="top" items={[
                { type: 'label', id: 'label', text: t('whoReplies') },
                { id: 'auto', label: t('autoTheLeadDecides') },
                ...group.members.filter(id => !dir.human(id)).map(id => ({ id, label: dir.name(id) })),
              ]} selectedId={route} onSelect={(id) => { setRoute(id); setMenu(false) }}
              anchor={(
                <button type="button" className={css.rchip} aria-haspopup="menu" aria-expanded={menu} onClick={() => { setMenu(!menu) }}>
                  <IconUserOutlineRegular size={14} /><span className={css.c3}>{t('reply')}</span>
                  {route === 'auto' ? t('lead', { p1: dir.name(target) }) : dir.name(target)}
                  <IconChevronDownOutlineRegular size={12} />
                </button>
              )} />
            )}
            <span className={css.grow} />
            <button type="button" className={css.send} disabled={value.trim() === '' || locked} onClick={send} aria-label={t('send')}>
              <IconPaperPlaneOutlineRegular size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * Localized text of a failed action.
 * @param t - page translate.
 * @param outcome - the failed outcome.
 * @returns the message to show.
 */
export function failureText(t: MessagesT, outcome: Extract<ActOutcome, { ok: false }>): string {
  switch (outcome.status) {
    case 'pending': return t('sentToTheInboxFor')
    case 'in-use': return t('itIsStillInUse')
    case 'refused': return t('thisActionWasRefused')
    case 'invalid': return t('theInputIsNotValid')
    case 'forbidden': return t('youDoNotHavePermission')
    case 'unavailable': return t('cannotReachTheWorkspaceTry')
  }
}

/** Props of {@link ErrorBar}. */
export interface ErrorBarProps {
  readonly t: MessagesT
  readonly onRetry: () => void
}

/**
 * Inline notice that a reload failed while earlier data stays on screen.
 * @param props - retry callback.
 * @returns the notice.
 */
export function ErrorBar({ t, onRetry }: ErrorBarProps) {
  return (
    <div className={`${css.notice} ${css.bar}`} data-v="danger" role="alert">
      <IconWarningTriangleOutlineRegular size={16} />
      <span className={css.grow}>{t('couldNotRefreshShowingWhat')}</span>
      <Button size="xs" icon={IconRefreshOutlineRegular} onClick={onRetry}>{t('retry')}</Button>
    </div>
  )
}
