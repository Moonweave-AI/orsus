/** Task peek (C4–C6): right drawer with details (inline edit + comments), plan & run & review, and revision history. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Avatar, Button, ConflictNotice, EmptyState, Field, IconAlertCircle, IconCheck, IconHistory, IconPlay, IconRestore, IconSparkle, IconTrash, MemberPicker, Notice, ProgressBar, Segmented, Select, Sheet, StatusChip, Tabs, TextArea, TextInput, Timeline, toast } from '../../ds/index.ts'
import { actions, isRemoteError, useStore, type Priority, type Revision, type Task, type TaskPatch, type TaskStatus } from '../../store/index.ts'
import { formatCurrency, loc, relativeTime, useLang, useT } from '../../i18n/index.ts'
import { clearForcedState, useScreenState } from '../../app/screenState.tsx'
import { closePeek } from '../../app/SidePeek.tsx'
import { navigate } from '../../app/router.ts'
import { toastUndo } from '../../app/undo.ts'
import { ROUTES } from '../../app/routes.ts'
import { openDirectMessage } from '../channels/dmHelper.ts'
import { ActionMenu } from './ActionMenu.tsx'
import { RunPanel } from '../../domain/ui-space/RunPanel.tsx'
import { CHIP, PRIORITIES, dueOptions, effStatus, reportError, usePersonName, usePersonOptions, workHref } from './model.ts'
import './i18n.ts'
import './i18n2.ts'
import './i18n3.ts'
import css from './work.module.css'

type Tab = 'details' | 'run' | 'history'
const STATUS_CHOICES: TaskStatus[] = ['todo', 'doing', 'review', 'done']

/** Save a patch with optimistic concurrency; surfaces conflicts to the caller and other failures as toasts. */
function useTaskSave(task: Task, onConflict: (pending: TaskPatch) => void) {
  return async (patch: TaskPatch, force = false): Promise<boolean> => {
    try {
      await actions.space.saveTask({ id: task.id, patch, ...(force ? {} : { expectedRevision: task.revision }) })
      return true
    } catch (e) {
      if (isRemoteError(e) && e.kind === 'conflict') { onConflict(patch); return false }
      reportError(e, () => { void actions.space.saveTask({ id: task.id, patch }).catch((err: unknown) => { reportError(err) }) })
      return false
    }
  }
}

