/** Customize Automations tab: schedule & event automation table, detail peek, and editor dialog. */
import { useState, type ReactNode } from 'react'
import { Check, Clock, Pause, Pencil, Play, Plus, Trash2, AlertTriangle } from 'lucide-react'
import { Dialog, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { AutomationDraft, AutomationItem, CustomizeModel } from './controller.ts'
import type { CustomizeT } from './locales.ts'
import css from './Customize.module.css'

const { Avatar, Badge, Button, Chip, EmptyState, I, PeekFrame, Switch } = lab

function ownerName(model: CustomizeModel, id: string): string {
  return model.agents.find(agent => agent.id === id)?.name ?? id
}

function projectName(model: CustomizeModel, id: string | undefined): string | undefined {
  if (id === undefined) return undefined
  return model.projects.find(project => project.id === id)?.name ?? id
}

/**
 * Table of recurring schedules and event-driven automations.
 * @param props - copy, model, search query, selection, and callbacks.
 * @returns the tab content.
 */
export function AutomationsTab({
  t, model, q, sel, onOpen, onNew, onToggle,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly q: string
  readonly sel: string
  readonly onOpen: (id: string) => void
  readonly onNew: () => void
  readonly onToggle: (item: AutomationItem, on: boolean) => void
}): ReactNode {
  const list = model.automations.filter(item => q === '' || [item.title, item.cadence, ownerName(model, item.owner)].some(text => text.toLowerCase().includes(q.toLowerCase())))
  if (model.automations.length === 0) {
    return (
      <EmptyState icon={Clock} title={t('noAutomationsYet')} desc={t('letAnAgentStartOnASchedule')}
        action={<Button v="primary" icon={Plus} onClick={onNew}>{t('newAutomation')}</Button>} />
    )
  }
  if (list.length === 0) {
    return <EmptyState icon={Clock} title={t('noAutomationsMatch', { q })} desc={t('tryAnotherKeywordOrCreate')} />
  }
  return (
    <div role="table" aria-label={t('automations')}>
      <div className={css.autoHead} role="row">
        <span role="columnheader">{t('automationAndOwner')}</span>
        <span role="columnheader">{t('schedule')}</span>
        <span role="columnheader">{t('lastResult')}</span>
        <span />
      </div>
      {list.map((item) => {
        const last = item.history[0]
        const owner = ownerName(model, item.owner)
        const proj = projectName(model, item.project)
        return (
          <div key={`${item.kind}:${item.id}`} className={css.autoRow} role="row" data-sel={sel === item.id} data-dim={!item.on}>
            <button type="button" className={css.autoOpen} role="cell" aria-label={item.title} aria-expanded={sel === item.id} onClick={() => { onOpen(item.id) }}>
              <Avatar kind="agent" name={owner} size={28} />
              <span className={css.txt}>
                <span className={css.nm}><span className={css.trunc}>{item.title}</span><Badge v="outline">{item.kind === 'schedule' ? t('kindSchedule') : t('kindEvent')}</Badge></span>
                <span className={`${css.ds} ${css.trunc}`}>{proj === undefined ? owner : `${owner} · ${proj}`}</span>
              </span>
            </button>
            <span className={`${css.autoCell} ${css.trunc}`} role="cell">{item.cadence}</span>
            <span className={css.autoCell} role="cell">
              {last === undefined ? <span className={css.ds}>{t('neverRun')}</span> : (
                <span className={css.state} data-v={last.status === 'ok' ? 'success' : 'danger'}>
                  <I icon={last.status === 'ok' ? Check : AlertTriangle} size={13} />
                  {last.status === 'ok' ? t('succeeded') : t('failed')}
                </span>
              )}
            </span>
            <span className={css.trail} role="cell">
              <Switch label={t('enable', { name: item.title })} checked={item.on} onChange={(on) => { onToggle(item, on) }} />
            </span>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Detail peek of one schedule or automation.
 * @param props - item, model, and callbacks.
 * @returns the peek frame.
 */
export function AutomationPeek({
  t, model, item, onClose, onToggle, onRunNow, onEdit, onDelete,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly item: AutomationItem
  readonly onClose: () => void
  readonly onToggle: (on: boolean) => void
  readonly onRunNow: () => void
  readonly onEdit: () => void
  readonly onDelete: () => void
}): ReactNode {
  const owner = ownerName(model, item.owner)
  const proj = projectName(model, item.project)
  const overlapText = item.overlap === 'skip' ? t('skipThisRun') : item.overlap === 'queue' ? t('queueIt') : t('runAlongside')
  return (
    <PeekFrame onClose={onClose}>
      <h2 className={css.title}>{item.title}</h2>
      <div className={css.actions}>
        <Button size="sm" icon={Play} disabled={!item.on} onClick={onRunNow}>{t('runNow')}</Button>
        <Button size="sm" icon={item.on ? Pause : Play} onClick={() => { onToggle(!item.on) }}>{item.on ? t('pause') : t('resume')}</Button>
        <Button size="sm" v="ghost" icon={Pencil} onClick={onEdit}>{t('edit')}</Button>
      </div>
      <div className={css.props}>
        <div className={css.k}>{t('owner')}</div><div className={css.v}><Avatar kind="agent" name={owner} size={20} />{owner}</div>
        <div className={css.k}>{t('schedule')}</div><div className={css.v}>{item.cadence}</div>
        {proj !== undefined && <><div className={css.k}>{t('project')}</div><div className={css.v}>{proj}</div></>}
        <div className={css.k}>{t('ifStillRunning')}</div><div className={css.v}>{overlapText}</div>
        <div className={css.k}>{t('onFailure')}</div><div className={css.v}>{item.notify ? t('notifyMeInbox') : t('doNotNotify')}</div>
      </div>
      {item.instruction !== undefined && item.instruction !== '' && (
        <>
          <div className={css.caption}>{t('instruction')}</div>
          <pre className={css.pre}>{item.instruction}</pre>
        </>
      )}
      <div className={css.caption}>{t('runHistory')}</div>
      {item.history.length === 0 ? <p className={css.body}>{t('notRunYet')}</p> : (
        <div className={css.list}>
          {item.history.map(entry => (
            <div key={entry.id} className={css.drow}>
              <I icon={entry.status === 'ok' ? Check : AlertTriangle} size={14} />
              <span className={css.grow}>{entry.status === 'ok' ? t('succeeded') : t('failed')} · {entry.manual === true ? t('manual') : t('scheduled')}</span>
              <span className={`${css.ds} ${css.tnum}`}>{new Date(entry.at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
      <div className={css.foot}><Button v="danger" size="sm" icon={Trash2} onClick={onDelete}>{t('delete')}</Button></div>
    </PeekFrame>
  )
}

/**
 * Dialog for creating or editing a schedule or automation.
 * @param props - copy, model, optional existing item, and callbacks.
 * @returns the dialog.
 */
export function AutomationEditor({
  t, model, item, onClose, onSave,
}: {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  readonly item: AutomationItem | undefined
  readonly onClose: () => void
  readonly onSave: (draft: AutomationDraft) => void
}): ReactNode {
  const [kind, setKind] = useState<'schedule' | 'automation'>(item?.kind ?? 'schedule')
  const [title, setTitle] = useState(item?.title ?? '')
  const [owner, setOwner] = useState(item?.owner ?? model.agents[0]?.id ?? '')
  const [cadence, setCadence] = useState(item?.cadence ?? '')
  const [project, setProject] = useState(item?.project ?? '')
  const [instruction, setInstruction] = useState(item?.instruction ?? '')
  const [overlap, setOverlap] = useState<'skip' | 'queue' | 'allow'>(item?.overlap ?? 'skip')
  const [notify, setNotify] = useState(item?.notify ?? true)
  const valid = title.trim() !== '' && cadence.trim() !== ''
  const save = (): void => {
    if (!valid) return
    onSave({
      kind, title: title.trim(), owner: owner === '' ? (model.agents[0]?.id ?? 'agent') : owner,
      cadence: cadence.trim(), overlap, notify,
      ...(project === '' ? {} : { project }),
      ...(instruction.trim() === '' ? {} : { instruction: instruction.trim() }),
    })
  }
  return (
    <Dialog title={item === undefined ? t('newAutomation') : t('editAutomation')} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={save}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="primary" disabled={!valid} onClick={save}>{item === undefined ? t('create') : t('save')}</Button></>}>
      <div className={css.form}>
        {item === undefined && (
          <div className={css.chips} role="group" aria-label={t('schedule')}>
            <Chip on={kind === 'schedule'} onClick={() => { setKind('schedule') }}>{t('kindSchedule')}</Chip>
            <Chip on={kind === 'automation'} onClick={() => { setKind('automation') }}>{t('kindEvent')}</Chip>
          </div>
        )}
        <lab.Field label={t('name')}><lab.Input value={title} onChange={(event) => { setTitle(event.target.value) }} /></lab.Field>
        <lab.Field label={kind === 'schedule' ? t('cadence') : t('trigger')}><lab.Input value={cadence} onChange={(event) => { setCadence(event.target.value) }} /></lab.Field>
        {model.agents.length > 0 && (
          <div className={css.chips} role="group" aria-label={t('owner')}>
            {model.agents.map(agent => (
              <Chip key={agent.id} on={owner === agent.id} onClick={() => { setOwner(agent.id) }}>{agent.name}</Chip>
            ))}
          </div>
        )}
        {model.projects.length > 0 && (
          <div className={css.chips} role="group" aria-label={t('project')}>
            {model.projects.map(proj => <Chip key={proj.id} on={project === proj.id} onClick={() => { setProject(project === proj.id ? '' : proj.id) }}>{proj.name}</Chip>)}
          </div>
        )}
        <div className={css.chips} role="group" aria-label={t('ifStillRunning')}>
          {(['skip', 'queue', 'allow'] as const).map(mode => (
            <Chip key={mode} on={overlap === mode} onClick={() => { setOverlap(mode) }}>
              {mode === 'skip' ? t('skipThisRun') : mode === 'queue' ? t('queueIt') : t('runAlongside')}
            </Chip>
          ))}
        </div>
        <Switch label={t('notifyMeInbox')} checked={notify} onChange={setNotify} />
        <lab.Field label={t('instruction')}><textarea className={css.area} rows={4} value={instruction} onChange={(event) => { setInstruction(event.target.value) }} aria-label={t('instruction')} /></lab.Field>
      </div>
    </Dialog>
  )
}
