/** Database views share persisted properties, filters, and row editing. */
import { appLocale } from './format-locale.ts'
import type { RunRefusalKey } from './assignees.ts'
import { DiagramPreview } from './SpaceDiagram.tsx'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  Button,
  Input,
  Menu,
  Modal,
  SegmentedControl,
  Tooltip,
  IconDatabaseOutlineRegular,
  IconFlatListOutlineRegular,
  IconChecklistOutlineRegular,
  IconClockOutlineRegular,
  IconDataOutlineRegular,
  IconDeliverDocRegular,
  IconPlusOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconLinkOutlineRegular,
  IconRightUpOutlineRegular,
  IconUserOutlineRegular,
  IconCheckOutlineRegular,
  IconEllipsisOutlineRegular,
  IconEditOutlineRegular,
  IconTrashOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconPlayOutlineRegular,
  IconPlanOutlineRegular,
  IconGaugeOutlineRegular,
  IconQueueOutlineRegular,
  IconCordisPluginOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { AgentRecord, PageRecord, SpaceSnapshot } from '@moonweaveai/dsh-api-space-controller/types'
import { evaluate } from 'mathjs'
import { databaseSystemFields, databasePropertyTypes, isLegacyViewKind, STANDARD_TASK_PROPERTY_IDS } from '@moonweaveai/dsh-space/types'
import type { SpaceKey } from './locales.ts'
import css from './SpaceDatabaseView.module.css'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import { SpacePageTitle } from './SpacePageTitle.tsx'
import { SpaceIconPicker, SpaceIconValue } from './SpaceIconPicker.tsx'
import type { SpaceTitleDraft, SpaceScreen } from './store.ts'
type Kind = 'table' | 'board' | 'calendar' | 'list' | 'gallery' | 'timeline' | 'chart' | 'dashboard'
type CreateViewKind = Kind | 'form' | 'activity'
type PropertyType = SpaceSnapshot['databases'][number]['properties'][number]['type']
type Property = {
  icon?: string | null | undefined
  id: string
  name: string
  type: string
}
type Row = PageRecord & {
  id: string
}
type Value = {
  pageId: string
  propertyId: string
  text: string
}
type Filter = {
  titleName?: string | null
  titleIcon?: string | null
  showAssignee?: boolean
  chartType?: 'bar' | 'line' | 'donut'
  chartPropertyId?: string | null
  filterPropertyId: string | null
  filterEquals: string | null
  sortPropertyId: string | null
  sortDirection?: 'asc' | 'desc' | undefined
  groupPropertyId: string | null
}
type View = Filter & {
  id: string
  databasePageId: string
  name: string
  kind: Kind
}
type Member = { id: string; name: string }
type Option = { id: string; label: string }
type ButtonConfiguration = {
  readonly onConfigureButton?: (pageId: string, propertyId: string, agentId: string) => Promise<boolean>
  readonly buttonAgents?: readonly Member[] | undefined
  readonly triggers?: readonly { propertyId: string; agentId: string }[]
}
type Translate = (key: SpaceKey, values?: Record<string, string | number>) => string
type AssignmentAgent = Member & {
  readonly avatar: AgentRecord['avatar']
  /** False for an agent that can hold a record and cannot execute it. */
  readonly runRefusal?: RunRefusalKey
}
type Assignment = {
  readonly agents: readonly AssignmentAgent[]
  /** Agents that accept no new assignment, listed only on a record they still hold. */
  readonly former?: readonly AssignmentAgent[]
  readonly avatars: Readonly<Record<string, string>>
  readonly onAssign: (pageId: string, agentId: string | null) => Promise<void>
  readonly onExecute: (pageId: string) => Promise<boolean>
}
/** Saved view of any kind; a kind this component cannot draw, or one with a registered renderer, goes to `renderView`. */
type ViewSummary = Omit<View, 'kind'> & { kind: string }
/** Shared persisted-database or explicit record-query presentation and authorized row operations. */
export type DatabaseProps<V extends ViewSummary = ViewSummary> = ButtonConfiguration & {
  readonly schemaRevision: number
  readonly onSaveProperty?: (input: {
    propertyId?: string
    name: string
    type: PropertyType
    icon?: string | null
    expectedRevision: number
  }) => Promise<boolean>
  readonly onRemoveProperty?: (propertyId: string, expectedRevision: number) => Promise<boolean>
  readonly assignment?: Assignment | undefined
  readonly cellDrafts?: SpaceScreen['cellDrafts'] | undefined
  readonly queryRows?: readonly Row[] | undefined
  readonly rowPaths?: Readonly<Record<string, string>> | undefined
  /** Bound a query collection after applying its search and filters. */
  readonly rowLimit?: number | undefined

  readonly pages: readonly Row[]
  readonly members: readonly Member[]
  readonly databaseId: string
  readonly values: readonly Value[]
  readonly properties: readonly Property[]
  readonly dependencies: readonly {
    fromTaskPageId: string
    toTaskPageId: string
  }[]
  /** Saved views of every kind, in tab order. */
  readonly views: readonly V[]
  /** View kinds with a registered renderer, including kinds this page can draw itself. */
  readonly viewRendererKinds?: readonly string[] | undefined
  /** Draw the selected view in place of the toolbar and rows when its kind is outside `LEGACY_VIEW_KINDS` or has a registered renderer. */
  readonly renderView?: ((view: V) => ReactNode) | undefined
  readonly selectedViewId: string | null
  readonly onSelectView: (id: string | null) => void
  readonly onCreateView?: (view: { name: string; kind: CreateViewKind }) => Promise<boolean>
  readonly onProperties?: () => void
  /** Document databases use the row name as the default sort field and place view deletion by the toolbar. */
  readonly detailControls?: boolean
  readonly onDeleteView?: (id: string) => Promise<boolean>
  readonly onAddRow: () => void
  readonly onCell: (
    pageId: string,
    propertyId: string,
    text: string,
    expectedText: string | null,
  ) => Promise<boolean>
  readonly onDiscardCell?: ((pageId: string, propertyId: string) => void) | undefined
  readonly onCellDraft?: ((pageId: string, propertyId: string, text: string, expectedText: string | null) => void) | undefined
  readonly onButton: (pageId: string, propertyId: string) => void
  readonly onOpen: (id: string) => void
  /** Inspect a row in its collection while leaving related-page navigation intact. */
  readonly onInspectRow?: ((id: string) => void) | undefined
  /** Open a row centered; used by the gallery and calendar views instead of the side peek. */
  readonly onInspectCenter?: ((id: string) => void) | undefined
  readonly onTrashRow?: ((id: string) => Promise<unknown>) | undefined
  readonly canTrashRow?: ((id: string) => boolean) | undefined
  readonly onRename: (pageId: string, title: string, expectedTitle: string) => Promise<boolean>
  readonly titleDrafts: Readonly<Record<string, SpaceTitleDraft>>
  readonly onTitleDraft: (pageId: string, title: string, expectedTitle: string) => void
  readonly onDiscardTitleDraft: (pageId: string) => void
  readonly onView?: (patch: Filter) => void
  readonly t: Translate
}
const KINDS: readonly Kind[] = [
  'table',
  'board',
  'list',
  'gallery',
  'calendar',
  'timeline',
  'chart',
  'dashboard',
]
const DAY_MS = 86_400_000
const timelineDateFormat = (): Intl.DateTimeFormat => new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric', timeZone: 'UTC' })
const CHART_TYPES = ['bar', 'line', 'donut'] as const
const EMPTY_FILTER: Filter = {
  filterPropertyId: null,
  filterEquals: null,
  sortPropertyId: null,
  groupPropertyId: null,
}
/**
 * Render saved views and editable rows using authoritative values from the workspace model.
 * @param props - database data, localization, and mutation callbacks.
 * @returns a database workspace with one toolbar and a selected view.
 */