function Details({ task, save }: { task: Task; save: (p: TaskPatch) => Promise<boolean> }) {
  const t = useT()
  const lang = useLang()
  const name = usePersonName()
  const people = usePersonOptions(true)
  const projects = useStore((s) => s.c.projects.filter((p) => p.spaceId === task.spaceId && !p.deletedAt))
  const [title, setTitle] = useState(loc(task.title, lang))
  const [desc, setDesc] = useState(loc(task.description, lang))
  const [comment, setComment] = useState('')
  const [sending, setSending] = useState(false)
  const [saved, setSaved] = useState(false)
  // Re-sync drafts when the underlying task changes (revision restore, conflict reload) or the language flips.
  useEffect(() => { setTitle(loc(task.title, lang)); setDesc(loc(task.description, lang)) }, [task.revision, task.id, lang])
  const flash = () => { setSaved(true); setTimeout(() => { setSaved(false) }, 1200) }
  const commit = async (patch: TaskPatch): Promise<void> => { if (await save(patch)) flash() }
  const send = async (): Promise<void> => {
    if (!comment.trim() || sending) return
    setSending(true)
    try { await actions.space.addTaskComment(task.id, comment.trim()); setComment('') } catch (e) { reportError(e, () => { void send() }) } finally { setSending(false) }
  }
  return (
    <div className={css.peekSection}>
      <Field label={t('work.composer.name')} hideLabel>
        <TextInput className={css.titleInput} value={title} aria-label={t('work.composer.name')} onChange={(e) => { setTitle(e.target.value) }}
          onBlur={() => { if (title.trim() && title !== loc(task.title, lang)) void commit({ title: title.trim() }); else setTitle(loc(task.title, lang)) }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
      </Field>
      <section className={css.propCard} aria-label={t('work.peek.props')}>
      <h3 className={css.cardEyebrow}>{t('work.peek.props')}</h3>
      <div className={css.fieldGrid}>
        <Field label={t('work.peek.status')}>
          <Segmented value={task.status === 'cancelled' ? 'todo' : effStatus(task)} label={t('work.peek.status')} onChange={(v) => { void actions.taskExt.move(task.id, v as TaskStatus, task.revision).then(flash).catch((e: unknown) => { reportError(e) }) }} options={STATUS_CHOICES.map((s) => ({ value: s, label: t(`common.status_${s}`) }))} />
        </Field>
        <Field label={t('work.peek.assignee')}>
          <MemberPicker people={people} value={task.assigneeId ?? ''} aria-label={t('work.peek.assignee')} placeholder={t('common.unassigned')} onChange={(v) => { void commit({ assigneeId: v || undefined }) }} />
        </Field>
        <Field label={t('work.peek.priority')}>
          <Select value={task.priority} onChange={(v) => { void commit({ priority: v as Priority }) }} options={PRIORITIES.map((p) => ({ value: p, label: t(`common.priority_${p}`) }))} />
        </Field>
        <Field label={t('work.peek.due')}>
          <Select value={task.due ?? ''} onChange={(v) => { void commit({ due: v || undefined }) }} options={dueOptions(task.due)} />
        </Field>
        <Field label={t('work.peek.project')} className={css.spanAll ?? ''}>
          <Select value={task.projectId} onChange={(v) => { void commit({ projectId: v }) }} options={[{ value: '', label: t('work.noProject') }, ...projects.map((p) => ({ value: p.id, label: `${p.key} · ${loc(p.name, lang)}` }))]} />
        </Field>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--ds-border)' }}>
        <Button size="sm" variant="secondary" icon={<IconPlay size={12} />} onClick={() => { navigate(`/session/new?task=${task.id}`) }}>
          {lang === 'zh' ? '在工作会话中执行' : 'Run in Work Session'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => { navigate(ROUTES.chat) }}>
          {lang === 'zh' ? '去频道讨论' : 'Discuss in Channel'}
        </Button>
        {task.assigneeId && (
          <Button size="sm" variant="ghost" onClick={() => { openDirectMessage(task.assigneeId!) }}>
            {lang === 'zh' ? `私聊 ${name(task.assigneeId)}` : `Message ${name(task.assigneeId)}`}
          </Button>
        )}
      </div>
      </section>
      <section className={css.secCard}>
      <Field label={t('work.peek.description')}>
        <TextArea rows={4} value={desc} placeholder={t('work.peek.descriptionEmpty')} onChange={(e) => { setDesc(e.target.value) }} onBlur={() => { if (desc !== loc(task.description, lang)) void commit({ description: desc }) }} />
      </Field>
      <p className={css.savedLine} role="status" aria-live="polite">{saved ? <><IconCheck size={12} />{t('work.savedField')}</> : <span className={css.muted}>{t('work.peek.created', { who: name(task.creatorId), when: relativeTime(task.createdAt) })}</span>}</p>

      </section>
      <section aria-labelledby="cm-h" className={css.secCard}>
        <h3 id="cm-h" className={css.h3}>{t('work.comments')} <span className={css.count}>{task.comments.length}</span></h3>
        {task.comments.length === 0 && <p className={css.muted}>{t('work.commentEmpty')}</p>}
        <ul className={css.comments}>
          {task.comments.map((c) => (
            <li key={c.id}>
              <Avatar kind={c.authorId.startsWith('a-') ? 'agent' : 'human'} name={name(c.authorId)} size={24} />
              <div><div className={css.cmHead}><strong>{name(c.authorId)}</strong><span className={css.muted}>{relativeTime(c.at)}</span></div><p>{loc(c.body, lang)}</p></div>
            </li>
          ))}
        </ul>
        <div className={css.composer}>
          <TextArea rows={2} value={comment} placeholder={t('work.commentPlaceholder')} aria-label={t('work.comments')} onChange={(e) => { setComment(e.target.value) }} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void send() } }} />
          <div className={css.composerBar}><span className={css.muted}>{t('work.commentHint')}</span><Button size="sm" variant="primary" disabled={!comment.trim()} loading={sending} onClick={() => { void send() }}>{t('work.commentSend')}</Button></div>
        </div>
      </section>
    </div>
  )
}

