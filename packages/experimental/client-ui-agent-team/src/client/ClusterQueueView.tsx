/**
 * `Queue` tab of the Agent cluster page: waiting work with drag-and-drop and keyboard ordering,
 * inline agent assignment, priority selection, explicit reason why each item waits,
 * plus active and completed work sections.
 */

import { useState, type DragEvent, type KeyboardEvent } from 'react'
import {
  Button, EmptyState,
  IconChevronDownOutlineMedium,
  IconPlayOutlineRegular,
  Tag,
  kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { GripVertical } from 'lucide-react'
import type { NS, TeamKey } from './locales.ts'
import type { ClusterDerivedView } from './cluster-model.ts'
import type { ClusterAgentItem, ClusterPageActions, ClusterQueueItem } from './cluster-types.ts'
import { WindowRows, type RowPlace } from './WindowRows.tsx'
import css from './ClusterPage.module.css'

/** Where the folded groups of the queue are remembered; every group starts open. */
const FOLD_KEY = 'orsus.swarm.queue.folded'

function readFolded(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(FOLD_KEY) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.filter(entry => typeof entry === 'string') : [])
  } catch (_unreadable: unknown) {
    // Blocked or damaged storage only loses the remembered folds.
    return new Set()
  }
}

/** Props for {@link ClusterQueueView}. */
export interface ClusterQueueViewProps {
  readonly derived: ClusterDerivedView
  readonly readOnly: boolean
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
}

/** Height taken for a queue row that was not drawn yet, in pixels. */
const ROW_HEIGHT = 56

const PRIORITIES: readonly { readonly value: number; readonly key: TeamKey }[] = [
  { value: 1, key: 'cluster.prioUrgent' },
  { value: 2, key: 'cluster.prioHigh' },
  { value: 3, key: 'cluster.prioMedium' },
  { value: 4, key: 'cluster.prioLow' },
  { value: 0, key: 'cluster.prioNone' },
]

function priorityKey(priority: number): TeamKey {
  return PRIORITIES.find(p => p.value === priority)?.key ?? 'cluster.prioMedium'
}

function moveId(ids: readonly string[], fromId: string, toId: string): readonly string[] {
  if (fromId === toId) return ids
  const fromIdx = ids.indexOf(fromId)
  const toIdx = ids.indexOf(toId)
  if (fromIdx === -1 || toIdx === -1) return ids
  const copy = [...ids]
  const [picked] = copy.splice(fromIdx, 1)
  if (picked !== undefined) copy.splice(toIdx, 0, picked)
  return copy
}

