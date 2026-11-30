import { useEffect, useRef, useState } from 'react'
import {
  ConfirmDialog, Menu,
  IconCloseOutlineRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular, IconLikeOutlineRegular,
  IconMessagesOutlineRegular, IconPinOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import { Button, IconButton } from './ui.ts'
import type { MessagesT } from './types.ts'
import type { MessageEntity } from './entities.ts'
import { EMOJI, hhmm, reactionsOf, type Directory } from './model.ts'
import { PersonAvatar } from './Faces.tsx'
import css from './Messages.module.css'

/** Props of {@link Reactions}. */
export interface ReactionsProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly message: MessageEntity
  /** Replies in the message's thread. */
  readonly replies: readonly MessageEntity[]
  readonly onToggle: (emoji: string) => void
  readonly onOpenThread: () => void
}

/**
 * Reaction chips and the thread summary under a message. The tooltip of a chip lists who reacted.
 * @param props - message, thread replies and callbacks.
 * @returns the chip row, or null when there is nothing to show.
 */
export function Reactions({ t, dir, self, message, replies, onToggle, onOpenThread }: ReactionsProps) {
  const chips = reactionsOf(message)
  if (chips.length === 0 && replies.length === 0) return null
  const last = replies[replies.length - 1]
  return (
    <div className={css.rx}>
      {chips.map(([emoji, ids]) => {
        const names = ids.map(id => dir.name(id)).join(t('copy'))
        return (
          <button key={emoji} type="button" className={css.rxc} aria-pressed={ids.includes(self)} title={names}
            aria-label={t('copy2', { emoji, length: ids.length, names })} onClick={() => { onToggle(emoji) }}>
            <span>{emoji}</span><span className={css.tnum}>{ids.length}</span>
          </button>
        )
      })}
      {last !== undefined && (
        <button type="button" className={`${css.rxc} ${css.thr}`} onClick={onOpenThread}>
          <IconMessagesOutlineRegular size={12} />{t('replies', { length: replies.length })}
          <span className={css.c3}>{hhmm(last.at)}</span>
        </button>
      )}
    </div>
  )
}

/** Props of {@link ReactPicker}. */
export interface ReactPickerProps {
  readonly t: MessagesT
  readonly onPick: (emoji: string) => void
  readonly onClose: () => void
}

/**
 * Emoji picker opened from a message toolbar.
 * @param props - picked and close callbacks.
 * @returns the picker.
 */
export function ReactPicker({ t, onPick, onClose }: ReactPickerProps) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.querySelector('button')?.focus() }, [])
  return (
    <div ref={ref} className={`${css.pop} ${css.rpick}`} role="dialog" aria-label={t('addReaction')}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
      {EMOJI.map(emoji => (
        <button key={emoji} type="button" aria-label={emoji} onClick={() => { onPick(emoji); onClose() }}>{emoji}</button>
      ))}
    </div>
  )
}

/** Props of {@link MsgActions}. */
export interface MsgActionsProps {
  readonly t: MessagesT
  readonly message: MessageEntity
  /** The viewer wrote the message, so edit is offered. */
  readonly mine: boolean
  /** Display name of the author, shown beside the toolbar of another member's message. */
  readonly author?: string
  readonly onReact: (emoji: string) => void
  readonly onThread: () => void
  readonly onPin: () => void
  readonly onEdit: () => void
  readonly onDelete: () => void
}

/**
 * Toolbar of one message: react, reply in thread, pin, and an overflow menu with edit and delete. A card projected
 * from the agent bus cannot be edited or deleted.
 * @param props - message, ownership and callbacks.
 * @returns the toolbar.
 */
