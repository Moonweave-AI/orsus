/** The composer's reference picker: a file from this computer, or the name of a work session or person. */
import { useEffect, useRef, useState } from 'react'
import {
  IconDocumentOutlineRegular, IconPaperclipOutlineRegular, IconTerminalOutlineRegular, IconSearchOutlineRegular, kit, isComposingKey,
} from '@moonweaveai/orsus-client-ui-primitives'
import { PersonAvatar } from './Faces.tsx'
import type { Directory } from './model.ts'
import type { MessagesT } from './types.ts'
import css from './Messages.module.css'

/** One work session the picker can name. */
export interface ReferenceSession {
  readonly id: string
  readonly title: string
  readonly agent: string
}

/** Largest file a message takes. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

/** Props of {@link AttachPicker}. */
export interface AttachPickerProps {
  readonly t: MessagesT
  readonly dir: Directory
  readonly self: string
  readonly sessions: readonly ReferenceSession[]
  /** Files of the workspace, attached by name. */
  readonly workspaceFiles: readonly { readonly id: string; readonly name: string; readonly size: number }[]
  /** Open the system file chooser. */
  readonly onPickFile: () => void
  /** Attach the name of a session or person. */
  readonly onPick: (name: string) => void
  readonly onClose: () => void
}

type Tab = 'files' | 'sessions' | 'people'

/**
 * Popover above the composer. Sessions and people attach their name only; files are uploaded with the message.
 * @param props - directory, sessions and pick callbacks.
 * @returns the picker.
 */
export function AttachPicker({ t, dir, self, sessions, workspaceFiles, onPickFile, onPick, onClose }: AttachPickerProps) {
  const [tab, setTab] = useState<Tab>('files')
  const [query, setQuery] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && box.current?.contains(event.target) !== true) onClose()
    }
    document.addEventListener('pointerdown', dismiss)
    return () => { document.removeEventListener('pointerdown', dismiss) }
  }, [onClose])
  const needle = query.trim().toLowerCase()
  const match = (text: string): boolean => text.toLowerCase().includes(needle)
  const sessionRows = sessions.filter(session => match(`${session.title} ${dir.name(session.agent)}`))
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
        <kit.Segmented<Tab> value={tab} onChange={setTab} aria-label={t('addReference')}
          items={[
            { id: 'files', label: t('refFiles') },
            { id: 'sessions', label: t('refSessions') },
            { id: 'people', label: t('refPeople') },
          ]} />
      </div>
      {tab === 'files' && workspaceFiles.filter(file => match(file.name)).map(file => (
        <button type="button" key={file.id} className={css.popItem} onClick={() => { onPick(file.name) }}>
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
      {tab === 'sessions' && sessionRows.map(session => (
        <button type="button" key={session.id} className={css.popItem} onClick={() => { onPick(session.title) }}>
          <IconTerminalOutlineRegular size={16} />
          <span className={`${css.grow} ${css.col}`}>
            <span className={css.trunc}>{session.title}</span>
            <span className={`${css.caption} ${css.c3}`}>{dir.name(session.agent)}</span>
          </span>
        </button>
      ))}
      {tab === 'people' && peopleRows.map(person => (
        <button type="button" key={person.id} className={css.popItem} onClick={() => { onPick(person.name) }}>
          <PersonAvatar dir={dir} id={person.id} size={24} presence={false} />
          <span className={`${css.grow} ${css.col}`}><span className={css.trunc}>{person.name}</span></span>
        </button>
      ))}
      {((tab === 'sessions' && sessionRows.length === 0) || (tab === 'people' && peopleRows.length === 0)) && (
        <p className={`${css.caption} ${css.c3} ${css.refsNote}`} role="status">{t('noMatchingReferences')}</p>
      )}
      <div className={css.refsSep} role="separator" />
      <p className={`${css.caption} ${css.c3} ${css.refsFoot}`}>{t('referenceNameOnly')}</p>
    </div>
  )
}