function History({ task }: { task: Task }) {
  const t = useT()
  const lang = useLang()
  const name = usePersonName()
  const revs = useStore((s) => s.revisions[task.id])
  const list = useMemo<Revision[]>(() => revs ?? [], [revs])
  const fmt = (field: string, v: unknown): string => {
    if (v == null || v === '') return '—'
    if (field === 'title' || field === 'description') return loc(v as string, lang)
    if (field === 'status') return t(`common.status_${String(v)}`)
    if (field === 'priority') return t(`common.priority_${String(v)}`)
    if (field === 'assigneeId') return name(String(v))
    return typeof v === 'object' ? '…' : String(v)
  }
  const restore = async (r: Revision): Promise<void> => {
    try { await actions.space.restoreTaskRevision(task.id, r.id); toast({ title: t('work.restored', { n: r.rev }), tone: 'success' }) } catch (e) { reportError(e, () => { void restore(r) }) }
  }
  if (list.length === 0) return <EmptyState compact icon={<IconHistory size={20} />} title={t('work.historyEmpty')} />
  return (
    <div className={css.peekSection}>
      <Timeline items={list.map((r, i) => ({
        id: r.id, status: i === 0 ? 'current' as const : 'done' as const,
        title: <span>{loc(r.summary, lang)}</span>,
        meta: t('work.historyBy', { who: name(r.actorId), when: relativeTime(r.at) }) + ` · ${t('work.historyRev', { n: r.rev })}`,
        body: (
          <div className={css.revBody}>
            {r.changes.slice(0, 4).map((c) => <div key={c.field} className={css.change}><span>{t(`work.field.${c.field}`)}</span><span className={css.muted}>{fmt(c.field, c.from)} → {fmt(c.field, c.to)}</span></div>)}
            {i === 0 ? <span className={css.muted}>{t('work.historyCurrent')}</span> : <Button size="sm" variant="ghost" icon={<IconRestore size={14} />} onClick={() => { void restore(r) }}>{t('work.historyRestore')}</Button>}
          </div>
        ),
      }))} />
    </div>
  )
}
/** Clean inline Task detail/run/history view used directly inside `SidePeek` (`openPeek('/work/task/:id')`) with zero nested `<Sheet>`. */
export function TaskPeekInline({ taskId }: { taskId: string | undefined }) {
  const t = useT()
  const lang = useLang()
  const state = useScreenState()
  const task = useStore((s) => s.c.tasks.find((x) => x.id === taskId))
  const project = useStore((s) => s.c.projects.find((p) => p.id === task?.projectId))
  const [tab, setTab] = useState<Tab>('details')
  const [conflict, setConflict] = useState<TaskPatch | null>(null)
  const save = useTaskSave((task ?? ({} as Task)), (p) => { setConflict(p) })

  if (!task) {
    return (
      <div style={{ padding: 24 }}>
        <EmptyState icon={<IconAlertCircle size={20} />} title={t('work.taskNotFound')} body={t('work.taskNotFoundBody')} />
      </div>
    )
  }

  const complete = async (): Promise<void> => {
    try {
      if (effStatus(task) === 'done' || task.status === 'cancelled') await actions.taskExt.reopen(task.id)
      else await actions.space.transitionTask(task.id, 'done', task.revision)
    } catch (e) { reportError(e) }
  }

  return (
    <div style={{ padding: '18px 24px 28px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 16 }}>{task.key}</strong>
            <StatusChip status={CHIP[effStatus(task)]} label={t(`common.status_${effStatus(task)}`)} />
          </div>
          <span className={css.muted}>{project ? loc(project.name, lang) : t('work.noProject')}</span>
        </div>
        {!task.deletedAt && (
          <Button variant="primary" size="sm" icon={<IconCheck size={14} />} onClick={() => { void complete() }}>
            {effStatus(task) === 'done' || task.status === 'cancelled' ? t('work.peek.reopen') : t('work.peek.complete')}
          </Button>
        )}
      </div>

      {state === 'error' && <Notice tone="danger" title={t('common.errorTitle')}>{t('common.errorBody')}</Notice>}
      {(conflict || state === 'conflict') && (
        <ConflictNotice
          title={t('common.conflictTitle')}
          body={t('common.conflictBody')}
          reloadLabel={t('common.reload')}
          keepLabel={t('common.keepMine')}
          onReload={() => { clearForcedState(); setConflict(null) }}
          onKeepMine={() => { clearForcedState(); const p = conflict; setConflict(null); if (p && Object.keys(p).length) void save(p, true) }}
        />
      )}

      <Tabs
        value={tab}
        onChange={setTab}
        label={t('work.title.peek')}
        items={[
          { value: 'details', label: t('work.tab.details') },
          { value: 'run', label: t('work.tab.run') },
          { value: 'history', label: t('work.tab.history') },
        ]}
      />
      <div role="tabpanel">
        {tab === 'details' && <Details task={task} save={save} />}
        {tab === 'run' && <RunPanel task={task} />}
        {tab === 'history' && <History task={task} />}
      </div>
    </div>
  )
}
void closePeek

export function TaskPeek({ taskId }: { taskId: string | undefined }) {
  const t = useT()
  const lang = useLang()
  const state = useScreenState()
  const task = useStore((s) => s.c.tasks.find((x) => x.id === taskId))
  const project = useStore((s) => s.c.projects.find((p) => p.id === task?.projectId))
  const [tab, setTab] = useState<Tab>('details')
  const [conflict, setConflict] = useState<TaskPatch | null>(null)
  const lastTask = useRef<Task | undefined>(undefined)
  if (task) lastTask.current = task
  const shown = task ?? lastTask.current
  const open = taskId !== undefined
  useEffect(() => { setTab(lastTask.current?.review?.state === 'pending' && lastTask.current.run ? 'run' : 'details'); setConflict(null) }, [taskId])
  const close = (): void => {
    const qs = location.hash.includes('?') ? new URLSearchParams(location.hash.split('?')[1]) : null
    const from = qs?.get('from')
    navigate(from && from.startsWith('/') ? from : workHref(ROUTES.work))
  }
  const save = useTaskSave(shown as Task, (p) => { setConflict(p) })

  const remove = async (): Promise<void> => {
    if (!shown) return
    try {
      const { undoToken } = await actions.space.trashTask(shown.id)
      close()
      toastUndo(t('work.deleted', { key: shown.key }), undoToken)
    } catch (e) { reportError(e, () => { void remove() }) }
  }
  const complete = async (): Promise<void> => {
    if (!shown) return
    try {
      if (effStatus(shown) === 'done' || shown.status === 'cancelled') await actions.taskExt.reopen(shown.id)
      else if (shown.review?.state === 'pending') { setTab('run'); window.setTimeout(() => { document.getElementById('rv-h')?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, 60) }
      else await actions.space.transitionTask(shown.id, 'done', shown.revision)
    } catch (e) { if (isRemoteError(e) && e.kind === 'conflict') setConflict({}); else reportError(e, () => { void complete() }) }
  }
  const cancel = async (): Promise<void> => {
    if (!shown) return
    const prev = shown.status
    try {
      await actions.taskExt.cancel(shown.id)
      toast({ title: t('work.cancelled', { key: shown.key }), tone: 'info', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.space.transitionTask(shown.id, prev) } } })
    } catch (e) { reportError(e, () => { void cancel() }) }
  }
  const title = shown ? `${shown.key}` : t('work.title.peek')
  return (
    <Sheet open={open} onClose={close} title={title} subtitle={shown ? (project ? loc(project.name, lang) : t('work.noProject')) : undefined} width={560}
      footer={shown && !shown.deletedAt ? (
        <>
          <ActionMenu label={t('common.more')} align="start" side="top" items={[
            ...(shown.status !== 'cancelled' && effStatus(shown) !== 'done' ? [{ id: 'cancel', label: t('work.peek.cancelTask'), onSelect: () => { void cancel() } }] : []),
            { id: 'delete', label: t('work.peek.delete'), icon: <IconTrash size={14} />, danger: true, onSelect: () => { void remove() } },
          ]} />
          <span className={css.grow} />
          {!(shown.review?.state === 'pending' && tab === 'run') && <Button variant="primary" icon={<IconCheck size={14} />} onClick={() => { void complete() }}>{effStatus(shown) === 'done' || shown.status === 'cancelled' ? t('work.peek.reopen') : shown.review?.state === 'pending' ? t('work.peek.reviewNow') : t('work.peek.complete')}</Button>}
        </>
      ) : undefined}>
      {!shown ? (
        <EmptyState icon={<IconAlertCircle size={20} />} title={t('work.taskNotFound')} body={t('work.taskNotFoundBody')} primary={<Button onClick={() => { navigate(ROUTES.work + '/trash') }}>{t('work.openTrash')}</Button>} />
      ) : state === 'loading' ? (
        <div className={css.peekSkeleton} aria-busy="true" aria-label={t('common.loading')}><i /><i /><i /><i /></div>
      ) : state === 'forbidden' ? (
        <EmptyState compact title={t('common.forbiddenTitle')} body={t('common.forbiddenBody', { who: t('work.perm.who') })} />
      ) : (
        <div className={css.peek}>
          {state === 'error' && <Notice tone="danger" title={t('common.errorTitle')}>{t('common.errorBody')}</Notice>}
          {state === 'offline' && <Notice tone="warn" title={t('common.offlineTitle')}>{t('common.offlineBody')}</Notice>}
          {(conflict || state === 'conflict') && (
            <ConflictNotice title={t('common.conflictTitle')} body={t('common.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')}
              onReload={() => { clearForcedState(); setConflict(null) }}
              onKeepMine={() => { clearForcedState(); const p = conflict; setConflict(null); if (p && Object.keys(p).length) void save(p, true) }} />
          )}
          {shown.deletedAt && <Notice tone="warn" title={t('work.trash')} action={<Button size="sm" onClick={() => { void actions.space.untrashTask(shown.id) }}>{t('work.restore')}</Button>}>{t('work.deletedAgo', { when: relativeTime(shown.deletedAt) })}</Notice>}
          <div className={css.peekHead}><StatusChip status={CHIP[effStatus(shown)]} label={t(`common.status_${effStatus(shown)}`)} /></div>
          <Tabs value={tab} onChange={setTab} label={t('work.title.peek')} items={[{ value: 'details', label: t('work.tab.details') }, { value: 'run', label: t('work.tab.run') }, { value: 'history', label: t('work.tab.history') }]} />
          <div role="tabpanel">
            {tab === 'details' && <Details task={shown} save={save} />}
            {tab === 'run' && <RunPanel task={shown} />}
            {tab === 'history' && <History task={shown} />}
          </div>
        </div>
      )}
    </Sheet>
  )
}