export function MsgActions({ t, message, mine, author, onReact, onThread, onPin, onEdit, onDelete }: MsgActionsProps) {
  const [picking, setPicking] = useState(false)
  const [menu, setMenu] = useState(false)
  const pinned = message.pinnedBy !== undefined
  const items = message.card ? [] : [
    ...(mine ? [{ id: 'edit', label: t('edit'), icon: <IconEditOutlineRegular size={16} /> }] : []),
    { id: 'delete', label: t('delete'), icon: <IconTrashOutlineRegular size={16} />, danger: true },
  ]
  const choose = (id: string): void => {
    setMenu(false)
    if (id === 'edit') onEdit()
    if (id === 'delete') onDelete()
  }
  return (
    <div className={css.acts} data-show={picking || menu || undefined}>
      <span style={{ position: 'relative' }}>
        <IconButton icon={IconLikeOutlineRegular} label={t('addReaction')} size="xs" onClick={() => { setPicking(!picking) }} />
        {picking && <ReactPicker t={t} onPick={onReact} onClose={() => { setPicking(false) }} />}
      </span>
      <IconButton icon={IconMessagesOutlineRegular} label={t('replyInThread')} size="xs" onClick={onThread} />
      <IconButton icon={IconPinOutlineRegular} label={pinned ? t('unpin') : t('pin')} size="xs" pressed={pinned}
        onClick={onPin} />
      {items.length > 0 && (
        <Menu open={menu} onClose={() => { setMenu(false) }} align="end" items={items} onSelect={choose}
          anchor={<IconButton icon={IconEllipsisOutlineRegular} label={t('more')} size="xs" aria-expanded={menu}
            onClick={() => { setMenu(!menu) }} />} />
      )}
      {author !== undefined && <span className={`${css.caption} ${css.c4} ${css.actor}`}>{t('by', { author })}</span>}
    </div>
  )
}

/** Props of {@link MsgMarks}. */
export interface MsgMarksProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly message: MessageEntity
}

/**
 * Pin and edit markers of a message.
 * @param props - message and directory.
 * @returns the marker row, or null when the message is neither pinned nor edited.
 */
export function MsgMarks({ t, dir, message }: MsgMarksProps) {
  if (message.pinnedBy === undefined && !message.edited) return null
  return (
    <div className={css.marks}>
      {message.pinnedBy !== undefined && (
        <span className={css.pinmark}><IconPinOutlineRegular size={11} />{t('pinnedBy', { p1: dir.name(message.pinnedBy) })}</span>
      )}
      {message.edited && <span className={`${css.caption} ${css.c4}`}>{t('edited')}</span>}
    </div>
  )
}

/** Props of {@link Tomb}. */
export interface TombProps {
  readonly t: MessagesT
  readonly onRestore: () => void
}

/**
 * Placeholder of a deleted message with its undo.
 * @param props - restore callback.
 * @returns the tombstone row.
 */
export function Tomb({ t, onRestore }: TombProps) {
  return (
    <div className={css.tomb}>
      <IconTrashOutlineRegular size={13} />
      {t('messageDeletedAgentsThatAlready')}
      <span className={css.grow} />
      <Button size="xs" v="ghost" icon={IconRefreshOutlineRegular} onClick={onRestore}>{t('undo')}</Button>
    </div>
  )
}

/** Props of {@link EditBox}. */
export interface EditBoxProps {
  readonly t: MessagesT
  readonly initial: string
  readonly onSave: (text: string) => void
  readonly onCancel: () => void
}

/**
 * Inline editor of the viewer's own message.
 * @param props - starting text and callbacks.
 * @returns the editor.
 */
export function EditBox({ t, initial, onSave, onCancel }: EditBoxProps) {
  const [value, setValue] = useState(initial)
  const empty = value.trim() === ''
  const save = (): void => { if (!empty) onSave(value.trim()) }
  return (
    <div className={css.edit}>
      <textarea autoFocus rows={2} value={value} aria-label={t('editMessage')} onChange={(event) => { setValue(event.target.value) }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) save()
        }} />
      <div className={css.row} style={{ gap: 'var(--dsw-space-2)' }}>
        <span className={`${css.caption} ${css.c3} ${css.grow}`} role={empty ? 'alert' : undefined}>
          {empty
            ? t('aMessageCannotBeEmpty')
            : t('agentsThatAlreadyRepliedAre')}
        </span>
        <Button size="xs" v="ghost" onClick={onCancel}>{t('cancel')}</Button>
        <Button size="xs" v="primary" disabled={empty} onClick={save}>{t('save')}</Button>
      </div>
    </div>
  )
}

