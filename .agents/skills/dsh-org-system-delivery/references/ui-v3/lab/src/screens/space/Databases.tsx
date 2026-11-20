/** B6 databases: list and define, then the database screen with saved views, row sheet, form view and the property editor. */
import { useEffect, useMemo, useState } from 'react'
import { Button, Card, cx, EmptyState, Field, IconPlus, IconSettings, IconTrash, Menu, Notice, Select, Sheet, Tabs, TextInput, confirm, toast } from '../../ds/index.ts'
import { IconDatabase, IconGrid, IconHash, IconTable, IconTag, IconText, IconSquareCheck } from '../../domain/ui-space/icons.tsx'
import { BoardView, CalendarView, CellEditor, GalleryView, RowForm, TableView, TimelineView, rowTitle, titleProp } from '../../domain/ui-space/SpaceDatabaseView.tsx'
import { actions, store } from '../../store/index.ts'
import { applyView, type DbDraft, type DbRow, type DbValue, type DbView, type PropKind, type ViewKind } from '../../store/domains/space.ts'
import { loc as locText, useLang, useLoc, useT } from '../../i18n/index.ts'
import { useNarrow } from '../../domain/client-ui-org/model.ts'
import './i18nV4.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES_SPACE, errorText, reportError, useCanManage, useDatabase, useDatabases } from './model.ts'
import './i18n.ts'
import css from './databases.module.css'

const KINDS: PropKind[] = ['text', 'number', 'select', 'multiselect', 'date', 'checkbox', 'person', 'url']
const VIEW_KINDS: ViewKind[] = ['table', 'board', 'calendar', 'timeline', 'gallery', 'form']
/** Content width (px) below which sort, direction and filter collapse into one View options sheet. */
const OPTIONS_INLINE_MIN = 900
const DB_ICONS = ['🗂️', '🗺️', '🎙️', '📊', '🧾', '🧪']