function QueueRow({
  item,
  waitingIds,
  agents,
  readOnly,
  draggingId = null,
  onDragStart,
  onDragOver,
  onDrop,
  actions,
  t,
  place,
}: {
  readonly place: RowPlace
  readonly item: ClusterQueueItem
  readonly waitingIds: readonly string[]
  readonly agents: readonly ClusterAgentItem[]
  readonly readOnly: boolean
  readonly draggingId?: string | null | undefined
  readonly onDragStart?: ((id: string) => void) | undefined
  readonly onDragOver?: ((event: DragEvent<HTMLDivElement>) => void) | undefined
  readonly onDrop?: ((targetId: string) => void) | undefined
  readonly actions: ClusterPageActions
  readonly t: TranslateNS<typeof NS>
}) {
  const handleKeyReorder = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!item.canReorder || !event.altKey) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const idx = waitingIds.indexOf(item.id)
    const target = waitingIds[idx + (event.key === 'ArrowUp' ? -1 : 1)]
    if (target !== undefined) void actions.reorderQueue(moveId(waitingIds, item.id, target))
  }

  const assignItems: kit.MenuEntry[] = [
    {
      id: 'unassigned',
      label: t('unowned'),
      checked: item.assigneeId === undefined,
      role: 'menuitemradio',
      onSelect: () => { void actions.assignQueueTask(item.id, null) },
    },
    ...agents.flatMap(ag => ag.residentId === undefined
      ? []
      : [{
        id: ag.residentId,
        label: ag.name,
        checked: item.assigneeId === ag.residentId,
        role: 'menuitemradio' as const,
        onSelect: () => { if (ag.residentId !== undefined) void actions.assignQueueTask(item.id, ag.residentId) },
      }]),
  ]

  const priorityItems: kit.MenuEntry[] = PRIORITIES.map(p => ({
    id: String(p.value),
    label: t(p.key),
    checked: item.priority === p.value,
    role: 'menuitemradio',
    onSelect: () => { void actions.setQueueTaskPriority(item.id, p.value) },
  }))

  const waitTone = item.waitKind === 'approval' || item.waitKind === 'blocked'
    ? 'warn'
    : item.waitKind === 'overlap'
      ? 'danger'
      : 'neutral'

  return (
    <div
      className={draggingId === item.id ? `${css.queueRow} ${css.queueRowDragging}` : css.queueRow}
      draggable={item.canReorder}
      tabIndex={item.canReorder ? 0 : undefined}
      {...place}
      data-queue-item={item.id}
      data-queue-stage={item.stage}
      onKeyDown={handleKeyReorder}
      onDragStart={() => { if (item.canReorder) onDragStart?.(item.id) }}
      onDragOver={item.canReorder ? onDragOver : undefined}
      onDrop={() => { if (item.canReorder) onDrop?.(item.id) }}
    >
      <span className={css.queueGrip} aria-hidden="true">
        {item.canReorder ? <GripVertical size={14} aria-hidden="true" /> : null}
      </span>

      <div className={css.queueMain}>
        <div className={css.queueTitleLine}>
          {item.taskKey !== undefined && <span className={css.queueKey}>{item.taskKey}</span>}
          <span className={css.queueTitle}>{item.title}</span>
          {item.projectName !== undefined && <Tag>{item.projectName}</Tag>}
        </div>
        {item.stage === 'waiting' && (
          <span className={css.queueReason} data-tone={waitTone}>
            <span className={css.queueReasonDot} />
            <span>{item.waitReason}</span>
          </span>
        )}
      </div>

      <div className={css.queueControls}>
        {item.writableTask && !readOnly ? (
          <kit.Menu
            label={t('cluster.priorityAria', { title: item.title })}
            align="end"
            width={156}
            items={priorityItems}
            trigger={({ open: _open, ...btn }) => (
              <Button variant="ghost" size="sm" {...btn}>
                <span>{t(priorityKey(item.priority))}</span>
                <IconChevronDownOutlineMedium size={12} />
              </Button>
            )}
          />
        ) : (
          <span className={css.queueStaticPill}>{t(priorityKey(item.priority))}</span>
        )}

        {item.writableTask && !readOnly ? (
          <kit.Menu
            label={t('cluster.assignAria', { title: item.title })}
            align="end"
            width={188}
            items={assignItems}
            trigger={({ open: _open, ...btn }) => (
              <Button variant="ghost" size="sm" {...btn}>
                {item.assigneeAvatar !== undefined && (
                  <kit.AgentAvatar agentId={item.assigneeAvatar} name={item.assigneeName ?? ''} size={18} live={false} presence={false} />
                )}
                <span>{item.assigneeName ?? t('unowned')}</span>
                <IconChevronDownOutlineMedium size={12} />
              </Button>
            )}
          />
        ) : (
          <span className={css.queueAssigneeReadonly}>
            {item.assigneeAvatar !== undefined && (
              <kit.AgentAvatar agentId={item.assigneeAvatar} name={item.assigneeName ?? ''} size={18} live={false} presence={false} />
            )}
            <span>{item.assigneeName ?? t('unowned')}</span>
          </span>
        )}

        {item.stage === 'waiting' && item.writableTask && !readOnly && (
          <Button
            variant="secondary"
            size="xs"
            onClick={() => { void actions.runQueueTaskNow(item.id, item.assigneeId) }}
          >
            <IconPlayOutlineRegular size={12} />
            <span>{t('cluster.startTask')}</span>
          </Button>
        )}
      </div>
    </div>
  )
}

