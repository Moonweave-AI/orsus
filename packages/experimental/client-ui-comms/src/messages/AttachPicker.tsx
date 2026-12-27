/** The composer's reference picker: a file from this computer, or a workspace entity. */
import { useEffect, useRef, useState } from 'react'
import { ErrorBar,
  IconDocumentOutlineRegular, IconPaperclipOutlineRegular, IconSearchOutlineRegular, kit, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { MessageSquare, SquareTerminal } from 'lucide-react'
import { PersonAvatar } from './Faces.tsx'
import type { Directory } from './model.ts'
import type { ActOutcome, MessagesT } from './types.ts'
import css from './Messages.module.css'

/** Stable workspace identity plus a display label for the pending draft. */
export interface DraftReference {
  /** Host confirmation of the session excerpt and recipients selected by this sender. */
  readonly preview?: string
  readonly kind: 'person' | 'session' | 'file'
  readonly id: string
  readonly name: string
}

/** One work session the picker can name. */
export interface ReferenceSession {
  readonly id: string
  readonly title: string
  readonly agent?: string
}

/**
 * The icon of a session by kind: a chat, or a work session an agent runs.
 * @param props - reference id; `product:` marks a chat.
 * @returns the icon.
 */
export function SessionKindIcon({ id, size }: { readonly id: string; readonly size: number }) {
  return id.startsWith('product:') ? <MessageSquare size={size} aria-hidden="true" /> : <SquareTerminal size={size} aria-hidden="true" />
}

/** Largest file a message takes. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

/** Props of {@link AttachPicker}. */
export interface AttachPickerProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly sessions: readonly ReferenceSession[]
  readonly loadSessions?: (() => Promise<ActOutcome>) | undefined
  /** Files of the workspace, attached by id. */
  readonly workspaceFiles: readonly { readonly id: string; readonly name: string; readonly size: number }[]
  /** Open the system file chooser. */
  readonly onPickFile: () => void
  /** Attach a workspace entity. */
  readonly onPick: (reference: DraftReference) => void
  readonly onClose: () => void
}

function isReferenceSession(item: unknown): item is ReferenceSession {
  return typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'string'
    && 'title' in item && typeof item.title === 'string' && (!('agent' in item) || typeof item.agent === 'string')
}

type Tab = 'files' | 'sessions' | 'people'

/**
 * Popover above the composer. Local files upload with the message.
 * @param props - directory, sessions and pick callbacks.
 * @returns the picker.
 */
export function AttachPicker({ t, dir, self, sessions, loadSessions, workspaceFiles, onPickFile, onPick, onClose }: AttachPickerProps) {
  const [tab, setTab] = useState<Tab>('files')
  const [query, setQuery] = useState('')
  const [listed, setListed] = useState<readonly ReferenceSession[] | 'loading' | 'error'>('loading')
  const request = useRef(0)
  const chooseTab = (next: Tab): void => {
    setTab(next)
    const token = ++request.current
    if (next !== 'sessions' || loadSessions === undefined) return
    setListed('loading')
    void loadSessions().then((result) => {
      if (token !== request.current) return
      const items: unknown = result.ok ? result.value : undefined
      if (!Array.isArray(items) || !items.every(isReferenceSession)) setListed('error')
      else setListed(items)
    }, () => { if (token === request.current) setListed('error') })
  }
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && box.current?.contains(event.target) !== true) onClose()
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isComposingKey(event)) {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [onClose])
  const needle = query.trim().toLowerCase()
  const match = (text: string): boolean => text.toLowerCase().includes(needle)
  const choices = loadSessions === undefined ? sessions : listed
  const sessionRows = typeof choices === 'string' ? [] : choices.filter(session =>
    match((session.title || t('entity.sessionFallback')) + ' ' + (session.agent === undefined ? '' : dir.name(session.agent))))
  const peopleRows = dir.all.filter(person => person.status === 'active' && person.id !== self && match(person.name))
  return (
    <div ref={box} className={`${css.pop} ${css.refs}`} role="dialog" aria-label={t('addReference')}
      onKeyDown={(event) => { if (event.key === 'Escape' && !isComposingKey(event)) { event.stopPropagation(); onClose() } }}>
      <div className={`${css.field} ${css.refsSearch}`}>
        <IconSearchOutlineRegular size={16} />
        <input autoFocus value={query} placeholder={t('searchThisCategory')} aria-label={t('searchThisCategory')}
          onChange={(event) => { setQuery(event.target.value) }} />
      </div>
      <div className={css.refsTabs}>
        <kit.Segmented<Tab> value={tab} onChange={chooseTab} aria-label={t('addReference')}
          items={[
            { id: 'files', label: t('refFiles') },
            { id: 'sessions', label: t('refSessions') },
            { id: 'people', label: t('refPeople') },
          ]} />
      </div>
      {tab === 'files' && workspaceFiles.filter(file => match(file.name)).map(file => (
        <button type="button" key={file.id} className={css.popItem}
          onClick={() => { onPick({ kind: 'file', id: file.id, name: file.name }) }}>
          <IconDocumentOutlineRegular size={16} />
          <span className={`${css.grow} ${css.col}`}>
            <span className={css.trunc}>{file.name}</span>
            <span className={`${css.caption} ${css.c3}`}>{file.size < 1024 * 1024
              ? `${Math.max(1, Math.round(file.size / 1024))} KB`
              : `${Math.round(file.size / (1024 * 1024))} MB`}</span>
          </span>
        </button>
      ))}
      {tab === 'files' && (
        <button type="button" className={css.popItem} onClick={onPickFile}>
          <IconPaperclipOutlineRegular size={16} />
          <span className={`${css.grow} ${css.col}`}>{t('chooseFromComputer')}</span>
        </button>
      )}
      {tab === 'sessions' && choices === 'loading' && <p role="status">{t('loading')}</p>}
      {tab === 'sessions' && choices === 'error' && (
        <ErrorBar action={{ label: t('retry'), onClick: () => { chooseTab('sessions') } }}>
          {t('cannotReachTheWorkspaceTry')}
        </ErrorBar>
      )}
      {tab === 'sessions' && sessionRows.map(session => (
        <button type="button" key={session.id} className={css.popItem}
          onClick={() => { onPick({ kind: 'session', id: session.id, name: session.title || t('entity.sessionFallback') }) }}>
          <SessionKindIcon id={session.id} size={16} />
          <span className={`${css.grow} ${css.col}`}>
            <span className={css.trunc}>{session.title || t('entity.sessionFallback')}</span>
            {session.agent !== undefined && <span className={`${css.caption} ${css.c3}`}>{dir.name(session.agent)}</span>}
          </span>
        </button>
      ))}
      {tab === 'people' && peopleRows.map(person => (
        <button type="button" key={person.id} className={css.popItem}
          onClick={() => { onPick({ kind: 'person', id: person.id, name: person.name }) }}>
          <PersonAvatar dir={dir} id={person.id} size={24} presence={false} />
          <span className={`${css.grow} ${css.col}`}><span className={css.trunc}>{person.name}</span></span>
        </button>
      ))}
      {((tab === 'sessions' && typeof choices !== 'string' && sessionRows.length === 0) || (tab === 'people' && peopleRows.length === 0)) && (
        <p className={`${css.caption} ${css.c3} ${css.refsNote}`} role="status">{t('noMatchingReferences')}</p>
      )}
    </div>
  )
}