export function DatabaseList() {
  const t = useT()
  const loc = useLoc()
  const dbs = useDatabases()
  const canManage = useCanManage()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [icon, setIcon] = useState(DB_ICONS[0] as string)
  const [props, setProps] = useState<{ name: string; kind: PropKind; options: string }[]>([{ name: '', kind: 'select', options: '' }])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const reset = (): void => { setOpen(false); setName(''); setProps([{ name: '', kind: 'select', options: '' }]); setErr('') }
  const create = async (): Promise<void> => {
    if (!name.trim()) { setErr(t('space.db.nameRequired')); return }
    setBusy(true); setErr('')
    const draft: DbDraft = { name: name.trim(), icon, props: props.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim(), kind: p.kind, ...(p.options.trim() ? { options: p.options.split(',').map((o) => o.trim()).filter(Boolean) } : {}) })) }
    try { const d = await actions.spaceExt.defineDatabase(draft); reset(); toast({ title: t('space.db.created'), tone: 'success' }); navigate(ROUTES_SPACE.db(d.id)) } catch (e) { setErr(errorText(e)) } finally { setBusy(false) }
  }
  return (
    <Page width="wide" title={t('space.db.title')} subtitle={t('space.db.subtitle')} actions={<Button variant="accent" icon={<IconPlus size={16} />} disabled={!canManage} onClick={() => { setOpen(true) }}>{t('space.db.new')}</Button>}>
      <StateGate empty={null}>
        {dbs.length === 0
          ? <EmptyState icon={<IconDatabase size={20} />} title={t('space.db.empty')} body={t('space.db.emptyBody')} primary={<Button variant="accent" onClick={() => { setOpen(true) }}>{t('space.db.new')}</Button>} />
          : <div className={css.cards}>{dbs.map((d) => (
            <Card key={d.id} interactive role="button" tabIndex={0} className={cx(css.card)} onClick={() => { navigate(ROUTES_SPACE.db(d.id)) }} onKeyDown={(e) => { if (e.key === 'Enter') navigate(ROUTES_SPACE.db(d.id)) }}>
              <span className={css.icon}>{d.icon}</span><strong>{loc(d.name)}</strong><span className={css.muted}>{loc(d.description)}</span>
              <span className={css.muted}>{t('space.db.meta', { rows: d.rows.length, views: d.views.length })}</span>
            </Card>))}</div>}
      </StateGate>
      <Sheet open={open} onClose={reset} title={t('space.db.defineTitle')} subtitle={t('space.db.defineSubtitle')} width={480}
        footer={<><Button variant="ghost" onClick={reset}>{t('common.cancel')}</Button><Button variant="accent" loading={busy} onClick={() => { void create() }}>{t('common.create')}</Button></>}>
        <div className={css.form}>
          {err && <Notice tone="danger">{err}</Notice>}
          <Field label={t('space.db.name')} required error={err === t('space.db.nameRequired') ? err : undefined}><TextInput value={name} autoFocus onChange={(e) => { setName(e.target.value) }} /></Field>
          <Field label={t('space.new.icon')}><Select value={icon} onChange={setIcon} options={DB_ICONS.map((i) => ({ value: i, label: i }))} /></Field>
          <fieldset className={css.props}>
            <legend>{t('space.db.props')}</legend>
            <p className={css.muted}>{t('space.db.propsHelp')}</p>
            {props.map((p, i) => (
              <div key={i} className={css.propRow}>
                <TextInput value={p.name} placeholder={t('space.db.propName')} aria-label={t('space.db.propName')} onChange={(e) => { setProps(props.map((x, k) => (k === i ? { ...x, name: e.target.value } : x))) }} />
                <Select value={p.kind} aria-label={t('space.db.propKind')} onChange={(v) => { setProps(props.map((x, k) => (k === i ? { ...x, kind: v as PropKind } : x))) }} options={KINDS.map((k) => ({ value: k, label: t(`space.kind.${k}`) }))} />
                <Button iconOnly variant="ghost" aria-label={t('space.db.removeProp')} icon={<IconTrash size={14} />} onClick={() => { setProps(props.filter((_, k) => k !== i)) }} />
                {(p.kind === 'select' || p.kind === 'multiselect') && <TextInput className={css.optionsInput} value={p.options} placeholder={t('space.db.options')} aria-label={t('space.db.options')} onChange={(e) => { setProps(props.map((x, k) => (k === i ? { ...x, options: e.target.value } : x))) }} />}
              </div>))}
            <Button size="sm" icon={<IconPlus size={14} />} onClick={() => { setProps([...props, { name: '', kind: 'text', options: '' }]) }}>{t('space.db.addProp')}</Button>
          </fieldset>
        </div>
      </Sheet>
    </Page>
  )
}

const KIND_ICON: Record<PropKind, typeof IconText> = { text: IconText, number: IconHash, select: IconTag, multiselect: IconTag, date: IconGrid, checkbox: IconSquareCheck, person: IconText, url: IconText }
const VIEW_ICON: Record<ViewKind, typeof IconTable> = { table: IconTable, board: IconGrid, calendar: IconGrid, timeline: IconGrid, gallery: IconGrid, form: IconText }