/**
 * Render the `Queue` tab with draggable waiting rows, priority & assignee menus, and wait reasons.
 * @param props - Derived queue items, read-only state, actions, and translator.
 * @returns Complete `Queue` view.
 */
export function ClusterQueueView({ derived, readOnly, actions, t }: ClusterQueueViewProps) {
  const { queueItems, allAgents } = derived
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [folded, setFolded] = useState<ReadonlySet<string>>(readFolded)
  const fold = (group: string): void => {
    const next = new Set(folded)
    if (!next.delete(group)) next.add(group)
    setFolded(next)
    window.localStorage.setItem(FOLD_KEY, JSON.stringify([...next]))
  }

  const waiting = queueItems.filter(item => item.stage === 'waiting')
  const inProgress = queueItems.filter(item => item.stage === 'in_progress')
  const completed = queueItems.filter(item => item.stage === 'completed')
  const waitingIds = waiting.map(item => item.id)

  if (queueItems.length === 0) {
    return (
      <div className={css.queueBody} data-cluster-tab="queue">
        <EmptyState
          illustration="tasks" title={t('cluster.queueEmptyTitle')} body={t('cluster.queueEmptyInvite')}
          action={readOnly ? undefined : (
            <Button variant="primary" size="md" onClick={() => { void actions.startNewMission() }}>
              {t('cluster.newMission')}
            </Button>
          )}
        />
      </div>
    )
  }

  const renderStaticQueueList = (items: readonly ClusterQueueItem[]) => (
    <WindowRows items={items} estimate={ROW_HEIGHT} className={css.queueList}>
      {(item, place) => (
        <QueueRow
          key={item.id}
          place={place}
          item={item}
          waitingIds={waitingIds}
          agents={allAgents}
          readOnly={readOnly}
          actions={actions}
          t={t}
        />
      )}
    </WindowRows>
  )

  const head = (group: string, title: string, count: number) => (
    <div className={css.queueSectionHead}>
      <Button variant="ghost" size="xs" aria-expanded={!folded.has(group)} onClick={() => { fold(group) }}>
        <IconChevronDownOutlineMedium size={14} className={folded.has(group) ? css.queueFolded : undefined} />
        <strong>{title}</strong>
      </Button>
      <span className={css.finishedCount}>{count}</span>
    </div>
  )

  return (
    <div className={css.queueBody} data-cluster-tab="queue">
      <div className={css.queueContainer}>
        <section className={css.queueSection} aria-label={t('cluster.waitingQueue')}>
          {head('waiting', t('cluster.waitingQueue'), waiting.length)}
          {folded.has('waiting') ? null : waiting.length === 0 ? (
            <p className={css.quietEmpty}>{t('cluster.noWaitingTasks')}</p>
          ) : (
            <WindowRows items={waiting} estimate={ROW_HEIGHT} pinned={[draggingId]} className={css.queueList}>
              {(item, place) => (
                <QueueRow
                  key={item.id}
                  place={place}
                  item={item}
                  waitingIds={waitingIds}
                  agents={allAgents}
                  readOnly={readOnly}
                  draggingId={draggingId}
                  onDragStart={setDraggingId}
                  onDragOver={(e) => { e.preventDefault() }}
                  onDrop={(targetId) => {
                    if (draggingId !== null) void actions.reorderQueue(moveId(waitingIds, draggingId, targetId))
                    setDraggingId(null)
                  }}
                  actions={actions}
                  t={t}
                />
              )}
            </WindowRows>
          )}
        </section>

        {([['inProgress', t('cluster.inProgress'), inProgress], ['completed', t('cluster.completed'), completed]] as const).map(([group, title, items]) => (
          <section key={group} className={css.queueSection} aria-label={title}>
            {head(group, title, items.length)}
            {!folded.has(group) && items.length > 0 && renderStaticQueueList(items)}
          </section>
        ))}
      </div>
    </div>
  )
}
