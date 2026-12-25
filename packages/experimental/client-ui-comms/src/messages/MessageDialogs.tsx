/** Dialogs opened from one message: forward it, or turn it into a task. */

import { useState, type ReactNode } from 'react'
import { Dialog, Menu, SettingRow } from '@moonweaveai/orsus-client-ui-primitives'
import { Button } from './ui.ts'
import type { MessagesT } from './types.ts'
import css from './Messages.module.css'

/** A conversation a message can be forwarded to. */
export interface ForwardTarget {
  readonly id: string
  readonly name: string
  /** Avatar shown before the name, 32px; the row draws it at 24px. */
  readonly face?: ReactNode
}

/** Props of {@link ForwardDialog}. */
export interface ForwardDialogProps {
  readonly t: MessagesT
  /** Writable conversations other than the message's own. */
  readonly targets: readonly ForwardTarget[]
  readonly onForward: (targets: readonly string[]) => void
  readonly onClose: () => void
}

/**
 * Choose the conversations that receive a reference to one message.
 * @param props - targets and callbacks.
 * @returns the dialog.
 */
export function ForwardDialog({ t, targets, onForward, onClose }: ForwardDialogProps) {
  const [chosen, setChosen] = useState<readonly string[]>([])
  // Reached only through the primary button or its shortcut, both off while nothing is chosen.
  const send = (): void => { onForward(chosen) }
  return (
    <Dialog title={t('forwardMessage')} description={t('forwardsAreReferences')} size="sm" onClose={onClose}
      onSubmit={send} closeLabel={t('close')}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={chosen.length === 0} onClick={send} kbd="⌘↵">{chosen.length === 0 ? t('forward') : t('forwardTo', { count: chosen.length })}</Button>
        </>
      )}>
      {targets.length === 0 && <p className={`${css.uiReg} ${css.c3}`}>{t('noOtherWritableConversations')}</p>}
      <div className={css.fwdList}>
        {targets.map(target => (
          <label key={target.id} className={css.fwdRow}>
            <input type="checkbox" aria-label={target.name} checked={chosen.includes(target.id)}
              onChange={(event) => { setChosen(event.target.checked ? [...chosen, target.id] : chosen.filter(id => id !== target.id)) }} />
            {target.face !== undefined && <span className={css.fwdFace} aria-hidden="true">{target.face}</span>}
            <span className={`${css.grow} ${css.trunc}`}>{target.name}</span>
          </label>
        ))}
      </div>
    </Dialog>
  )
}

/** Props of {@link TaskDialog}. */
export interface TaskDialogProps {
  readonly t: MessagesT
  /** Message text the title and description start from. */
  readonly text: string
  readonly projects: readonly { readonly id: string; readonly name: string }[]
  readonly onCreate: (task: { readonly title: string; readonly desc: string; readonly project?: string }) => void
  readonly onClose: () => void
}

/**
 * Confirm the title and project of a task made from a message.
 * @param props - message text, projects and callbacks.
 * @returns the dialog.
 */
export function TaskDialog({ t, text, projects, onCreate, onClose }: TaskDialogProps) {
  const [title, setTitle] = useState(() => text.replace(/\n[\s\S]*/, '').slice(0, 120))
  const [desc, setDesc] = useState(text)
  const [chosenProject, setProject] = useState<string>()
  // The projects can load after the dialog opened.
  const project = chosenProject ?? projects[0]?.id
  const [picking, setPicking] = useState(false)
  // Reached only through the primary button or its shortcut, both off while the title is blank.
  const create = (): void => {
    onCreate({ title: title.trim(), desc, ...(project === undefined ? {} : { project }) })
  }
  return (
    <Dialog title={t('newTask')} size="md" onClose={onClose} onSubmit={create} closeLabel={t('close')}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" disabled={title.trim() === ''} onClick={create} kbd="⌘↵">{t('createTask')}</Button>
        </>
      )}>
      <div className={css.taskForm}>
        <input className={css.taskTitle} value={title} autoFocus aria-label={t('taskTitle')} placeholder={t('taskTitle')}
          onChange={(event) => { setTitle(event.target.value) }} />
        <textarea className={css.taskDesc} rows={4} value={desc} aria-label={t('taskDescription')}
          onChange={(event) => { setDesc(event.target.value) }} />
        {projects.length > 0 && (
          <SettingRow label={t('taskProject')} control={(
            <Menu open={picking} onClose={() => { setPicking(false) }} align="end" selectedId={project}
              items={projects.map(item => ({ id: item.id, label: item.name }))}
              onSelect={(id) => { setProject(id); setPicking(false) }}
              anchor={(
                <Button variant="ghost" size="sm" aria-expanded={picking} onClick={() => { setPicking(!picking) }}>
                  {projects.find(item => item.id === project)?.name}
                </Button>
              )} />
          )} />
        )}
      </div>
    </Dialog>
  )
}