/** Props of {@link DeleteDialog}. */
export interface DeleteDialogProps {
  readonly t: MessagesT
  /** Display name of the author. */
  readonly who: string
  readonly replyCount: number
  readonly pinned: boolean
  readonly onConfirm: () => void
  readonly onClose: () => void
}

/**
 * Confirmation of a message delete with its consequences.
 * @param props - author, consequences and callbacks.
 * @returns the dialog.
 */
export function DeleteDialog({ t, who, replyCount, pinned, onConfirm, onClose }: DeleteDialogProps) {
  return (
    <ConfirmDialog title={t('deleteThisMessage')} confirmLabel={t('delete')} cancelLabel={t('cancel')}
      closeLabel={t('close')} onClose={onClose} onConfirm={onConfirm}>
      {t('sMessageIsHiddenFor', { who })}
      {replyCount > 0 && ` ${t('itsThreadRepliesAreDeleted', { replyCount })}`}
      {pinned && ` ${t('itIsRemovedFromPinned')}`}
      {' '}{t('theTextStaysInThe')}
    </ConfirmDialog>
  )
}

/** Props of {@link ThreadPanel}. */
export interface ThreadPanelProps {
  readonly t: MessagesT
  readonly dir: Directory
  /** The message the thread belongs to. */
  readonly parent: MessageEntity | undefined
  readonly replies: readonly MessageEntity[]
  readonly onReply: (text: string) => void
  readonly onClose: () => void
}

/**
 * Right-hand panel with the replies to one message.
 * @param props - parent, replies and callbacks.
 * @returns the panel.
 */
export function ThreadPanel({ t, dir, parent, replies, onReply, onClose }: ThreadPanelProps) {
  const [value, setValue] = useState('')
  const send = (): void => { if (value.trim() !== '') { onReply(value.trim()); setValue('') } }
  return (
    <aside className={css.threadp} aria-label={t('thread')}>
      <div className={css.detHead}>
        <span className={css.grow}>{t('thread')}</span>
        <IconButton icon={IconCloseOutlineRegular} label={t('close')} onClick={onClose} />
      </div>
      <div className={css.threadpBody}>
        <div className={css.quote}>
          {parent !== undefined && !parent.deleted
            ? (
              <>
                <span className={`${css.ui} ${css.c1}`}>{dir.name(parent.from)}</span>{' '}
                <span className={`${css.caption} ${css.c3}`}>{hhmm(parent.at)}</span>
                <p className={css.uiReg} style={{ margin: '4px 0 0' }}>{parent.text}</p>
              </>
            )
            : <span className={`${css.uiReg} ${css.c3}`}>{t('messageDeleted')}</span>}
        </div>
        <div className={`${css.caption} ${css.c3}`}>
          {replies.length > 0 ? t('replies', { length: replies.length }) : t('noRepliesYet')}
        </div>
        {replies.map(reply => (
          <div className={css.reply} key={reply.id}>
            <PersonAvatar dir={dir} id={reply.from} size={24} />
            <span className={`${css.col} ${css.grow}`}>
              <span className={`${css.row} ${css.gap2}`}>
                <span className={`${css.ui} ${css.c1}`}>{dir.name(reply.from)}</span>
                <span className={`${css.caption} ${css.c3} ${css.tnum}`}>{hhmm(reply.at)}</span>
              </span>
              <span className={`${css.uiReg} ${css.c1}`}>{reply.deleted ? t('messageDeleted') : reply.text}</span>
            </span>
          </div>
        ))}
      </div>
      <div className={css.threadpFoot}>
        <div className={css.field}>
          <input value={value} placeholder={t('replyInThread2')} aria-label={t('replyInThread3')}
            onChange={(event) => { setValue(event.target.value) }}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) send() }} />
        </div>
      </div>
    </aside>
  )
}