export function DatabaseScreen({ params, query }: ScreenProps) {
  const t = useT()
  const loc = useLoc()
  const lang = useLang()
  const db = useDatabase(params.id)
  const canManage = useCanManage()
  const [rowSheet, setRowSheet] = useState<{ row: DbRow | null } | null>(null)
  const [vals, setVals] = useState<Record<string, DbValue>>({})
  const [rowErr, setRowErr] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [schema, setSchema] = useState(false)
  const [optsOpen, setOptsOpen] = useState(false)
  const phone = useNarrow()
  const [wrap, setWrap] = useState<HTMLDivElement | null>(null)
  const [wrapW, setWrapW] = useState(0)
  useEffect(() => {
    if (!wrap) return
    const ro = new ResizeObserver(() => { setWrapW(wrap.clientWidth) })
    ro.observe(wrap)
    return () => { ro.disconnect() }
  }, [wrap])
  const narrow = phone || (wrapW > 0 && wrapW < OPTIONS_INLINE_MIN)
  const [pName, setPName] = useState('')
  const [pKind, setPKind] = useState<PropKind>('text')
  const [pOpts, setPOpts] = useState('')
  const [pErr, setPErr] = useState('')
  const [addMenu, setAddMenu] = useState(false)
  const [draft, setDraft] = useState<DbView | null>(null)
  const [formDone, setFormDone] = useState(false)
  const saved = db?.views.find((v) => v.id === query.get('view')) ?? db?.views[0]
  useEffect(() => { setDraft(saved ?? null); setFormDone(false) }, [saved?.id, db?.updatedAt])
  const view = draft ?? saved
  const rows = useMemo(() => (db && view ? applyView(db, view) : []), [db, view])
  if (!db || !saved || !view) {
    return <Page width="content" title={t('space.db.notFound')}><EmptyState icon={<IconDatabase size={20} />} title={t('space.db.notFound')} primary={<Button onClick={() => { navigate(ROUTES_SPACE.databases) }}>{t('space.db.title')}</Button>} /></Page>
  }
  const activeOpts = (view.filterProp ? 1 : 0) + (view.sortBy ? 1 : 0)
  const dirty = JSON.stringify(view) !== JSON.stringify(saved)
  const selectProps = db.props.filter((p) => p.kind === 'select')
  const dateProps = db.props.filter((p) => p.kind === 'date')
  const tp = titleProp(db)
  const openRow = (r: DbRow | null): void => { setVals(r ? { ...r.values } : {}); setRowErr({}); setRowSheet({ row: r }) }
  const patchRow = (r: DbRow, values: Record<string, DbValue>): void => { actions.spaceExt.updateRow(db.id, r.id, values).catch((e: unknown) => { reportError(e, () => { patchRow(r, values) }) }) }
  const submit = async (fromForm = false): Promise<void> => {
    setRowErr({})
    const title = tp ? vals[tp.id] : undefined
    if (tp && (title === undefined || (typeof title === 'string' && title.trim() === ''))) { setRowErr({ [tp.id]: t('space.db.nameRequired') }); return }
    setBusy(true)
    try {
      if (rowSheet?.row) await actions.spaceExt.updateRow(db.id, rowSheet.row.id, vals); else await actions.spaceExt.submitForm(db.id, vals)
      if (fromForm) { setFormDone(true); setVals({}) } else { setRowSheet(null); toast({ title: t('space.db.rowSaved'), tone: 'success' }) }
    } catch (e) { setRowErr(tp ? { [tp.id]: errorText(e) } : {}); if (!tp) reportError(e) } finally { setBusy(false) }
  }
  const saveView = async (): Promise<void> => { try { await actions.spaceExt.saveView(db.id, view); toast({ title: t('space.db.viewSaved'), tone: 'success' }) } catch (e) { reportError(e) } }
  const addView = async (kind: ViewKind): Promise<void> => {
    const base: Omit<DbView, 'id'> = { name: t(`space.view.${kind}`), kind, ...(kind === 'board' ? { groupBy: selectProps[0]?.id ?? '' } : {}), ...(kind === 'calendar' || kind === 'timeline' ? { dateProp: dateProps[0]?.id ?? '' } : {}), ...(kind === 'form' ? { formProps: db.props.slice(0, 4).map((p) => p.id) } : {}) }
    try { const v = await actions.spaceExt.saveView(db.id, base); setQuery('view', v.id) } catch (e) { reportError(e) }
  }
  const deleteView = async (): Promise<void> => {
    if (!(await confirm({ title: t('space.db.deleteViewTitle', { name: loc(saved.name) }), body: t('space.db.deleteViewBody'), confirmLabel: t('common.delete'), tone: 'danger' }))) return
    try { await actions.spaceExt.deleteView(db.id, saved.id); setQuery('view', null) } catch (e) { reportError(e) }
  }
  const addProp = async (): Promise<void> => {
    setPErr('')
    try { await actions.spaceExt.addProperty(db.id, { name: pName, kind: pKind, ...(pOpts.trim() ? { options: pOpts.split(',').map((o) => o.trim()).filter(Boolean) } : {}) }); setPName(''); setPOpts(''); toast({ title: t('space.db.propAdded'), tone: 'success' }) } catch (e) { setPErr(errorText(e)) }
  }
  const vp = { db, view, rows, onOpen: (r: DbRow) => { openRow(r) }, onPatch: patchRow }
  const hasAddProp = store.hasMethod('space.addProperty')
  return (
    <Page width="wide" title={`${db.icon} ${loc(db.name)}`} subtitle={loc(db.description)} breadcrumb={[{ label: t('space.db.title'), onClick: () => { navigate(ROUTES_SPACE.databases) } }, { label: loc(db.name) }]}
      actions={<>
        <Button icon={<IconSettings size={16} />} onClick={() => { setSchema(true) }}>{t('space.db.properties', { n: db.props.length })}</Button>
        <Button variant={view.kind === 'form' ? 'ghost' : 'accent'} icon={<IconPlus size={16} />} disabled={!canManage} onClick={() => { openRow(null) }}>{t('space.db.newRow')}</Button>
      </>}
      tabs={<div className={css.tabsRow}>
        <div className={css.tabsScroll}><Tabs value={saved.id} onChange={(v) => { setQuery('view', v) }} label={t('space.db.views')} items={db.views.map((v) => ({ value: v.id, label: loc(v.name), icon: (() => { const I = VIEW_ICON[v.kind]; return <I size={14} /> })() }))} /></div>
        <Menu open={addMenu} onClose={() => { setAddMenu(false) }} portal align="end"
          items={VIEW_KINDS.map((k) => ({ id: k, label: t(`space.view.${k}`), disabled: (k === 'board' && selectProps.length === 0) || ((k === 'calendar' || k === 'timeline') && dateProps.length === 0) }))}
          onSelect={(k) => { setAddMenu(false); void addView(k as ViewKind) }}
          anchor={<Button size="sm" variant="ghost" iconOnly title={t('space.db.addView')} aria-label={t('space.db.addView')} icon={<IconPlus size={14} />} aria-haspopup="menu" aria-expanded={addMenu} disabled={!canManage} onClick={() => { setAddMenu(!addMenu) }} />} />
      </div>}>
      <div ref={setWrap}>
      <StateGate empty={null}>
        {view.kind !== 'form' && (
          <div className={css.config} role="group" aria-label={t('space.db.viewSettings')}>
            {narrow ? <Button size="sm" icon={<IconSettings size={14} />} aria-haspopup="dialog" onClick={() => { setOptsOpen(true) }}>{t('space.db.viewOptions')}{activeOpts > 0 ? ` · ${activeOpts}` : ''}</Button> : <>
            {view.kind === 'board' && <Field label={t('space.db.groupBy')} className={cx(css.cfg)}><Select value={view.groupBy ?? ''} onChange={(v) => { setDraft({ ...view, groupBy: v }) }} options={selectProps.map((p) => ({ value: p.id, label: locText(p.name, lang) }))} /></Field>}
            {(view.kind === 'calendar' || view.kind === 'timeline') && <Field label={t('space.db.dateBy')} className={cx(css.cfg)}><Select value={view.dateProp ?? ''} onChange={(v) => { setDraft({ ...view, dateProp: v }) }} options={dateProps.map((p) => ({ value: p.id, label: locText(p.name, lang) }))} /></Field>}
            {view.kind === 'table' && <>
              <Field label={t('space.db.sortBy')} className={cx(css.cfg)}><Select value={view.sortBy ?? ''} onChange={(v) => { const { sortBy: _s, ...rest } = view; void _s; setDraft(v ? { ...rest, sortBy: v } : rest) }} options={[{ value: '', label: t('space.db.none') }, ...db.props.map((p) => ({ value: p.id, label: locText(p.name, lang) }))]} /></Field>
              <Field label={t('space.db.direction')} className={cx(css.cfg)}><Select value={view.sortDir ?? 'asc'} onChange={(v) => { setDraft({ ...view, sortDir: v as 'asc' | 'desc' }) }} options={[{ value: 'asc', label: t('space.db.asc') }, { value: 'desc', label: t('space.db.desc') }]} /></Field>
            </>}
            <Field label={t('space.db.filter')} className={cx(css.cfg)}>
              <span className={css.filter}>
                <Select value={view.filterProp ?? ''} aria-label={t('space.db.filter')} onChange={(v) => { const { filterProp: _f, ...rest } = view; void _f; setDraft(v ? { ...rest, filterProp: v } : { ...rest, filterValue: '' }) }} options={[{ value: '', label: t('space.db.none') }, ...db.props.map((p) => ({ value: p.id, label: locText(p.name, lang) }))]} />
                {view.filterProp && <TextInput value={view.filterValue ?? ''} placeholder={t('space.db.filterValue')} aria-label={t('space.db.filterValue')} onChange={(e) => { setDraft({ ...view, filterValue: e.target.value }) }} />}
              </span>
            </Field>
            </>}
            <span className={css.cfgActions}>
              {dirty && <Button variant="primary" size="sm" disabled={!canManage} onClick={() => { void saveView() }}>{t('space.db.saveView')}</Button>}
              {dirty && <Button variant="ghost" size="sm" onClick={() => { setDraft(saved) }}>{t('space.settings.discard')}</Button>}
              {db.views.length > 1 && !dirty && canManage && <Button variant="ghost" size="sm" icon={<IconTrash size={14} />} onClick={() => { void deleteView() }}>{t('space.db.deleteView')}</Button>}
            </span>
          </div>)}
        <Sheet open={narrow && optsOpen && view.kind !== 'form'} onClose={() => { setOptsOpen(false) }} title={t('space.db.viewOptions')} subtitle={t('space.db.viewOptionsBody')} width={420}
          footer={<Button variant="primary" onClick={() => { setOptsOpen(false) }}>{t('space.db.done')}</Button>}>
          <div className={css.optsSheet}>
            {view.kind === 'board' && <Field label={t('space.db.groupBy')} ><Select value={view.groupBy ?? ''} onChange={(v) => { setDraft({ ...view, groupBy: v }) }} options={selectProps.map((p) => ({ value: p.id, label: locText(p.name, lang) }))} /></Field>}
            {(view.kind === 'calendar' || view.kind === 'timeline') && <Field label={t('space.db.dateBy')} ><Select value={view.dateProp ?? ''} onChange={(v) => { setDraft({ ...view, dateProp: v }) }} options={dateProps.map((p) => ({ value: p.id, label: locText(p.name, lang) }))} /></Field>}
            {view.kind === 'table' && <>
              <Field label={t('space.db.sortBy')} ><Select value={view.sortBy ?? ''} onChange={(v) => { const { sortBy: _s, ...rest } = view; void _s; setDraft(v ? { ...rest, sortBy: v } : rest) }} options={[{ value: '', label: t('space.db.none') }, ...db.props.map((p) => ({ value: p.id, label: locText(p.name, lang) }))]} /></Field>
              <Field label={t('space.db.direction')} ><Select value={view.sortDir ?? 'asc'} onChange={(v) => { setDraft({ ...view, sortDir: v as 'asc' | 'desc' }) }} options={[{ value: 'asc', label: t('space.db.asc') }, { value: 'desc', label: t('space.db.desc') }]} /></Field>
            </>}
            <Field label={t('space.db.filter')} >
              <span className={css.filter}>
                <Select value={view.filterProp ?? ''} aria-label={t('space.db.filter')} onChange={(v) => { const { filterProp: _f, ...rest } = view; void _f; setDraft(v ? { ...rest, filterProp: v } : { ...rest, filterValue: '' }) }} options={[{ value: '', label: t('space.db.none') }, ...db.props.map((p) => ({ value: p.id, label: locText(p.name, lang) }))]} />
                {view.filterProp && <TextInput value={view.filterValue ?? ''} placeholder={t('space.db.filterValue')} aria-label={t('space.db.filterValue')} onChange={(e) => { setDraft({ ...view, filterValue: e.target.value }) }} />}
              </span>
            </Field>
          </div>
        </Sheet>
        {view.kind === 'table' && <TableView {...vp} />}
        {view.kind === 'board' && <BoardView {...vp} />}
        {view.kind === 'calendar' && <CalendarView {...vp} />}
        {view.kind === 'timeline' && <TimelineView {...vp} />}
        {view.kind === 'gallery' && <GalleryView {...vp} />}
        {view.kind === 'form' && (
          <div className={css.formView}>
            {formDone
              ? <EmptyState icon={<IconDatabase size={20} />} title={t('space.db.formThanks')} body={t('space.db.formThanksBody')} primary={<Button onClick={() => { setFormDone(false) }}>{t('space.db.formAgain')}</Button>} />
              : <>
                <h2 className={css.formTitle}>{loc(saved.name)}</h2>
                <RowForm db={db} props={(view.formProps ?? []).map((id) => db.props.find((p) => p.id === id)).filter((p) => p !== undefined)} values={vals} errors={rowErr} onChange={(id, v) => { setVals({ ...vals, [id]: v }) }} />
                <Button variant="accent" loading={busy} onClick={() => { void submit(true) }}>{t('space.db.formSubmit')}</Button>
              </>}
          </div>)}
      </StateGate>
      </div>
      <Sheet open={rowSheet !== null} onClose={() => { setRowSheet(null) }} title={rowSheet?.row ? rowTitle(db, rowSheet.row, lang) || t('space.db.editRow') : t('space.db.newRow')}
        footer={<><Button variant="ghost" onClick={() => { setRowSheet(null) }}>{t('common.cancel')}</Button>{rowSheet?.row && <Button variant="danger" onClick={() => { const id = rowSheet.row?.id; if (id) void actions.spaceExt.deleteRow(db.id, id).then(() => { setRowSheet(null) }) }}>{t('common.delete')}</Button>}<Button variant="accent" loading={busy} disabled={!canManage} onClick={() => { void submit() }}>{t('common.save')}</Button></>}>
        <RowForm db={db} props={db.props} values={vals} errors={rowErr} onChange={(id, v) => { setVals({ ...vals, [id]: v }) }} />
      </Sheet>
      <Sheet open={schema} onClose={() => { setSchema(false) }} title={t('space.db.propsTitle')} subtitle={t('space.db.propsSubtitle')}>
        <ul className={css.propList}>{db.props.map((p) => { const I = KIND_ICON[p.kind]; return (
          <li key={p.id}><I size={14} /><strong>{locText(p.name, lang)}</strong><span className={css.muted}>{t(`space.kind.${p.kind}`)}{p.title ? ` · ${t('space.db.titleProp')}` : ''}{p.options ? ` · ${p.options.map((o) => locText(o.label, lang)).join(', ')}` : ''}</span></li>) })}</ul>
        <form className={css.form} onSubmit={(e) => { e.preventDefault(); void addProp() }}>
          <h3 className={css.h3}>{t('space.db.addProp')}</h3>
          {!hasAddProp && <Notice tone="warn">{t('common.missingMethod')}</Notice>}
          <Field label={t('space.db.propName')} error={pErr || undefined}><TextInput value={pName} disabled={!hasAddProp || !canManage} onChange={(e) => { setPName(e.target.value) }} /></Field>
          <Field label={t('space.db.propKind')}><Select value={pKind} disabled={!hasAddProp || !canManage} onChange={(v) => { setPKind(v as PropKind) }} options={KINDS.map((k) => ({ value: k, label: t(`space.kind.${k}`) }))} /></Field>
          {(pKind === 'select' || pKind === 'multiselect') && <Field label={t('space.db.options')} help={t('space.db.optionsHelp')}><TextInput value={pOpts} onChange={(e) => { setPOpts(e.target.value) }} /></Field>}
          <Button type="submit" variant="primary" disabled={!pName.trim() || !hasAddProp || !canManage}>{t('space.db.addProp')}</Button>
        </form>
      </Sheet>
    </Page>
  )
}
void CellEditor
