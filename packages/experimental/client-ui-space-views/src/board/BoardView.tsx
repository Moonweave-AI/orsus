import { useLayoutEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react'
import { Button, EmptyState, Select, Tag, type TagTone } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { SpaceViewOwnerProps } from '@moonweaveai/orsus-client-ui-space/client'
import { databaseSystemFields, formatMemberValue, memberRefKey, UNASSIGNED_MEMBER_KEY, type SpaceMemberRef } from '@moonweaveai/orsus-space/types'
import { MemberAvatar } from '../member/MemberAvatar.tsx'
import { BOARD_NS, type SpaceBoardKey } from './locales.ts'
import {
  boardSettings, buildBoard, cellKey, indexValues, resolveColumnProperty,
  type BoardCard, type BoardColumn, type BoardMemberOption, type BoardProperty,
} from './model.ts'
import { BOARD_COLUMN_WIDTH, boardCardWindow, boardColumnWindow } from './window.ts'
import css from './BoardView.module.css'

/** Saves one cell value; resolves to false when not saved. */
export type BoardCellSaver = (pageId: string, propertyId: string, text: string, expectedText: string | null) => Promise<boolean>

/** Generic member entry accepted by the board. */
export type BoardMemberInput = BoardMemberOption | { readonly id: string; readonly name: string }

/** Props of the board renderer. */
export type BoardViewProps = SpaceViewOwnerProps & PropsLocale<typeof BOARD_NS> & {
  /** Selectable members for assignment and display. */
  readonly members?: readonly BoardMemberInput[] | undefined
  /** Cell saver callback; status/select and member drag changes use this. */
  readonly onCell?: BoardCellSaver | undefined
}

type Translate = BoardViewProps['t']

const NO_MEMBERS: readonly BoardMemberInput[] = []
const NO_SET: ReadonlySet<string> = new Set()
/** Select id of the empty choice. */
const NONE = '$none'

const STATUS_TONES: Readonly<Record<string, TagTone>> = {
  running: 'info', waiting: 'warning', review: 'warning', rework: 'warning', failed: 'danger', done: 'success',
}

const STATUS_LABELS: Readonly<Record<string, SpaceBoardKey>> = {
  draft: 'status.draft', queued: 'status.queued', running: 'status.running', waiting: 'status.waiting',
  paused: 'status.paused', failed: 'status.failed', rework: 'status.rework', review: 'status.review',
  done: 'status.done', cancelled: 'status.cancelled',
}

function statusLabel(t: Translate, status: string): string {
  const key = STATUS_LABELS[status]
  return key !== undefined ? t(key) : status
}

function normalizeMembers(inputs: readonly BoardMemberInput[]): readonly BoardMemberOption[] {
  return inputs.map((item) => {
    if ('ref' in item) {
      return item
    }
    const id = (item as { id: string }).id
    const isAgent = id.startsWith('agent:') || id.startsWith('r')
    const ref: SpaceMemberRef = isAgent
      ? { kind: 'agent', resident: (id.startsWith('agent:') ? id.slice(6) : id) as SpaceMemberRef extends { kind: 'agent'; resident: infer R } ? R : never }
      : { kind: 'human', principal: id }
    return { ref, name: item.name }
  })
}

function isEditableColumnProperty(propertyId: string, properties: readonly BoardProperty[]): boolean {
  if (propertyId === databaseSystemFields.status) return false
  const prop = properties.find(p => p.id === propertyId)
  return prop !== undefined && (prop.type === 'status' || prop.type === 'select')
}

/**
 * Draw a Kanban board view: columns derived from status/select, optional swimlanes,
 * WIP limits with visual overflow, drag-to-change column, drag card onto member avatar to assign,
 * and virtualized windowing.
 * @param props - slot owner props, translator, and optional members / saver.
 * @returns the board component.
 */
export function BoardView(props: BoardViewProps): ReactNode {
  return <BoardBody key={props.view.id} {...props} />
}

function BoardBody({ view, properties, rows, values, onOpen, members = NO_MEMBERS, onCell, t }: BoardViewProps): ReactNode {
  const settings = useMemo(() => boardSettings(view), [view])
  const normalizedMembers = useMemo(() => normalizeMembers(members), [members])

  const [columnBy, setColumnBy] = useState<string>(() => resolveColumnProperty(settings, properties))
  const [swimlaneBy, setSwimlaneBy] = useState<string | null>(settings.swimlaneBy)
  const [collapsedSwimlanes, setCollapsedSwimlanes] = useState<ReadonlySet<string>>(NO_SET)
  const [pendingCells, setPendingCells] = useState<ReadonlySet<string>>(NO_SET)
  const [saveFailed, setSaveFailed] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const [draggingCardId, setDraggingCardId] = useState<string | null>(null)
  const [dragOverColumn, setDragOverColumn] = useState<string | null>(null)
  const [dragOverMember, setDragOverMember] = useState<string | null>(null)

  const [scrollLeft, setScrollLeft] = useState(0)
  const [viewportWidth, setViewportWidth] = useState(0)
  const [columnScrollTops, setColumnScrollTops] = useState<ReadonlyMap<string, number>>(new Map())
  const [canvasRef, setCanvasRef] = useState<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    if (canvasRef === null) return undefined
    const measure = (): void => { setViewportWidth(canvasRef.clientWidth) }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(canvasRef)
    return () => { observer.disconnect() }
  }, [canvasRef])

  const board = useMemo(() => buildBoard({
    rows,
    properties,
    values,
    members: normalizedMembers,
    columnBy,
    swimlaneBy,
    collapsedSwimlanes,
    wipLimits: settings.wipLimits,
    filter: settings.filter,
  }), [rows, properties, values, normalizedMembers, columnBy, swimlaneBy, collapsedSwimlanes, settings])

  const valueIndex = useMemo(() => indexValues(values), [values])

  const columnLabel = (col: BoardColumn): string => {
    if (col.key === '') return t('board.noValue')
    const statusKey = STATUS_LABELS[col.key]
    if (col.isSystem && statusKey !== undefined) return t(statusKey)
    return col.name
  }

  const toggleSwimlane = (key: string): void => {
    setCollapsedSwimlanes((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  const changeCell = async (
    save: BoardCellSaver,
    pageId: string,
    propertyId: string,
    text: string,
    expectedText: string | null,
    onSuccessNotice?: string,
  ): Promise<void> => {
    const key = cellKey(pageId, propertyId)
    setPendingCells(current => new Set(current).add(key))
    setSaveFailed(false)
    try {
      const ok = await save(pageId, propertyId, text, expectedText)
      if (!ok) {
        setSaveFailed(true)
      } else if (onSuccessNotice !== undefined) {
        setNotice(onSuccessNotice)
      }
    } catch {
      setSaveFailed(true)
    } finally {
      setPendingCells((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      })
    }
  }

  const onCardDragStart = (event: DragEvent<HTMLDivElement>, cardId: string): void => {
    event.dataTransfer.setData('text/plain', cardId)
    event.dataTransfer.setData('application/x-orsus-card', cardId)
    event.dataTransfer.effectAllowed = 'move'
    setDraggingCardId(cardId)
  }

  const onCardDragEnd = (): void => {
    setDraggingCardId(null)
    setDragOverColumn(null)
    setDragOverMember(null)
  }

  const onColumnDrop = (event: DragEvent<HTMLDivElement>, targetColKey: string): void => {
    event.preventDefault()
    setDragOverColumn(null)
    const cardId = event.dataTransfer.getData('application/x-orsus-card') || event.dataTransfer.getData('text/plain')
    if (!cardId || onCell === undefined) return
    if (!isEditableColumnProperty(columnBy, properties)) return

    const prev = valueIndex.get(cellKey(cardId, columnBy)) ?? null
    if (targetColKey !== (prev ?? '')) {
      void changeCell(onCell, cardId, columnBy, targetColKey, prev)
    }
  }

  const onMemberDrop = (event: DragEvent<HTMLButtonElement>, member: BoardMemberOption): void => {
    event.preventDefault()
    setDragOverMember(null)
    const cardId = event.dataTransfer.getData('application/x-orsus-card') || event.dataTransfer.getData('text/plain')
    if (!cardId || onCell === undefined) return

    const memberProp = properties.find(p => p.type === 'member')
    const personProp = properties.find(p => p.type === 'person')

    let targetPropId: string = databaseSystemFields.assignee
    let text = ''
    let prev: string | null = null

    if (memberProp !== undefined) {
      targetPropId = memberProp.id
      text = formatMemberValue([member.ref])
      prev = valueIndex.get(cellKey(cardId, memberProp.id)) ?? null
    } else if (personProp !== undefined) {
      targetPropId = personProp.id
      text = member.ref.kind === 'human' ? member.ref.principal : member.ref.resident
      prev = valueIndex.get(cellKey(cardId, personProp.id)) ?? null
    } else {
      text = member.ref.kind === 'agent' ? member.ref.resident : member.ref.principal
      const row = rows.find(r => r.id === cardId)
      prev = row?.assigneeAgentId ?? null
    }

    const successNotice = member.ref.kind === 'agent' ? t('board.executionNotice') : t('board.assignSuccess', { name: member.name })
    void changeCell(onCell, cardId, targetPropId, text, prev, successNotice)
  }

  // Virtualized column windowing
  const colWindow = boardColumnWindow(board.columns.length, scrollLeft, viewportWidth)
  const leftColSpacer = colWindow.start * BOARD_COLUMN_WIDTH
  const rightColSpacer = Math.max(0, (board.columns.length - colWindow.end) * BOARD_COLUMN_WIDTH)

  const columnOptions = [
    { id: databaseSystemFields.status, name: t('board.system.status') },
    ...properties.filter(p => p.type === 'status' || p.type === 'select'),
  ]

  const swimlaneOptions = [
    { id: '', name: t('board.swimlaneNone') },
    { id: databaseSystemFields.assignee, name: t('board.system.assignee') },
    ...properties.filter(p => p.type === 'member' || p.type === 'person' || p.type === 'select' || p.type === 'status'),
  ]

  return (
    <section className={css.board} aria-label={t('board.label')}>
      <div className={css.toolbar}>
        <div className={css.controls}>
          <div className={css.field}>
            <span>{t('board.columnBy')}</span>
            <Select
              ariaLabel={t('board.columnBy')}
              placeholder={t('board.columnBy')}
              value={columnBy}
              options={columnOptions.map(opt => ({ id: opt.id, label: opt.name }))}
              onChange={setColumnBy}
            />
          </div>

          <div className={css.field}>
            <span>{t('board.swimlaneBy')}</span>
            <Select
              ariaLabel={t('board.swimlaneBy')}
              placeholder={t('board.swimlaneNone')}
              value={swimlaneBy ?? NONE}
              options={swimlaneOptions.map(opt => ({ id: opt.id === '' ? NONE : opt.id, label: opt.name }))}
              onChange={(id) => { setSwimlaneBy(id === NONE ? null : id) }}
            />
          </div>
        </div>

        {normalizedMembers.length > 0 && (
          <div className={css.assignShelf} role="region" aria-label={t('board.assignShelf')}>
            <span className={css.shelfLabel}>{t('board.dragCardToAssign')}</span>
            <ul className={css.memberList}>
              {normalizedMembers.map((member) => {
                const key = memberRefKey(member.ref)
                const isOver = dragOverMember === key
                return (
                  <li key={key}>
                    <Button
                      size="sm"
                      className={css.memberTarget}
                      data-drag-over={isOver}
                      aria-label={t('board.assignSuccess', { name: member.name })}
                      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }}
                      onDragEnter={() => { setDragOverMember(key) }}
                      onDragLeave={() => { setDragOverMember(null) }}
                      onDrop={(e) => { onMemberDrop(e, member) }}
                    >
                      <MemberAvatar
                        kind={member.ref.kind}
                        name={member.name}
                        {...(member.ref.kind === 'agent' ? { agentId: member.ref.resident } : { agentId: member.ref.principal })}
                      />
                      <span className={css.memberName}>{member.name}</span>
                    </Button>
                  </li>
                )
              })}
            </ul>
          </div>
        )}
      </div>

      {saveFailed && (
        <div className={css.notice} role="alert">
          <span>{t('board.saveFailed')}</span>
          <Button size="xs" onClick={() => { setSaveFailed(false) }}>
            {t('board.saveDismiss')}
          </Button>
        </div>
      )}

      {notice !== null && (
        <div className={css.notice} role="status">
          <span>{notice}</span>
          <Button size="xs" onClick={() => { setNotice(null) }}>
            {t('board.saveDismiss')}
          </Button>
        </div>
      )}

      {board.total === 0 ? (
        <div role="status">
          <EmptyState compact illustration="tasks" title={t('board.emptyTitle')} body={t('board.empty')} />
        </div>
      ) : (
        <div
          ref={setCanvasRef}
          className={css.canvas}
          onScroll={(e) => { setScrollLeft(e.currentTarget.scrollLeft) }}
        >
          {board.swimlanes.map((swimlane) => {
            const isCollapsible = swimlaneBy !== null
            return (
              <div key={swimlane.key} className={css.swimlane}>
                {isCollapsible && (
                  <div className={css.swimlaneHeader}>
                    <Button
                      size="sm"
                      className={css.swimlaneToggle}
                      onClick={() => { toggleSwimlane(swimlane.key) }}
                      aria-expanded={!swimlane.collapsed}
                    >
                      <span className={css.chevron} data-open={!swimlane.collapsed} />
                      <span>{swimlane.name || (swimlane.key === UNASSIGNED_MEMBER_KEY ? t('board.unassigned') : t('board.noValue'))}</span>
                      <span className={css.swimlaneCount}>
                        {t('board.swimlaneToggle', {
                          name: swimlane.name || t('board.unassigned'),
                          count: String(swimlane.count),
                        })}
                      </span>
                    </Button>
                  </div>
                )}

                {!swimlane.collapsed && (
                  <div className={css.columnsRow}>
                    {leftColSpacer > 0 && <div style={{ width: leftColSpacer, flex: 'none' }} />}
                    {swimlane.columns.slice(colWindow.start, colWindow.end).map((swimCol) => {
                      const { column: col, cards, totalCount: totalInCol, isOverflow, limit } = swimCol

                      const colScrollKey = `${swimlane.key}:${col.key}`
                      const colScrollTop = columnScrollTops.get(colScrollKey) ?? 0
                      const cardWin = boardCardWindow(cards.length, colScrollTop, 400)
                      const visibleCards = cards.slice(cardWin.start, cardWin.end)

                      const isColDragOver = dragOverColumn === colScrollKey

                      return (
                        <div
                          key={col.key}
                          className={css.column}
                          data-column-key={col.key}
                        >
                          <div
                            className={css.columnHeader}
                            data-column-header="true"
                            data-overflow={isOverflow}
                          >
                            <span className={css.columnTitle}>
                              {columnLabel(col)}
                            </span>
                            <div className={css.columnMeta}>
                              <span className={css.wipBadge} aria-label={t('board.columnCount', { name: col.name, count: String(totalInCol) })}>
                                {limit !== undefined
                                  ? t('board.wipIndicator', { count: String(totalInCol), limit: String(limit) })
                                  : totalInCol}
                              </span>
                              {isOverflow && (
                                <span className={css.wipOverflow} role="alert" title={t('board.wipOverflow', { limit: String(limit) })}>
                                  !
                                </span>
                              )}
                            </div>
                          </div>

                          <div
                            className={css.cardList}
                            data-card-list="true"
                            data-drag-over={isColDragOver}
                            onScroll={(e) => {
                              const next = new Map(columnScrollTops)
                              next.set(colScrollKey, e.currentTarget.scrollTop)
                              setColumnScrollTops(next)
                            }}
                            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }}
                            onDragEnter={() => { setDragOverColumn(colScrollKey) }}
                            onDragLeave={() => { setDragOverColumn(null) }}
                            onDrop={(e) => { onColumnDrop(e, col.key) }}
                          >
                            {cardWin.topPadding > 0 && <div style={{ height: cardWin.topPadding }} />}
                            {visibleCards.map(card => (
                              <CardItem
                                key={card.row.id}
                                card={card}
                                isDragging={draggingCardId === card.row.id}
                                isPending={pendingCells.has(cellKey(card.row.id, columnBy))}
                                canDrag={onCell !== undefined}
                                onOpen={onOpen}
                                onDragStart={onCardDragStart}
                                onDragEnd={onCardDragEnd}
                                t={t}
                              />
                            ))}
                            {cardWin.bottomPadding > 0 && <div style={{ height: cardWin.bottomPadding }} />}
                          </div>
                        </div>
                      )
                    })}
                    {rightColSpacer > 0 && <div style={{ width: rightColSpacer, flex: 'none' }} />}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

interface CardItemProps {
  readonly card: BoardCard
  readonly isDragging: boolean
  readonly isPending: boolean
  readonly canDrag: boolean
  readonly onOpen: (pageId: string) => void
  readonly onDragStart: (event: DragEvent<HTMLDivElement>, cardId: string) => void
  readonly onDragEnd: () => void
  readonly t: Translate
}

function CardItem({
  card, isDragging, isPending, canDrag, onOpen, onDragStart, onDragEnd, t,
}: CardItemProps): ReactNode {
  const { row, isAgentAssigned, assignedMember } = card
  const title = row.title || t('board.untitled')

  return (
    <div
      role="article"
      className={css.card}
      draggable={canDrag}
      data-dragging={isDragging}
      data-pending={isPending}
      onDragStart={(e) => { onDragStart(e, row.id) }}
      onDragEnd={onDragEnd}
    >
      <button
        type="button"
        className={css.cardTitle}
        onClick={() => { onOpen(row.id) }}
      >
        {title}
      </button>

      <div className={css.cardFooter}>
        {row.status !== null && (
          <Tag tone={STATUS_TONES[row.status] ?? 'neutral'}>{statusLabel(t, row.status)}</Tag>
        )}

        {assignedMember !== null && (
          <MemberAvatar
            kind={assignedMember.kind}
            name={assignedMember.kind === 'human' ? assignedMember.principal : assignedMember.resident}
            agentId={assignedMember.kind === 'human' ? assignedMember.principal : assignedMember.resident}
          />
        )}

        {isAgentAssigned && (
          <span className={css.confirmation}>
            {t('board.awaitingConfirmation')}
          </span>
        )}
      </div>
    </div>
  )
}
