/** The Work board moves tasks through existing authorized human lifecycle actions. */
import { useRef, useState } from 'react'
import { Button, Input, StateDot, Tooltip, IconPlusOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { teamMembers, type TeamTask } from '@moonweaveai/dsh-space/types'
import type { SpaceTranslate } from './SpacePage.tsx'
import type { SpaceScreen } from './store.ts'
import { Avatar } from './SpaceConversationIdentity.tsx'
import css from './SpaceTeamWorkbench.module.css'
import pageCss from './SpaceWorkPages.module.css'

type Snapshot = NonNullable<SpaceScreen['snapshot']>
type BoardLimits = NonNullable<Snapshot['space']['settings']['boardWipLimits']>
type Lane = keyof BoardLimits
const COLUMNS = [
  { id: 'todo', label: 'work.page.taskStatus.todo', tone: 'idle' },
  { id: 'active', label: 'work.page.taskStatus.active', tone: 'ongoing' },
  { id: 'review', label: 'work.page.taskStatus.review', tone: 'warning' },
  { id: 'done', label: 'work.page.taskStatus.done', tone: 'done' },
] as const
const NO_LIMITS: BoardLimits = { todo: null, active: null, review: null, done: null }
const laneOf = (task: TeamTask): Lane => task.status === 'done' ? 'done' : task.status === 'review' ? 'review'
  : task.status === 'running' || task.status === 'waiting' || task.status === 'paused' || task.status === 'failed' ? 'active' : 'todo'

/** @param props - authorized tasks, Work board settings, and lifecycle callbacks. @returns board and limit editor. */
export function WorkBoard({ tasks, snapshot, avatars, t, canCreate, canManage, error, onSelect, onAdd, onStart, onSaveLimits }: {
  tasks: readonly TeamTask[]
  snapshot: Snapshot
  avatars: SpaceScreen['avatars']
  t: SpaceTranslate
  canCreate: boolean
  canManage: boolean
  error: string | null
  onSelect: (id: string) => void
  onAdd: () => void
  onStart: (id: string) => Promise<void>
  onSaveLimits: (limits: BoardLimits, expectedRevision: number) => Promise<boolean>
}) {
  const [dragging, setDragging] = useState<TeamTask | null>(null)
  const [moving, setMoving] = useState<string | null>(null)
  const [moveNotice, setMoveNotice] = useState<string | null>(null)
  const activeMove = useRef(false)
  const limits = snapshot.space.settings.boardWipLimits ?? NO_LIMITS
  const members = teamMembers(snapshot)
  const pages = new Map(snapshot.pages.map(page => [page.id, page]))
  const canMove = (task: TeamTask): boolean => task.humanActions.length > 0 || snapshot.creatableParentPageIds.includes(task.id)
  const move = async (task: TeamTask, lane: Lane): Promise<void> => {
    if (activeMove.current || laneOf(task) === lane || !canMove(task)) return
    setMoveNotice(null)
    if ((lane === 'review' && (task.humanActions.includes('submit') || !task.human && laneOf(task) === 'active'))
      || (lane === 'done' && (task.humanActions.includes('accept') || !task.human && task.status === 'review'))) {
      onSelect(task.id)
      return
    }
    if (lane !== 'active' || !task.humanActions.includes('start')) {
      setMoveNotice(t('work.page.boardMoveUnavailable', { title: task.title }))
      return
    }
    activeMove.current = true
    setMoving(task.id)
    try { await onStart(task.id) }
    catch (cause) { setMoveNotice(cause instanceof Error ? cause.message : t('teams.loadFailed')) }
    finally { activeMove.current = false; setMoving(null) }
  }
  return <>
    <p className={pageCss.boardHint}>{t('work.page.boardHint')}</p>
    {moveNotice === null ? null : <p role="alert" className={css.notice}>{moveNotice}</p>}
    <div className={css.board}>{COLUMNS.map((column, index) => {
      const items = tasks.filter(task => task.status !== 'cancelled' && laneOf(task) === column.id)
      const canDrop = dragging !== null && laneOf(dragging) !== column.id
      const limit = limits[column.id]
      const over = limit !== null && items.length > limit
      const near = limit !== null && !over && items.length >= Math.ceil(limit * 0.8)
      const title = t(column.label)
      return <section className={css.boardColumn} key={column.id} aria-label={title} data-over-limit={over || undefined}
        onDragOver={(event) => { if (canDrop) event.preventDefault() }}
        onDrop={(event) => {
          if (!canDrop || dragging === null) return
          event.preventDefault()
          void move(dragging, column.id)
          setDragging(null)
        }}>
        <h2><StateDot state={column.tone} size={13} />{title}
          <small className={css.boardCount} data-over={over || undefined}>{limit === null ? items.length : `${items.length}/${limit}`}</small>
          {!canCreate ? null : <Tooltip label={t('work.page.newTask')}><Button className={css.boardAdd} size="sm" variant="ghost"
            aria-label={t('work.page.newTaskInLane', { title })} onClick={onAdd}><IconPlusOutlineRegular size={15} /></Button></Tooltip>}
        </h2>
        {limit === null ? null : <progress className={css.boardMeter} data-state={over ? 'over' : near ? 'near' : 'ok'}
          aria-label={t(over ? 'work.page.boardOverflow' : 'work.page.boardLimitCurrent', { title, limit })}
          max={limit} value={Math.min(items.length, limit)} />}
        {items.length === 0 ? <p className={css.emptyLine}>{t('work.page.emptyBoard')}</p> : items.map((task) => {
          const owner = members.find(member => member.id === task.assigneeId)
          const due = pages.get(task.id)?.dueAt
          const draggable = canMove(task) && moving === null
          return <article className={css.boardTask} key={task.id} draggable={draggable}
            onDragStart={(event) => {
              if (!draggable) return
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', task.id)
              setDragging(task)
            }} onDragEnd={() => { setDragging(null) }}>
            <button type="button" className={css.boardOpen} onClick={() => { onSelect(task.id) }}
              onKeyDown={(event) => {
                if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
                const next = COLUMNS[index + (event.key === 'ArrowLeft' ? -1 : 1)]
                if (next !== undefined) { event.preventDefault(); void move(task, next.id) }
              }}>
              <strong>{task.title}</strong>
              <small>{snapshot.projects.find(item => item.taskIds.includes(task.id))?.title}</small>
              <span>{due == null ? null : <time dateTime={due}>{new Date(due).toLocaleDateString(undefined,
                { month: 'short', day: 'numeric', timeZone: 'UTC' })}</time>}
              {owner === undefined ? null : <Avatar avatar={owner.avatar} name={owner.name}
                src={owner.avatar.kind === 'image' ? avatars[owner.avatar.blobId] : undefined} />}</span>
            </button>
          </article>
        })}
        {!canManage ? null : <footer className={css.boardLimitControl}>
          <BoardLimit title={title} lane={column.id} limits={limits} revision={snapshot.space.settings.revision}
            t={t} error={error} onSave={onSaveLimits} />
        </footer>}
      </section>
    })}</div>
  </>
}

function BoardLimit({ title, lane, limits, revision, t, error, onSave }: {
  title: string
  lane: Lane
  limits: BoardLimits
  revision: number
  t: SpaceTranslate
  error: string | null
  onSave: (limits: BoardLimits, expectedRevision: number) => Promise<boolean>
}) {
  const [edit, setEdit] = useState<{ draft: string; initial: BoardLimits; revision: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const cancelled = useRef(false)
  const limit = limits[lane]
  const label = t('work.page.boardLimit', { title })
  if (edit === null) return <Tooltip label={label}><Button variant="ghost" size="sm" aria-label={label}
    onClick={() => {
      cancelled.current = false
      setEdit({ draft: limit === null ? '' : String(limit), initial: limits, revision })
    }}>{limit === null ? t('work.page.boardSetLimit') : t('work.page.boardLimitCurrent', { title, limit })}</Button></Tooltip>
  const value = edit.draft === '' ? null : Number(edit.draft)
  const invalid = value !== null && (!Number.isSafeInteger(value) || value < 1)
  const save = async (): Promise<void> => {
    if (invalid || inFlight.current || cancelled.current) return
    if (value === edit.initial[lane]) { setEdit(null); return }
    inFlight.current = true
    setBusy(true)
    try {
      if (await onSave({ ...edit.initial, [lane]: value }, edit.revision)) setEdit(null)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return <form className={css.boardLimitForm} onSubmit={(event) => { event.preventDefault(); void save() }}>
    <Input className={css.boardLimitInput ?? ''} autoFocus type="number" min={1} step={1} disabled={busy} aria-label={label}
      aria-invalid={invalid || undefined} placeholder={t('work.page.noLimit')} value={edit.draft}
      onChange={(event) => { setEdit({ ...edit, draft: event.target.value }) }}
      onBlur={() => { void save() }} onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          cancelled.current = true
          setEdit(null)
        }
      }} />
    {invalid ? <small role="alert">{t('work.page.boardLimitInvalid')}</small>
      : error === null ? null : <p role="alert" className={css.notice}>{error}</p>}
  </form>
}