export function SpaceDatabaseView<V extends ViewSummary = ViewSummary>(props: DatabaseProps<V>) {
  const {
    t,
    views,
    selectedViewId,
    databaseId,
    onSelectView,
    onCreateView,
    properties,
    onView: commitView,
  } = props
  const savedViews = props.queryRows === undefined ? views.filter(view => view.databasePageId === databaseId) : []
  const selected = savedViews.find(view => view.id === selectedViewId) ?? savedViews[0]
  const selectedRouted = selected !== undefined
    && (selected.kind === 'form' || !isLegacyViewKind(selected.kind) || props.viewRendererKinds?.includes(selected.kind) === true)
    ? selected
    : undefined
  const onView = (patch: Filter) => {
    if (props.queryRows !== undefined) { setQueryFilter(patch); return }
    if (selected !== undefined) onSelectView(selected.id)
    commitView?.(patch)
  }
  const [menu, setMenu] = useState<'add' | 'filter' | 'sort' | 'group' | 'columns' | null>(null)
  const [newName, setNewName] = useState('')
  const [newKind, setNewKind] = useState<CreateViewKind>('table')
  const createKinds: readonly CreateViewKind[] = [
    ...KINDS,
    ...(['form', 'activity'] as const).filter(value => props.viewRendererKinds?.includes(value) === true),
  ]
  const [creatingView, setCreatingView] = useState(false)
  const [removing, setRemoving] = useState<{ id: string; name: string }>()
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeFailed, setRemoveFailed] = useState(false)
  const [search, setSearch] = useState('')
  const filterButton = useRef<HTMLButtonElement>(null)
  const sortDirectionId = useId()
  const [queryKind, setQueryKind] = useState<Kind>('table')
  const [queryFilter, setQueryFilter] = useState<Filter>({ ...EMPTY_FILTER, showAssignee: true })
  const kind: Kind = props.queryRows === undefined
    ? KINDS.find(value => value === selected?.kind) ?? 'table'
    : queryKind
  const filter = props.queryRows === undefined ? selected ?? EMPTY_FILTER : queryFilter
  let rows = props.queryRows === undefined
    ? props.pages.filter(page => page.parentId === databaseId && page.lifecycle === 'active')
    : [...props.queryRows]
  if (search.trim() !== '')
    rows = rows.filter(row => row.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  const filterProperty = properties.find(property => property.id === filter.filterPropertyId)
  if (systemValue(rows[0], filter.filterPropertyId) !== undefined && filter.filterEquals !== null) {
    rows = rows.filter(row => systemValue(row, filter.filterPropertyId) === filter.filterEquals)
  }
  if (filterProperty !== undefined && filter.filterEquals !== null) {
    rows = rows.filter(
      row =>
        cellText(row, filterProperty, props.values, props.pages, properties, props.members) ===
        filter.filterEquals,
    )
  }
  const direction = filter.sortDirection === 'desc' ? -1 : 1
  const sortProperty = properties.find(property => property.id === filter.sortPropertyId)
  if (filter.sortPropertyId === databaseSystemFields.assignee || filter.sortPropertyId === databaseSystemFields.status) {
    const key = (row: Row): string => (filter.sortPropertyId === databaseSystemFields.assignee ? row.assigneeAgentId : row.status) ?? ''
    rows = [...rows].sort((left, right) => direction * key(left).localeCompare(key(right)))
  }
  if (sortProperty !== undefined) {
    rows = [...rows].sort((left, right) => {
      const first = cellText(left, sortProperty, props.values, props.pages, properties, props.members)
      const second = cellText(right, sortProperty, props.values, props.pages, properties, props.members)
      return direction * (sortProperty.type === 'number' || sortProperty.type === 'formula'
        ? Number(first) - Number(second)
        : first.localeCompare(second))
    })
  }
  if (props.detailControls && filter.sortPropertyId === null) {
    rows = [...rows].sort((left, right) => direction * left.title.localeCompare(right.title))
  }
  if (props.rowLimit !== undefined) rows = rows.slice(0, props.rowLimit)
  const bodyProps = { ...props, onView, assignment: filter.showAssignee === true ? props.assignment : undefined, rows, filter }
  const deleteView = props.detailControls && selected !== undefined && props.onDeleteView !== undefined && (
    <Button size="sm" variant="ghost" icon={<IconTrashOutlineRegular size={15} />} onClick={() => {
      setRemoveFailed(false)
      setRemoving({ id: selected.id, name: selected.name })
    }}>{t('space.deleteView')}</Button>
  )
  return (
    <section className={css.database} data-detail={props.detailControls || undefined} aria-label={t('database.title')}>
      <div className={css.topbar}>
        <div className={css.tabs} role="tablist" aria-label={t('view.label')}>
          {props.queryRows === undefined ? null : KINDS.map(value => (
            <button key={value} type="button" role="tab" className={css.tab} aria-selected={queryKind === value}
              onClick={() => { setQueryKind(value) }}><ViewIcon kind={value} />{label(value, t)}</button>
          ))}
          {props.queryRows === undefined && savedViews.length === 0 ? (
            <button
              type="button"
              role="tab"
              aria-selected={selected === undefined}
              className={css.tab}
              onClick={() => {
                onSelectView(null)
              }}
            >
              <ViewIcon kind="table" />
              {t('view.table')}
            </button>
          ) : null}
          {savedViews.map(view => (
            <button
              key={view.id}
              type="button"
              role="tab"
              aria-selected={selected?.id === view.id}
              className={css.tab}
              onClick={() => {
                setMenu(null)
                onSelectView(view.id)
              }}
            >
              <ViewIcon kind={view.kind} />
              <span>{view.name}</span>
            </button>
          ))}
        </div>
        {props.queryRows !== undefined || onCreateView === undefined ? null : <Menu compact dense listClassName={css.popover}
          portal
          open={menu === 'add'}
          onClose={() => {
            setMenu(null)
          }}
          anchor={
            <button
              type="button"
              className={css.iconButton}
              aria-label={t('database.saveView')}
              onClick={() => {
                setMenu(menu === 'add' ? null : 'add')
              }}
            >
              <IconPlusOutlineRegular />
            </button>
          }
        >
          <form
            className={css.menu}
            onSubmit={(event) => {
              event.preventDefault()
              if (creatingView) return
              setCreatingView(true)
              void onCreateView({ name: newName.trim() || label(newKind, t), kind: newKind }).then((saved) => {
                if (saved) { setMenu(null); setNewName('') }
              }).finally(() => { setCreatingView(false) })
            }}
          >
            <Input
              aria-label={t('database.viewName')}
              placeholder={t('database.viewName')}
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value)
              }}
            />
            <div className={css.kinds}>
              {createKinds.map(item => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={newKind === item}
                  onClick={() => {
                    setNewKind(item)
                  }}
                >
                  <ViewIcon kind={item} />
                  {label(item, t)}
                </button>
              ))}
            </div>
            <Button type="submit" size="sm" disabled={creatingView}>
              {t('database.saveView')}
            </Button>
          </form>
        </Menu>}
      </div>
      {selectedRouted !== undefined ? <>
        {deleteView && <div className={css.viewActions}>{deleteView}</div>}
        {props.renderView?.(selectedRouted)}
      </> : <>
        <div className={css.toolbar}>
          <div className={css.tools}>
            {(['filter', 'sort', 'group'] as const).map((control) => {
              const propertyId =
                control === 'filter'
                  ? filter.filterPropertyId
                  : control === 'sort'
                    ? filter.sortPropertyId
                    : filter.groupPropertyId
              const active = propertyId !== null || (control === 'sort' && props.detailControls && filter.sortDirection === 'desc')
              const fieldLabel = control === 'sort' && props.detailControls ? t('space.sortBy') : t(`database.${control}`)
              const unselected = control === 'sort' && props.detailControls ? t('space.sortName') : t('db.none')
              return (
                <Menu compact dense listClassName={css.popover}
                  key={control}
                  portal
                  autoFocus
                  open={menu === control}
                  onClose={() => {
                    setMenu(null)
                  }}
                  anchor={
                    <button
                      type="button"
                      className={css.tool}
                      ref={control === 'filter' ? filterButton : undefined}
                      data-active={active}
                      aria-haspopup="menu"
                      aria-expanded={menu === control}
                      onClick={() => {
                        setMenu(menu === control ? null : control)
                      }}
                    >
                      {control === 'filter' ? <IconSlidersTwoOutlineRegular /> : null}
                      {t(`database.${control}`)}
                      {active ? <span className={css.dot} aria-hidden="true" /> : null}
                    </button>
                  }
                >
                  <div className={css.menu}>
                    <label>
                      {fieldLabel}
                      <SpaceValuePicker label={fieldLabel} value={propertyId ?? ''}
                        locked={false} embedded t={t}
                        options={[{ id: '', label: unselected, icon: <IconSlidersTwoOutlineRegular /> },
                          ...(props.assignment === undefined ? [] : [
                            { id: databaseSystemFields.assignee, label: t('task.assignee'), icon: <IconAgentPresetOutlineRegular /> },
                            { id: databaseSystemFields.status, label: t('database.status'), icon: <IconChecklistOutlineRegular /> },
                          ]),
                          ...properties.map(property => ({ id: property.id, label: property.name,
                            icon: <PropertyIcon type={property.type} /> }))]}
                        onSelect={(value) => {
                          const id = value || null
                          if (propertyId === id) return
                          onView({ ...filter, ...(control === 'filter' ? { filterPropertyId: id, filterEquals: null }
                            : control === 'sort' ? { sortPropertyId: id } : { groupPropertyId: id }) })
                        }} />
                    </label>
                    {control === 'sort' && (props.detailControls || propertyId !== null) && <div className={css.menuField}>
                      <span>{t('space.sortDirection')}</span>
                      <SegmentedControl id={sortDirectionId} label={t('space.sortDirection')} value={filter.sortDirection ?? 'asc'}
                        options={[
                          { value: 'asc', label: t('space.sortAsc') },
                          { value: 'desc', label: t('space.sortDesc') },
                        ]}
                        onChange={(sortDirection) => { onView({ ...filter, sortDirection }) }} />
                    </div>}
                    {control === 'filter' && (propertyId === databaseSystemFields.assignee || propertyId === databaseSystemFields.status)
                      ? <SpaceValuePicker label={t('db.equals')} value={filter.filterEquals ?? ''} locked={false} embedded t={t}
                        options={propertyId === databaseSystemFields.assignee
                          ? [{ id: '', label: t('agent.unassigned'), icon: <IconUserOutlineRegular /> }, ...(props.assignment?.agents ?? []).map(agent =>
                            ({ id: agent.id, label: agent.name, icon: <IconAgentPresetOutlineRegular /> }))]
                          : [{ id: '', label: t('db.none'), icon: <IconChecklistOutlineRegular /> }, ...RECORD_STATUSES.map(status =>
                            ({ id: status, label: t(`status.${status}`), icon: <IconChecklistOutlineRegular /> }))]}
                        onSelect={(value) => { onView({ ...filter, filterEquals: value }) }} />
                      : control === 'filter' && propertyId !== null ? (
                        <label>
                          {t('db.equals')}
                          <Input
                            key={`${selected?.id ?? ''}:${propertyId}:${filter.filterEquals ?? ''}`}
                            aria-label={t('db.equals')}
                            defaultValue={filter.filterEquals ?? ''}
                            onBlur={(event) => {
                              if (event.target.value !== (filter.filterEquals ?? '')) onView({ ...filter, filterEquals: event.target.value })
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                event.preventDefault()
                                filterButton.current?.focus()
                              }
                            }}
                          />
                        </label>
                      ) : null}
                  </div>
                </Menu>
              )
            })}
            {props.assignment === undefined ? null : <label className={css.tool}>
              <input type="checkbox" checked={filter.showAssignee === true}
                onChange={(event) => { onView({ ...filter, showAssignee: event.target.checked }) }} />
              {t('db.showAssignee')}
            </label>}
            {kind !== 'chart' && kind !== 'dashboard' ? null : <>
              <SpaceValuePicker locked={false} label={t('db.chartType')} value={filter.chartType ?? 'bar'} t={t}
                options={CHART_TYPES.map(id => ({ id, label: t(`db.${id}`), icon: <IconDataOutlineRegular /> }))}
                onSelect={(chartType) => { onView({ ...filter, chartType }) }} />
              <SpaceValuePicker locked={false} label={t('db.measure')} value={filter.chartPropertyId ?? ''} t={t}
                options={[{ id: '', label: t('db.count'), icon: <IconDataOutlineRegular /> },
                  ...properties.filter(property => property.type === 'number').map(property => ({ id: property.id, label: property.name, icon: <PropertyIcon type={property.type} /> }))]}
                onSelect={(id) => { onView({ ...filter, chartPropertyId: id === '' ? null : id }) }} />
            </>}
            {props.onProperties === undefined || props.detailControls ? null : <button type="button" className={css.tool} onClick={props.onProperties}>
              {t('page.properties')}
            </button>}
          </div>
          <div className={css.tools}>
            <Input
              className={css.search ?? ''}
              aria-label={t('db.search')}
              placeholder={t('db.search')}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
              }}
            />
            {!props.detailControls && <Button size="sm" onClick={props.onAddRow}>
              <IconPlusOutlineRegular />
              {t('database.row')}
            </Button>}
            {deleteView}
          </div>
        </div>
        {kind === 'dashboard' ? (
          <div className={css.dashboard}>
            <section>
              <h3>{t('view.chart')}</h3>
              <DatabaseBody {...bodyProps} kind="chart" />
            </section>
            <section>
              <h3>{t('view.board')}</h3>
              <DatabaseBody {...bodyProps} kind="board" />
            </section>
            <section className={css.wide}>
              <h3>{t('view.table')}</h3>
              <DatabaseBody {...bodyProps} kind="table" />
            </section>
          </div>
        ) : (
          <DatabaseBody {...bodyProps} kind={kind} />
        )}
        <div className={css.footer}>{t(rows.length === 1 ? 'db.rows.one' : 'db.rows', { count: rows.length })}</div>
      </>}
      {removing !== undefined && <Modal open title={t('space.deleteViewTitle', { name: removing.name })}
        description={t('space.deleteViewHelp')} closeLabel={t('confirm.cancel')}
        onClose={() => { if (!removeBusy) setRemoving(undefined) }}
        footer={<><Button size="sm" variant="ghost" disabled={removeBusy} onClick={() => { setRemoving(undefined) }}>{t('confirm.cancel')}</Button>
          <Button size="sm" variant="outline" disabled={removeBusy} onClick={() => {
            const remove = props.onDeleteView
            if (remove === undefined || removeBusy) return
            setRemoveBusy(true)
            void remove(removing.id).then((saved) => { if (saved) setRemoving(undefined); else setRemoveFailed(true) },
              () => { setRemoveFailed(true) }).finally(() => { setRemoveBusy(false) })
          }}>{t('space.deleteView')}</Button></>}>
        {removeFailed && <p role="alert">{t('space.actionError')}</p>}
      </Modal>}
    </section>
  )
}
function TitleColumn({ filter, t, onView }: { filter: Filter; t: Translate; onView: DatabaseProps['onView'] }) {
  const [draft, setDraft] = useState<{ name: string; icon: string | null } | null>(null)
  const [icons, setIcons] = useState(false)
  return <Menu compact dense portal listClassName={css.popover} open={draft !== null} onClose={() => { setDraft(null) }}
    anchor={<button type="button" className={css.columnButton} onClick={() => {
      setDraft({ name: filter.titleName ?? t('title.placeholder'), icon: filter.titleIcon ?? null }); setIcons(false)
    }}><SpaceIconValue value={filter.titleIcon ?? null} size={16} />{filter.titleName ?? t('title.placeholder')}</button>}>
    {draft === null ? null : <form className={css.columnForm} onSubmit={(event) => {
      event.preventDefault(); onView?.({ ...filter, titleName: draft.name, titleIcon: draft.icon }); setDraft(null)
    }}>
      <Input autoFocus required aria-label={t('db.columnName')} value={draft.name}
        onChange={(event) => { setDraft({ ...draft, name: event.target.value }) }} />
      <Button size="sm" variant="ghost" onClick={() => { setIcons(!icons) }}><SpaceIconValue value={draft.icon} size={16} />{t('page.icon')}</Button>
      {icons ? <SpaceIconPicker value={draft.icon} t={t} onChange={(icon) => { setDraft({ ...draft, icon }); setIcons(false) }} /> : null}
      <Button type="submit" size="sm" disabled={draft.name.trim() === ''}>{t('body.save')}</Button>
    </form>}
  </Menu>
}
function ColumnEditor({ property, revision, onSave, onRemove, onFallback, t }: {
  property: Property | null
  revision: number
  onSave: DatabaseProps['onSaveProperty']
  onRemove?: DatabaseProps['onRemoveProperty']
  onFallback?: (() => void) | undefined
  t: Translate
}) {
  const [draft, setDraft] = useState<{ name: string; type: PropertyType; icon: string | null; revision: number } | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [icons, setIcons] = useState(false)
  const save = async (current: NonNullable<typeof draft>): Promise<void> => {
    if (onSave === undefined) return
    setSaving(true)
    try {
      const accepted = await onSave({ ...(property === null ? {} : { propertyId: property.id }),
        name: current.name, type: current.type, icon: current.icon, expectedRevision: current.revision })
      setFailed(!accepted)
      if (accepted) setDraft(null)
    } finally { setSaving(false) }
  }
  return <Menu compact dense portal listClassName={css.popover} open={draft !== null}
    onClose={() => { if (!saving && !failed) setDraft(null) }}
    anchor={<button type="button" className={property === null ? css.iconButton : css.columnButton}
      aria-label={property === null ? t('page.properties') : t('property.actions', { name: property.name })}
      onClick={() => {
        if (onSave === undefined) { onFallback?.(); return }
        setFailed(false); setIcons(false)
        setDraft({ name: property?.name ?? '', type: databasePropertyTypes.find(type => type === property?.type) ?? 'text',
          icon: property?.icon ?? null, revision })
      }}>
      {property === null ? <IconPlusOutlineRegular /> : <>
        {property.icon == null ? <PropertyIcon type={property.type} /> : <SpaceIconValue value={property.icon} size={16} />}{property.name}
      </>}
    </button>}>
    {draft === null ? null : <form className={css.columnForm} onSubmit={(event) => { event.preventDefault(); void save(draft) }}>
      <Input autoFocus required aria-label={t('db.columnName')} value={draft.name} disabled={saving}
        onChange={(event) => { setDraft({ ...draft, name: event.target.value }) }} />
      <SpaceValuePicker embedded label={t('property.type')} value={draft.type} locked={saving} t={t}
        options={databasePropertyTypes.map(type => ({ id: type, label: t(`property.type.${type}`), icon: <PropertyIcon type={type} /> }))}
        onSelect={(type) => { setDraft({ ...draft, type }) }} />
      <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setIcons(!icons) }}>
        <SpaceIconValue value={draft.icon} size={16} />{t('page.icon')}
      </Button>
      {icons ? <SpaceIconPicker value={draft.icon} t={t} onChange={(icon) => { setDraft({ ...draft, icon }); setIcons(false) }} /> : null}
      {failed ? <p role="alert">{t('editor.saveFailed')}</p> : null}
      <div className={css.tools}><Button size="sm" type="submit" disabled={saving || draft.name.trim() === ''}>{t('body.save')}</Button>
        {property === null || onRemove === undefined ? null : <Button size="sm" variant="ghost" disabled={saving}
          onClick={() => { setSaving(true); void onRemove(property.id, draft.revision).then((accepted) => {
            setFailed(!accepted); if (accepted) setDraft(null)
          }).finally(() => { setSaving(false) }) }}><IconTrashOutlineRegular />{t('property.remove')}</Button>}
      </div>
    </form>}
  </Menu>
}
function DatabaseChart({ series, kind, label, t }: { series: readonly { label: string; value: number }[]; kind: 'bar' | 'line' | 'donut'; label: string; t: Translate }) {
  const valid = kind !== 'donut' || series.every(item => item.value >= 0) && series.some(item => item.value > 0)
  const data = series.map(item => ({ name: item.label, value: item.value }))
  const source = JSON.stringify(kind === 'donut' ? {
    legend: { bottom: 0 }, tooltip: { trigger: 'item' },
    series: [{ type: 'pie', radius: ['45%', '70%'], data, label: { show: false } }],
  } : {
    grid: { left: 44, right: 20, top: 24, bottom: 44, containLabel: true },
    tooltip: { trigger: 'axis' }, xAxis: { type: 'category', data: series.map(item => item.label) },
    yAxis: { type: 'value' }, series: [{ type: kind, data: series.map(item => item.value), smooth: kind === 'line', barMaxWidth: 48 }],
  })
  return <figure className={css.chart} aria-label={label}>
    {valid ? <DiagramPreview format="echarts" source={source} label={label} t={t} /> : <p role="status">{t('db.donutPositive')}</p>}
    <figcaption>{label}</figcaption>
    <table className={css.chartValues}><tbody>{data.map(item => <tr key={item.name}><th scope="row">{item.name}</th><td>{item.value}</td></tr>)}</tbody></table>
  </figure>
}
function DatabaseBody<V extends ViewSummary = ViewSummary>(
  props: DatabaseProps<V> & {
    rows: readonly Row[]
    filter: Filter
    kind: Kind
  },
) {
  const { t, rows, properties, values, pages, members, kind, filter, onOpen, onCell, onButton, onRename, onConfigureButton } = props
  const [month, setMonth] = useState(() => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), 1)
  })
  const cell = (row: Row, property: Property) => (
    <Cell
      key={property.id}
      property={property}
      options={propertyOptions(property, values, pages, members)}
      t={t}
      onOpen={onOpen}
      buttonAgents={props.buttonAgents}
      configuredAgents={props.triggers?.filter(trigger => trigger.propertyId === property.id).map(trigger => trigger.agentId)}
      onConfigure={onConfigureButton === undefined ? undefined : agentId => onConfigureButton(row.id, property.id, agentId)}
      value={cellText(row, property, values, pages, properties, members)}
      onExecute={() => {
        onButton(row.id, property.id)
      }}
      retainedDraft={props.cellDrafts?.[row.id]?.[property.id]}
      rawValue={values.find(value => value.pageId === row.id && value.propertyId === property.id)?.text ?? null}
      onCommit={(text, expectedText) => onCell(row.id, property.id, text, expectedText)}
      onDiscard={() => { props.onDiscardCell?.(row.id, property.id) }}
      onDraft={(text, expectedText) => { props.onCellDraft?.(row.id, property.id, text, expectedText) }}
    />
  )
  const title = (row: Row) => (
    <button
      type="button"
      aria-label={row.title}
      aria-description={props.rowPaths?.[row.id]}
      className={css.rowTitle}
      onClick={() => {
        const inspect = (kind === 'gallery' || kind === 'calendar' ? props.onInspectCenter : undefined) ?? props.onInspectRow ?? onOpen
        inspect(row.id)
      }}
    >
      <IconDeliverDocRegular />
      <span>{row.title}{props.rowPaths?.[row.id] === undefined ? null
        : <small className={css.rowPath}>{props.rowPaths[row.id]}</small>}</span>
    </button>
  )
  const trash = (row: Row) => props.onTrashRow !== undefined && props.canTrashRow?.(row.id) !== false
    ? <DatabaseRowTrash row={row} t={t} onTrash={props.onTrashRow} /> : null
  const status = (row: Row) => row.status === null ? null : <span className={css.recordStatus}>{t('database.status')}: {t(`status.${row.status}`)}</span>
  const assignment = (row: Row) => props.assignment === undefined ? null
    : <RecordAssignment row={row} assignment={props.assignment} t={t} />
  const groupProperty =
    properties.find(property => property.id === filter.groupPropertyId) ??
    (kind === 'board' || kind === 'chart'
      ? properties.find(property => property.type === 'status' || property.type === 'select')
      : undefined)
  const grouped = new Map<string, Row[]>()
  for (const row of rows) {
    const key = filter.groupPropertyId === databaseSystemFields.assignee || filter.groupPropertyId === databaseSystemFields.status
      ? systemLabel(row, filter.groupPropertyId, props.assignment, t)
      : groupProperty === undefined
        ? kind === 'board' && row.status !== null ? t(`status.${row.status}`) : ''
        : cellText(row, groupProperty, values, pages, properties, members)
    const group = grouped.get(key) ?? []
    group.push(row)
    grouped.set(key, group)
  }
  const groups = [...grouped.entries()]
  const empty = (
    <div className={css.empty}>
      <IconDatabaseOutlineRegular size={24} />
      <p>{t('db.empty')}</p>
      <Button size="sm" variant="ghost" onClick={props.onAddRow}>
        <IconPlusOutlineRegular />
        {t('database.row')}
      </Button>
    </div>
  )
  if (kind === 'table')
    return (
      <div className={css.tableScroll}>
        <table className={css.table}>
          <thead>
            <tr>
              <th><TitleColumn filter={filter} t={t} onView={props.onView} /></th>
              {properties.map(property => (
                <th key={property.id} aria-label={property.name}>
                  <ColumnEditor property={property} revision={props.schemaRevision} t={t}
                    onSave={props.onSaveProperty} onRemove={props.onRemoveProperty} />
                </th>
              ))}
              <th><IconChecklistOutlineRegular />{t('database.status')}</th>
              {props.assignment === undefined ? null : <th><IconAgentPresetOutlineRegular />{t('task.assignee')}</th>}
              <th>
                <ColumnEditor property={null} revision={props.schemaRevision} t={t}
                  onSave={props.onSaveProperty} onFallback={props.onProperties} />
              </th>
            </tr>
          </thead>
          <tbody>
            {(filter.groupPropertyId === null ? [['', rows] as const] : groups).map(([key, items]) => (
              <RowGroup
                key={key}
                label={filter.groupPropertyId === null ? null : key || t('database.emptyValue')}
                assignment={props.assignment}
                buttonAgents={props.buttonAgents}
                triggers={props.triggers}
                onConfigureButton={props.onConfigureButton}
                rows={items}
                properties={properties}
                values={values}
                pages={pages}
                members={members}
                t={t}
                onRename={onRename}
                rowPaths={props.rowPaths}
                cellDrafts={props.cellDrafts}
                titleDrafts={props.titleDrafts}
                onTitleDraft={props.onTitleDraft}
                onDiscardTitleDraft={props.onDiscardTitleDraft}
                onOpen={onOpen}
                onInspectRow={props.onInspectRow}
                renderTrash={trash}
                onCell={onCell}
                onDiscardCell={props.onDiscardCell}
                onCellDraft={props.onCellDraft}
                onButton={onButton}
              />
            ))}
            <tr>
              <td colSpan={properties.length + (props.assignment === undefined ? 3 : 4)}>
                <button type="button" className={css.addRow} onClick={props.onAddRow}>
                  <IconPlusOutlineRegular />
                  {t('database.row')}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    )
  if (kind === 'calendar' || kind === 'timeline') {
    const dateColumns = properties.filter(property => property.type === 'date')
    const selectedDate = dateColumns.find(property => property.id === filter.sortPropertyId)
    // The standard Start column schedules only when a view selects it; otherwise the task due date and any custom date column keep their roles.
    const scheduleColumns = dateColumns.filter(property => property.id !== STANDARD_TASK_PROPERTY_IDS.start)
    const dateProperty = selectedDate ?? scheduleColumns[0]
    const endProperty = selectedDate === undefined && kind === 'timeline' ? scheduleColumns[1] : undefined
    const dateSource = dateProperty?.name ?? t('teams.peek.due')
    const source = <p className={css.dateSource}>{dateSource}{endProperty === undefined ? null : <>{' – '}{endProperty.name}</>}</p>
    const dated = rows
      .flatMap((row) => {
        const date =
          dateProperty === undefined ? row.dueAt : cellText(row, dateProperty, values, pages, properties, members)
        if (date == null) return []
        const from = calendarDay(date)
        if (from === undefined) return []
        const end = kind === 'timeline' && endProperty !== undefined
          ? calendarDay(cellText(row, endProperty, values, pages, properties, members))
          : undefined
        return [{ row, day: date.slice(0, 10), start: from, end: Math.max(from, end ?? from) }]
      })
      .sort((left, right) => left.start - right.start)
    if (kind === 'timeline') {
      const first = dated[0]
      return <>
        {source}
        {first === undefined ? <div className={css.empty}>{t('calendar.empty')}</div> :
          <DatabaseTimeline dates={dated} first={first.start} label={t('view.timeline')} renderTitle={row => (
            <>{title(row)}{trash(row)}{status(row)}{assignment(row)}</>
          )} />}
      </>
    }
    const first = new Date(month.getFullYear(), month.getMonth(), 1)
    const start = new Date(first)
    start.setDate(1 - ((first.getDay() + 6) % 7))
    const days = Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start)
      date.setDate(start.getDate() + index)
      return date
    })
    return (
      <section className={css.calendar}>
        {source}
        <div className={css.month}>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('db.previousMonth')}
            onClick={() => {
              setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))
            }}
          >
            ‹
          </Button>
          <span>{month.toLocaleDateString(appLocale(), { year: 'numeric', month: 'long' })}</span>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('db.nextMonth')}
            onClick={() => {
              setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))
            }}
          >
            ›
          </Button>
        </div>
        <div className={css.calendarGrid}>
          {days.slice(0, 7).map(day => (
            <div className={css.weekday} key={day.getDay()}>
              {day.toLocaleDateString(appLocale(), { weekday: 'short' })}
            </div>
          ))}
          {days.map((day) => {
            const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
            return (
              <div key={key} className={css.day} data-outside={day.getMonth() !== month.getMonth()}>
                <time dateTime={key}>{day.getDate()}</time>
                {dated.filter(item => item.day === key).map(({ row }) => (
                  <div key={row.id}>{title(row)}{trash(row)}{status(row)}{assignment(row)}</div>
                ))}
              </div>
            )
          })}
        </div>
        {dated.length === 0 ? <p className={css.hint}>{t('calendar.empty')}</p> : null}
      </section>
    )
  }
  if (rows.length === 0) return empty
  if (kind === 'chart') {
    const measure = properties.find(property => property.id === filter.chartPropertyId && property.type === 'number')
    const series = groups.map(([key, items]) => ({ label: key || t('database.emptyValue'), value: measure === undefined
      ? items.length : items.reduce((sum, row) => {
        const number = Number(values.find(value => value.pageId === row.id && value.propertyId === measure.id)?.text ?? '')
        return sum + (Number.isFinite(number) ? number : 0)
      }, 0) }))
    return <DatabaseChart series={series} kind={filter.chartType ?? 'bar'} label={measure?.name ?? t('db.count')} t={t} />
  }
  if (kind === 'list')
    return (
      <div className={css.list}>
        {groups.map(([key, items]) => (
          <section key={key}>
            {filter.groupPropertyId === null ? null : (
              <h3>
                {key || t('database.emptyValue')} <span>{items.length}</span>
              </h3>
            )}
            {items.map(row => (
              <div key={row.id} className={css.listRow}>
                {title(row)}{trash(row)}
                {status(row)}{assignment(row)}
                <div className={css.listCells}>{properties.map(property => cell(row, property))}</div>
              </div>
            ))}
          </section>
        ))}
      </div>
    )
  return (
    <div className={kind === 'board' ? css.board : css.gallery}>
      {(kind === 'board' ? groups : [['', rows] as const]).map(([key, items]) => (
        <section key={key} className={css.column}>
          {kind === 'board' ? (
            <h3>
              {key || t('database.emptyValue')} <span>{items.length}</span>
            </h3>
          ) : null}
          <div className={kind === 'gallery' ? css.galleryCards : css.cards}>
            {items.map(row => (
              <article key={row.id} className={css.card}>
                {title(row)}{trash(row)}
                {status(row)}{assignment(row)}
                {properties.map(property => (
                  <div key={property.id} className={css.cardProperty}>
                    <span>{property.name}</span>
                    {cell(row, property)}
                  </div>
                ))}
                {props.dependencies
                  .filter(edge => edge.fromTaskPageId === row.id)
                  .flatMap(edge => pages.filter(page => page.id === edge.toTaskPageId).map(target => (
                    <button
                      key={edge.toTaskPageId}
                      type="button"
                      className={css.dependency}
                      onClick={() => {
                        onOpen(target.id)
                      }}
                    >
                      {t('db.dependsOn', { title: target.title })}
                    </button>
                  )))}
              </article>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
function calendarDay(text: string): number | undefined {
  const day = text.slice(0, 10)
  const milliseconds = Date.parse(day)
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().slice(0, 10) !== day) return undefined
  return milliseconds / DAY_MS
}

function timelineDate(day: number) {
  const milliseconds = day * DAY_MS
  return <time dateTime={new Date(milliseconds).toISOString().slice(0, 10)}>{timelineDateFormat().format(milliseconds)}</time>
}

function DatabaseTimeline({ dates, first, label, renderTitle }: {
  readonly dates: readonly { readonly row: Row; readonly start: number; readonly end: number }[]
  readonly first: number
  readonly label: string
  readonly renderTitle: (row: Row) => ReactNode
}) {
  const last = dates.reduce((latest, item) => Math.max(latest, item.end), first)
  const count = last - first + 1
  const local = new Date()
  const today = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate()) / DAY_MS
  const now = today >= first && today <= last ? (today - first + 0.5) / count * 100 : undefined
  return <section className={css.timeline} aria-label={label}>
    <div className={css.timelineAxis} aria-hidden="true">
      {timelineDate(first)}
      {last === first ? null : timelineDate(last)}
    </div>
    <ol>
      {dates.map(({ row, start, end }) => (
        <li key={row.id}>
          <div className={css.timelineTitle}>{renderTitle(row)}</div>
          <div className={css.timelineTrack} aria-hidden="true">
            {now === undefined ? null : <span className={css.timelineToday} style={{ insetInlineStart: `${now}%` }} />}
            <span className={css.timelineRange} data-past={end < today} data-point={start === end}
              style={{ insetInlineStart: `${(start - first) / count * 100}%`, width: `${(end - start + 1) / count * 100}%` }} />
          </div>
          <div className={css.timelineDates}>
            {timelineDate(start)}
            {end === start ? null : <>{' – '}{timelineDate(end)}</>}
          </div>
        </li>
      ))}
    </ol>
  </section>
}

function DatabaseRowTrash({ row, t, onTrash }: {
  row: Row
  t: Translate
  onTrash: (id: string) => Promise<unknown>
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const label = t('space.trashRow', { name: row.title })
  return <>
    <Tooltip label={label}><Button size="sm" aria-label={label} className={css.iconButton}
      onClick={() => { setFailed(false); setOpen(true) }}><IconTrashOutlineRegular size={14} /></Button></Tooltip>
    {open && <Modal open title={label} closeLabel={t('confirm.cancel')} onClose={() => { if (!busy) setOpen(false) }}
      footer={<><Button disabled={busy} onClick={() => { setOpen(false) }}>{t('confirm.cancel')}</Button>
        <Button disabled={busy} variant="primary" onClick={() => {
          setBusy(true)
          setFailed(false)
          void onTrash(row.id).then(() => { setOpen(false) }, () => { setFailed(true) })
            .finally(() => { setBusy(false) })
        }}>{t('trash')}</Button></>}>
      {failed && <p role="alert">{t('space.actionError')}</p>}
    </Modal>}
  </>
}

function RowGroup({
  assignment,
  buttonAgents,
  triggers,
  onConfigureButton,
  label: groupLabel,
  rows,
  properties,
  values,
  pages,
  onOpen,
  onInspectRow,
  renderTrash,
  onCell,
  onDiscardCell,
  onCellDraft,
  onButton,
  onRename,
  rowPaths,
  titleDrafts,
  cellDrafts,
  onTitleDraft,
  onDiscardTitleDraft,
  members,
  t,
}: {
  assignment?: Assignment | undefined
  onConfigureButton?: ButtonConfiguration['onConfigureButton']
  buttonAgents?: ButtonConfiguration['buttonAgents']
  triggers?: ButtonConfiguration['triggers']
  label: string | null
  rows: readonly Row[]
  properties: readonly Property[]
  values: readonly Value[]
  pages: readonly Row[]
  onOpen: DatabaseProps['onOpen']
  onInspectRow?: DatabaseProps['onInspectRow']
  renderTrash: (row: Row) => ReactNode
  onCell: DatabaseProps['onCell']
  onDiscardCell?: DatabaseProps['onDiscardCell']
  onCellDraft?: DatabaseProps['onCellDraft']
  onButton: DatabaseProps['onButton']
  onRename: DatabaseProps['onRename']
  rowPaths?: DatabaseProps['rowPaths']
  cellDrafts?: DatabaseProps['cellDrafts']
  titleDrafts: DatabaseProps['titleDrafts']
  onTitleDraft: DatabaseProps['onTitleDraft']
  onDiscardTitleDraft: DatabaseProps['onDiscardTitleDraft']
  members: readonly Member[]
  t: Translate
}) {
  return (
    <>
      {groupLabel === null ? null : (
        <tr className={css.groupRow}>
          <td colSpan={properties.length + (assignment === undefined ? 3 : 4)}>{groupLabel}</td>
        </tr>
      )}
      {rows.map(row => (
        <tr key={row.id}>
          <td>
            <div className={css.titleCell}>
              <IconDeliverDocRegular />
              <SpacePageTitle row title={row.title} draft={titleDrafts[row.id]} t={t}
                label={t('db.renameRow', { title: row.title })}
                onDraft={(title, expected) =>{  onTitleDraft(row.id, title, expected) }}
                onSave={(title, expected) => onRename(row.id, title, expected)}
                onDiscard={() => { onDiscardTitleDraft(row.id) }} />
              <button
                type="button"
                aria-label={row.title}
                title={t('nav.open')}
                onClick={() => {
                  const inspect = onInspectRow ?? onOpen
                  inspect(row.id)
                }}
              >
                <IconRightUpOutlineRegular />
              </button>
            </div>
            {rowPaths?.[row.id] === undefined ? null : <small className={css.rowPath}>{rowPaths[row.id]}</small>}
          </td>
          {properties.map(property => (
            <td key={property.id}>
              <Cell
                onOpen={onOpen}
                buttonAgents={buttonAgents}
                configuredAgents={triggers?.filter(trigger => trigger.propertyId === property.id).map(trigger => trigger.agentId)}
                onConfigure={onConfigureButton === undefined ? undefined : agentId => onConfigureButton(row.id, property.id, agentId)}
                property={property}
                options={propertyOptions(property, values, pages, members)}
                t={t}
                value={cellText(row, property, values, pages, properties, members)}
                onExecute={() => {
                  onButton(row.id, property.id)
                }}
                retainedDraft={cellDrafts?.[row.id]?.[property.id]}
                rawValue={
                  values.find(value => value.pageId === row.id && value.propertyId === property.id)?.text ?? null
                }
                onCommit={(text, expectedText) => onCell(row.id, property.id, text, expectedText)}
                onDiscard={() => { onDiscardCell?.(row.id, property.id) }}
                onDraft={(text, expectedText) => { onCellDraft?.(row.id, property.id, text, expectedText) }}
              />
            </td>
          ))}
          <td><span className={css.recordStatus}>{row.status === null ? t('database.emptyValue') : t(`status.${row.status}`)}</span></td>
          {assignment === undefined ? null : <td><RecordAssignment row={row} assignment={assignment} t={t} /></td>}
          <td>{renderTrash(row)}</td>
        </tr>
      ))}
    </>
  )
}
function RecordAssignment({ row, assignment, t }: { row: Row; assignment: Assignment; t: Translate }) {
  const [saving, setSaving] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const former = assignment.former?.find(agent => agent.id === row.assigneeAgentId)
  const choices = former === undefined ? assignment.agents : [...assignment.agents, former]
  const runRefusal = choices.find(agent => agent.id === row.assigneeAgentId)?.runRefusal
  const runLabel = t(runRefusal ?? 'record.execute')
  return <div className={css.assignment}>
    <SpaceValuePicker label={t('task.assignee')} value={row.assigneeAgentId ?? ''} locked={saving} t={t}
      options={[{ id: '', label: t('agent.unassigned'), icon: <IconAgentPresetOutlineRegular /> },
        ...choices.map(agent => ({ id: agent.id, label: agent.name, icon: <span className={css.assigneeAvatar} aria-hidden="true">
          {agent.avatar.kind === 'emoji' ? <SpaceIconValue value={agent.avatar.value} size={16} /> : agent.avatar.kind === 'image' && assignment.avatars[agent.avatar.blobId] !== undefined
            ? <img src={assignment.avatars[agent.avatar.blobId]} alt="" /> : agent.name.slice(0, 1)}
        </span> }))]}
      onSelect={(id) => {
        setSaving(true)
        void assignment.onAssign(row.id, id === '' ? null : id).finally(() => { setSaving(false) })
      }} />
    <Tooltip label={runLabel}><button type="button" className={css.iconButton} aria-label={runLabel}
      disabled={saving || row.assigneeAgentId === null || runRefusal !== undefined} onClick={() => {
        void assignment.onExecute(row.id).then((accepted) => { setBlocked(!accepted) })
      }}>
      <IconPlayOutlineRegular size={15} />
    </button></Tooltip>
    {blocked ? <span role="status" className={css.assignmentBlocked}>{t('record.unsaved')}</span> : null}
  </div>
}

function Cell({
  onDiscard,
  property,
  value,
  rawValue,
  retainedDraft,
  onDraft,
  onCommit,
  onExecute,
  options,
  onOpen,
  onConfigure,
  buttonAgents = [],
  configuredAgents = [],
  t,
}: {
  property: Property
  value: string
  rawValue: string | null
  retainedDraft?: { readonly text: string; readonly expectedText: string | null } | undefined
  /** Keeps typed text outside this editor, which an access recheck can remove. */
  onDraft?: ((text: string, expectedText: string | null) => void) | undefined
  onCommit: (text: string, expectedText: string | null) => boolean | Promise<boolean>
  onDiscard?: (() => void) | undefined
  onExecute?: () => void
  onOpen?: (id: string) => void
  onConfigure?: ((agentId: string) => Promise<boolean>) | undefined
  buttonAgents?: readonly Member[] | undefined
  configuredAgents?: readonly string[] | undefined
  options: readonly Option[]
  t: Translate
}) {
  const [draft, setDraft] = useState<{
    text: string
    base: string | null
    status: 'editing' | 'saving' | 'error'
    /** Copied from a retained draft this editor has not changed; released with it. */
    copied?: true
  } | null>(() => retainedDraft === undefined ? null
    : { text: retainedDraft.text, base: retainedDraft.expectedText, status: 'error', copied: true })
  const current = useRef(draft)
  const retain = (next: typeof draft): void => {
    current.current = next
    setDraft(next)
  }
  useEffect(() => {
    if (current.current !== null && current.current.copied !== true) return
    const recovered = retainedDraft === undefined ? null
      : { text: retainedDraft.text, base: retainedDraft.expectedText, status: 'error' as const, copied: true as const }
    current.current = recovered
    setDraft(recovered)
  }, [retainedDraft])
  const begin = (): void => {
    if (current.current === null) retain({ text: rawValue ?? '', base: rawValue, status: 'editing' })
  }
  const save = (text: string): void => {
    const original = current.current
    if (original?.status === 'saving') return
    const base = original === null ? rawValue : original.base
    if (text === (base ?? '')) {
      onDiscard?.()
      retain(null)
      return
    }
    const submitted = { text, base, status: 'saving' as const }
    retain(submitted)
    void Promise.resolve(onCommit(text, base)).then((saved) => {
      if (current.current !== submitted) return
      retain(saved ? null : { ...submitted, status: 'error' })
    })
  }
  const visible = draft?.text ?? rawValue ?? ''
  const pending = draft?.status === 'saving'
  const [menuOpen, setMenuOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [agentId, setAgentId] = useState('')
  const [configuring, setConfiguring] = useState(false)
  const recover = draft?.status !== 'error' ? null : <Button size="sm" variant="ghost" onClick={() => {
    onDiscard?.()
    retain(null)
    setMenuOpen(false)
  }}>{t('editor.restoreServer')}</Button>
  if (isComputed(property.type))
    return (
      <output className={css.computed} aria-label={property.name}>
        {value}
      </output>
    )
  if (property.type === 'button')
    return (
      <span className={css.buttonCell}>
        <Button size="sm" variant="ghost" onClick={onExecute} disabled={onExecute === undefined || configuredAgents.length === 0}>
          {property.name}
        </Button>
        {onConfigure === undefined ? null : (
          <Menu
            compact
            dense
            listClassName={css.popover}
            portal
            open={menuOpen}
            onClose={() => { setMenuOpen(false) }}
            anchor={
              <Tooltip portal label={t('property.configureButton')}>
                <button type="button" className={css.iconButton} aria-label={t('property.configureButton')} onClick={() => { setMenuOpen(!menuOpen) }}>
                  <IconEllipsisOutlineRegular />
                </button>
              </Tooltip>
            }>
            <div className={css.choiceMenu}>
              <p className={css.menuHint}>{t('property.buttonAuthorization')}</p>
              <div role="listbox" aria-label={t('property.chooseAgent')} className={css.choiceList}>
                {buttonAgents.map(agent => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={agent.id === agentId}
                    key={agent.id}
                    className={css.choiceOption}
                    onClick={() => { setAgentId(agent.id) }}
                  >
                    <IconUserOutlineRegular />
                    <span>{agent.name}</span>
                    {configuredAgents.includes(agent.id) ? <IconCheckOutlineRegular /> : null}
                  </button>
                ))}
              </div>
              <Button size="sm" disabled={agentId === '' || configuring} onClick={() => {
                setConfiguring(true)
                void onConfigure(agentId).then((saved) => {
                  if (saved) setMenuOpen(false)
                }).finally(() => {
                  setConfiguring(false)
                })
              }}>{t('property.authorizeButton')}</Button>
            </div>
          </Menu>
        )}
      </span>
    )
  if (property.type === 'checkbox')
    return (
      <span className={css.buttonCell}><input
        aria-label={property.name}
        type="checkbox"
        checked={visible === 'true'}
        disabled={pending}
        aria-invalid={draft?.status === 'error'}
        onChange={(event) => {
          begin()
          save(event.target.checked ? 'true' : 'false')
        }}
      />{recover}</span>
    )
  const isReference = property.type === 'file' || property.type === 'person' || property.type === 'relation'
  const selectable = property.type === 'select' || property.type === 'multi-select' || property.type === 'status' || isReference
  if (selectable) {
    const multiple = property.type === 'multi-select'
    const isFile = property.type === 'file'
    const selected = multiple ? splitOptions(visible) : visible === '' ? [] : [visible]
    const choices = options.filter(option => option.label.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
    const choose = (id: string): void => {
      save(multiple ? (selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id]).join(', ') : id)
      setSearch('')
      if (!multiple) setMenuOpen(false)
    }
    const newOption = search.trim()
    return (
      <span className={css.buttonCell}>
        <Menu
          compact
          dense
          listClassName={css.popover}
          portal
          open={menuOpen}
          onClose={() => { setMenuOpen(false) }}
          anchor={
            <button
              type="button"
              className={css.choiceCell}
              aria-label={property.name}
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              aria-invalid={draft?.status === 'error'}
              disabled={pending} onClick={() => {
                begin()
                setMenuOpen(!menuOpen)
              }}>
              {selected.length === 0 ? <span className={css.emptyChoice}>{t('database.emptyValue')}</span> : selected.map(id => (
                <span key={id} className={isReference ? css.fileChoice : css.tag} data-tone={tagTone(id)} data-status={property.type === 'status'}>
                  {isFile ? <IconDeliverDocRegular /> : null}
                  {isReference ? options.find(option => option.id === id)?.label ?? t('db.unavailableValue') : id}
                </span>
              ))}
            </button>
          }>
          <div className={css.choiceMenu}>
            <Input
              autoFocus
              aria-label={isFile ? t('property.searchFiles') : t('property.searchOptions')}
              placeholder={isFile ? t('property.searchFiles') : t('property.searchOptions')}
              value={search}
              onChange={(event) => { setSearch(event.target.value) }}
            />
            <div role="listbox" aria-label={property.name} aria-multiselectable={multiple} className={css.choiceList}>
              {choices.map(option => (
                <button
                  type="button"
                  role="option"
                  aria-selected={selected.includes(option.id)}
                  className={css.choiceOption}
                  key={option.id}
                  disabled={pending}
                  onClick={() => { choose(option.id) }}
                >
                  <span className={isReference ? css.fileChoice : css.tag} data-tone={tagTone(option.id)} data-status={property.type === 'status'}>
                    {isFile ? <IconDeliverDocRegular /> : null}
                    {option.label}
                  </span>
                  {selected.includes(option.id) ? <IconCheckOutlineRegular /> : null}
                </button>
              ))}
              {choices.length === 0 ? <span className={css.menuHint}>{t('property.noOptions')}</span> : null}
              {!isReference && newOption !== '' && !options.some(option => option.id === newOption) ? (
                <button
                  type="button"
                  className={css.choiceOption}
                  disabled={pending || (multiple && newOption.includes(','))}
                  onClick={() => { choose(newOption) }}
                >
                  <IconPlusOutlineRegular />
                  {t('property.createOption', { name: newOption })}
                </button>
              ) : null}
              {selected.length > 0 ? (
                <button
                  type="button"
                  className={css.choiceOption}
                  disabled={pending}
                  onClick={() => {
                    save('')
                    setMenuOpen(false)
                  }}
                >
                  {t('db.none')}
                </button>
              ) : null}
            </div>
          </div>
        </Menu>
        {recover}
        {isFile && visible !== '' && options.some(option => option.id === visible) && onOpen !== undefined ? (
          <Tooltip portal label={t('nav.open')}>
            <button type="button" className={css.iconButton} aria-label={t('nav.open')} onClick={() => { onOpen(visible) }}>
              <IconRightUpOutlineRegular />
            </button>
          </Tooltip>
        ) : null}
      </span>
    )
  }
  const type = ['email', 'url', 'date', 'number'].includes(property.type) ? property.type : 'text'
  return (
    <span className={css.cell}>
      <input
        aria-label={property.name}
        type={type}
        value={visible}
        disabled={pending}
        aria-invalid={draft?.status === 'error'}
        onFocus={begin}
        onChange={(event) => {
          const previous = current.current
          const base = previous === null ? rawValue : previous.base
          retain({ text: event.target.value, base, status: 'editing' })
          onDraft?.(event.target.value, base)
        }}
        onBlur={(event) => {
          save(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            onDiscard?.()
            retain(null)
            event.currentTarget.value = rawValue ?? ''
            event.currentTarget.blur()
          }
        }}
      />
      {recover}
      {property.type === 'formula' || property.type === 'rollup' ? <output>{value}</output> : null}
    </span>
  )
}
const RECORD_STATUSES = ['draft', 'queued', 'running', 'waiting', 'paused', 'failed', 'rework', 'review', 'done', 'cancelled'] as const
function systemValue(row: Row | undefined, field: string | null): string | undefined {
  if (field === databaseSystemFields.assignee) return row?.assigneeAgentId ?? ''
  if (field === databaseSystemFields.status) return row?.status ?? ''
  return undefined
}
function systemLabel(row: Row, field: string | null, assignment: Assignment | undefined, t: Translate): string {
  if (field === databaseSystemFields.assignee)
    return [...assignment?.agents ?? [], ...assignment?.former ?? []].find(agent => agent.id === row.assigneeAgentId)?.name
      ?? t('agent.unassigned')
  return row.status === null ? t('db.none') : t(`status.${row.status}`)
}
function isComputed(type: string) {
  return type === 'created-time' || type === 'created-by' || type === 'last-edited' || type === 'unique-id'
}
function label(kind: CreateViewKind, t: Translate): string {
  return kind === 'dashboard' ? t('db.view.dashboard') : t(`view.${kind}`)
}
/** Tab icon of a stored view kind; a kind no built-in icon names shows the plugin icon. */
function ViewIcon({ kind }: { kind: string }) {
  if (kind === 'table' || kind === 'gallery') return <IconDatabaseOutlineRegular />
  if (kind === 'board') return <IconChecklistOutlineRegular />
  if (kind === 'calendar' || kind === 'timeline') return <IconClockOutlineRegular />
  if (kind === 'chart' || kind === 'dashboard') return <IconDataOutlineRegular />
  if (kind === 'form') return <IconDeliverDocRegular />
  if (kind === 'list') return <IconFlatListOutlineRegular />
  if (kind === 'gantt') return <IconPlanOutlineRegular />
  if (kind === 'workload') return <IconGaugeOutlineRegular />
  if (kind === 'activity') return <IconQueueOutlineRegular />
  return <IconCordisPluginOutlineRegular />
}
function cellText(
  page: Row,
  property: Property,
  values: readonly Value[],
  pages: readonly Row[],
  properties: readonly Property[],
  members: readonly Member[],
): string {
  const stored = values.find(value => value.pageId === page.id && value.propertyId === property.id)?.text ?? ''
  if (property.type === 'created-time') return page.createdAt
  if (property.type === 'created-by') return members.find(member => member.id === page.createdBy)?.name ?? ''
  if (property.type === 'last-edited') return page.updatedAt
  if (property.type === 'unique-id') return page.id.slice(0, 8)
  if (property.type === 'formula' && stored.startsWith('=')) {
    const numeric = new Map<string, number>(
      values
        .filter(value => value.pageId === page.id)
        .flatMap((value) => {
          const number = Number(value.text)
          return Number.isFinite(number) ? [[value.propertyId, number] as const] : []
        }),
    )
    const scope = {
      properties: Object.fromEntries(numeric),
      children: pages.filter(item => item.parentId === page.id).length,
    }
    try {
      const result: unknown = evaluate(stored.slice(1), scope)
      return typeof result === 'number' || typeof result === 'boolean' || typeof result === 'string'
        ? String(result)
        : stored
    } catch (error) {
      // A malformed user formula remains editable as its original expression.
      return error instanceof Error ? `${stored} — ${error.message}` : stored
    }
  }
  if (property.type === 'person') return members.find(member => member.id === stored)?.name ?? ''
  if (property.type === 'relation') return pages.find(item => item.id === stored)?.title ?? ''
  if (property.type === 'rollup') {
    const relations = new Set(properties.filter(item => item.type === 'relation').map(item => item.id))
    const linkedPages = new Set(
      values
        .filter(value => value.pageId === page.id && relations.has(value.propertyId))
        .map(value => value.text),
    )
    const separator = stored.indexOf(':')
    const operation = stored.slice(0, separator)
    const propertyId = stored.slice(separator + 1)
    const linked = values.filter(value => value.propertyId === propertyId && linkedPages.has(value.pageId))
    if (operation === 'count') return String(linked.filter(value => value.text !== '').length)
    if (operation === 'sum') return String(linked.reduce((sum, value) => sum + Number(value.text || 0), 0))
  }
  return stored
}

function propertyOptions(
  property: Property,
  values: readonly Value[],
  pages: readonly Row[],
  members: readonly Member[],
): Option[] {
  if (property.type === 'relation' || property.type === 'file')
    return pages.filter(page => page.lifecycle === 'active' && (property.type !== 'file' || (page.bodyKind === 'file' || page.bodyKind === 'mount-file'))).map(page => ({ id: page.id, label: page.title }))
  if (property.type === 'person') return members.map(member => ({ id: member.id, label: member.name }))
  return [
    ...new Set(
      values.filter(value => value.propertyId === property.id && value.text !== '').flatMap(value => property.type === 'multi-select' ? splitOptions(value.text) : [value.text]),
    ),
  ]
    .sort((left, right) => left.localeCompare(right))
    .map(text => ({ id: text, label: text }))
}
function splitOptions(text: string): string[] {
  return [...new Set(text.split(',').map(item => item.trim()).filter(Boolean))]
}
function tagTone(text: string): number {
  let tone = 0
  for (const character of text) tone += character.charCodeAt(0)
  return tone % 4
}
/**
 * Render the shared icon for an attribute type.
 * @param props - persisted attribute type.
 * @returns a decorative type icon.
 */
export function PropertyIcon({ type }: { type: string }) {
  if (type === 'relation' || type === 'url') return <IconLinkOutlineRegular />
  if (type === 'person' || type === 'member' || type === 'created-by') return <IconUserOutlineRegular />
  if (type === 'number' || type === 'formula' || type === 'rollup') return <IconDataOutlineRegular />
  if (type === 'date' || type === 'created-time' || type === 'last-edited') return <IconClockOutlineRegular />
  if (type === 'checkbox') return <IconCheckOutlineRegular />
  if (type === 'select' || type === 'multi-select' || type === 'status') return <IconChecklistOutlineRegular />
  return <IconDeliverDocRegular />
}

/**
 * Edit the selected database row's fields using the same controls as the table.
 * @param props - current row, visible data, and authorized mutation callbacks.
 * @returns a compact property list for the page header.
 */
export function SpacePageProperties(props: Omit<ButtonConfiguration, 'onConfigureButton'> & {
  readonly onConfigureButton: NonNullable<ButtonConfiguration['onConfigureButton']>
  readonly cellDrafts?: SpaceScreen['cellDrafts'] | undefined
  readonly pageId: string
  readonly pages: readonly Row[]
  readonly properties: readonly Property[]
  readonly values: readonly Value[]
  readonly members: readonly Member[]
  readonly t: Translate
  readonly onCell: DatabaseProps['onCell']
  readonly onDiscardCell?: DatabaseProps['onDiscardCell']
  readonly onCellDraft?: DatabaseProps['onCellDraft']
  readonly onOpen: DatabaseProps['onOpen']
  readonly onButton: DatabaseProps['onButton']
  readonly schemaRevision: number
  readonly rowEditor?: boolean | undefined
  readonly onEditProperty: (propertyId: string, revision: number) => void
  readonly onRemoveProperty: (propertyId: string, revision: number) => void
}) {
  const { pageId, pages, properties, values, members, t, onCell, onButton, onOpen, onConfigureButton } = props
  const [menuProperty, setMenuProperty] = useState<{ id: string; revision: number } | null>(null)
  const page = pages.find(item => item.id === pageId)
  if (page === undefined || properties.length === 0) return null
  return (
    <dl className={css.pageProperties} data-row-editor={props.rowEditor || undefined}>
      {properties.map((property) => {
        const raw =
          values.find(value => value.pageId === pageId && value.propertyId === property.id)?.text ?? null
        const linked =
          property.type === 'relation'
            ? pages.find(item => item.id === raw && item.lifecycle === 'active')
            : undefined
        return (
          <div key={property.id} className={css.pageProperty}>
            <dt>
              {property.icon == null ? <PropertyIcon type={property.type} /> : <SpaceIconValue value={property.icon} size={16} />}
              <span>{property.name}</span>
              {!props.rowEditor && <Menu compact dense listClassName={css.popover}
                portal
                open={menuProperty?.id === property.id}
                onClose={() => {
                  setMenuProperty(null)
                }}
                anchor={
                  <button
                    type="button"
                    className={css.iconButton}
                    aria-label={t('property.actions', { name: property.name })}
                    onClick={() => {
                      setMenuProperty({ id: property.id, revision: props.schemaRevision })
                    }}
                  >
                    <IconEllipsisOutlineRegular />
                  </button>
                }
                items={[
                  { id: 'edit', label: t('property.edit'), icon: <IconEditOutlineRegular /> },
                  { id: 'remove', label: t('property.remove'), icon: <IconTrashOutlineRegular />, danger: true },
                ]}
                onSelect={(id) => {
                  setMenuProperty(null)
                  if (id === 'edit' && menuProperty !== null) props.onEditProperty(property.id, menuProperty.revision)
                  if (id === 'remove' && menuProperty !== null) props.onRemoveProperty(property.id, menuProperty.revision)
                }}
              />}
            </dt>
            <dd>
              <Cell
                onOpen={onOpen}
                buttonAgents={props.buttonAgents}
                configuredAgents={props.triggers?.filter(trigger => trigger.propertyId === property.id).map(trigger => trigger.agentId)}
                onConfigure={agentId => onConfigureButton(pageId, property.id, agentId)}
                property={property}
                value={cellText(page, property, values, pages, properties, members)}
                retainedDraft={props.cellDrafts?.[pageId]?.[property.id]}
                rawValue={raw}
                options={propertyOptions(property, values, pages, members)}
                t={t}
                onCommit={(text, expectedText) => onCell(pageId, property.id, text, expectedText)}
                onDiscard={() => { props.onDiscardCell?.(pageId, property.id) }}
                onDraft={(text, expectedText) => { props.onCellDraft?.(pageId, property.id, text, expectedText) }}
                onExecute={() => {
                  onButton(pageId, property.id)
                }}
              />
              {linked === undefined ? null : (
                <button
                  type="button"
                  className={css.iconButton}
                  aria-label={linked.title}
                  title={t('nav.open')}
                  onClick={() => {
                    onOpen(linked.id)
                  }}
                >
                  <IconRightUpOutlineRegular />
                </button>
              )}
            </dd>
          </div>
        )
      })}
    </dl>
  )
}
