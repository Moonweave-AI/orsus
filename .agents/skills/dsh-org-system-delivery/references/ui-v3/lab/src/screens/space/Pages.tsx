/** B5 pages: list with templates, the page editor (autosave, comments, share, history, trash) and the trash with restore, hard delete and sweep. */
import { useEffect, useRef, useState } from 'react'
import { Breadcrumb, Button, ConflictNotice, EmptyState, FilterBar, IconClock, IconHistory, IconMore, IconPlus, IconRestore, IconTrash, ListRow, Menu, Notice, confirm, toast } from '../../ds/index.ts'
import { PageTile, pageHue } from '../../domain/ui-space/PageTile.tsx'
import { IconComment, IconFile, IconShare } from '../../domain/ui-space/icons.tsx'
import { SpaceDocumentBlocks } from '../../domain/ui-space/SpaceDocumentBlocks.tsx'
import { SpaceComments } from '../../domain/ui-space/SpaceComments.tsx'
import { SpacePageShare } from '../../domain/ui-space/SpacePageAttributes.tsx'
import { SpaceRevisionHistory } from '../../domain/ui-space/SpaceRevisionHistory.tsx'
import { actions, isRemoteError, useStore, type Block } from '../../store/index.ts'
import { loc as locText, relativeTime, useLang, useLoc, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState, useScreenState } from '../../app/screenState.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES_SPACE, createPageAndOpen, pageSnippet, reportError, useMe, useSpacePages } from './model.ts'
import './i18n.ts'
import './i18nV4.ts'
import css from './pages.module.css'

export function PagesList() {
  const t = useT()
  const loc = useLoc()
  const lang = useLang()
  const { live, trashed } = useSpacePages()
  const [q, setQ] = useState('')
  const [menu, setMenu] = useState(false)
  const [layout, setLayout] = useState<'grid' | 'list'>('grid')
  const rows = live.filter((p) => !q.trim() || loc(p.title).toLowerCase().includes(q.trim().toLowerCase()))
  const parentName = (id?: string): string => (id ? loc(live.find((x) => x.id === id)?.title) : '')
  return (
    <Page width="content" title={t('space.pages.title')} subtitle={t('space.pages.subtitle', { n: live.length })}
      actions={<>
        <Button icon={<IconTrash size={16} />} onClick={() => { navigate(ROUTES_SPACE.trash) }}>{t('space.pages.trash', { n: trashed.length })}</Button>
        <Menu open={menu} onClose={() => { setMenu(false) }} portal align="end"
          items={[{ id: 'blank', label: t('space.tpl.blank') }, { id: 'meeting', label: t('space.tpl.meeting') }, { id: 'plan', label: t('space.tpl.plan') }]}
          onSelect={(id) => { setMenu(false); void createPageAndOpen(id as 'blank' | 'meeting' | 'plan') }}
          anchor={<Button variant="accent" icon={<IconPlus size={16} />} aria-haspopup="menu" aria-expanded={menu} onClick={() => { setMenu(!menu) }}>{t('space.pages.new')}</Button>} />
      </>}>
      <FilterBar search={{ value: q, onChange: setQ, placeholder: t('space.pages.search') }} views={{ options: [{ value: 'grid', label: t('space.pages.gallery') }, { value: 'list', label: t('space.pages.list') }], value: layout, onChange: (v) => { setLayout(v as 'grid' | 'list') }, label: t('space.pages.layout') }} />
      <StateGate empty={<EmptyState icon={<IconFile size={20} />} title={t('space.pages.empty')} body={t('space.pages.emptyBody')} primary={<Button variant="accent" onClick={() => { void createPageAndOpen() }}>{t('space.pages.new')}</Button>} />} isEmpty={live.length === 0}>
        {rows.length === 0
          ? <EmptyState icon={<IconFile size={20} />} title={t('space.pages.noMatch')} body={t('space.pages.noMatchBody')} secondary={<Button onClick={() => { setQ('') }}>{t('space.pages.clear')}</Button>} />
          : layout === 'grid' ? <div className={css.pageGrid}>{rows.map((p) => <PageTile key={p.id} page={p} snippet={pageSnippet(p, loc)} onOpen={() => { navigate(ROUTES_SPACE.page(p.id)) }} />)}</div> : <div className={css.rows}>{rows.map((p) => (
            <ListRow key={p.id} leading={<span className={css.icon}>{p.icon}</span>} title={loc(p.title) || t('space.page.untitled')}
              subtitle={[parentName(p.parentId), pageSnippet(p, loc)].filter(Boolean).join(' · ') || undefined}
              trailing={<span className={css.meta}>{p.audience !== 'space' && <span className={css.aud}>{t(`space.aud.${p.audience}`)}</span>}{relativeTime(p.updatedAt, lang)}</span>}
              onClick={() => { navigate(ROUTES_SPACE.page(p.id)) }} />))}</div>}
      </StateGate>
    </Page>
  )
}

export function TrashScreen() {
  const t = useT()
  const loc = useLoc()
  const lang = useLang()
  const { trashed } = useSpacePages()
  const act = async (fn: () => Promise<unknown>, ok: string): Promise<void> => { try { await fn(); toast({ title: ok, tone: 'success' }) } catch (e) { reportError(e) } }
  const purge = (id: string): void => { void act(() => actions.spaceExt.purgePage(id), t('space.trash.purged')) }
  const sweep = async (): Promise<void> => {
    const ok = await confirm({ title: t('space.trash.sweepTitle', { n: trashed.length }), body: t('space.trash.sweepBody'), confirmLabel: t('space.trash.sweep'), tone: 'danger', holdToConfirm: true })
    if (ok) void act(() => actions.space.sweepTrash(), t('space.trash.swept'))
  }
  return (
    <Page width="content" title={t('space.trash.title')} subtitle={t('space.trash.subtitle')} breadcrumb={[{ label: t('space.pages.title'), onClick: () => { navigate(ROUTES_SPACE.pages) } }, { label: t('space.trash.title') }]}
      actions={<Button variant="danger-soft" icon={<IconTrash size={16} />} disabled={trashed.length === 0} onClick={() => { void sweep() }}>{t('space.trash.sweep')}</Button>}>
      <StateGate empty={null} isEmpty={false}>
        {trashed.length === 0
          ? <EmptyState icon={<IconTrash size={20} />} title={t('space.trash.empty')} body={t('space.trash.emptyBody')} primary={<Button onClick={() => { navigate(ROUTES_SPACE.pages) }}>{t('space.trash.back')}</Button>} />
          : <div className={css.rows}>{trashed.map((p) => (
            <ListRow key={p.id} leading={<span className={css.icon}>{p.icon}</span>} title={loc(p.title) || t('space.page.untitled')} subtitle={t('space.trash.deleted', { when: relativeTime(p.deletedAt ?? 0, lang) })}
              trailing={<span className={css.actions}>
                <Button size="sm" icon={<IconRestore size={14} />} onClick={() => { void act(() => actions.space.untrashPage(p.id), t('space.trash.restored')) }}>{t('common.restore')}</Button>
                <Button size="sm" variant="ghost" className={css.purge} holdToConfirm aria-label={t('space.trash.holdLabel')} onConfirm={() => { purge(p.id) }}>{t('space.trash.hold')}</Button>
              </span>} />))}</div>}
      </StateGate>
    </Page>
  )
}

type Panel = 'comments' | 'share' | 'history' | null

export function PageEditor({ params, query }: ScreenProps) {
  const t = useT()
  const loc = useLoc()
  const lang = useLang()
  const state = useScreenState()
  const id = params.id ?? ''
  const page = useStore((s) => s.c.pages.find((p) => p.id === id))
  const me = useMe()
  const [title, setTitle] = useState('')
  const [blocks, setBlocks] = useState<Block[]>([])
  const [save, setSave] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [conflict, setConflict] = useState(false)
  const [menu, setMenu] = useState(false)
  const rev = useRef(0)
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastJson = useRef('')
  const panel = (['comments', 'share', 'history'] as const).find((x) => x === query.get('panel')) ?? null
  const setPanel = (p: Panel): void => { setQuery('panel', p, { replace: true }) }
  const readOnly = state === 'forbidden' || me?.role === 'guest' || page?.deletedAt !== undefined

  // Adopt the stored page when it changes from outside (restore, reload) and no local edit is pending.
  useEffect(() => {
    if (!page) return
    const json = JSON.stringify(page.blocks)
    if (!dirty.current && json !== lastJson.current) { setBlocks(page.blocks); lastJson.current = json }
    if (!dirty.current) setTitle(loc(page.title))
    rev.current = Math.max(rev.current, page.revision)
  }, [page?.revision, page?.id, lang])

  const flush = async (b: Block[], force: boolean): Promise<void> => {
    setSave('saving')
    try {
      const r = await actions.space.editBlocks(id, b, force ? undefined : rev.current)
      rev.current = r.revision; lastJson.current = JSON.stringify(r.blocks); dirty.current = false; setSave('saved'); setConflict(false)
    } catch (e) {
      if (isRemoteError(e) && e.kind === 'conflict') setConflict(true)
      setSave('failed')
    }
  }
  const edit = (b: Block[]): void => {
    setBlocks(b); dirty.current = true; setSave('idle')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { void flush(b, false) }, 700)
  }
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  const saveTitle = async (): Promise<void> => {
    if (!page || title === loc(page.title)) return
    try { await actions.space.updatePage(id, { title: title.trim() }) } catch (e) { reportError(e) }
  }
  const trash = async (): Promise<void> => {
    try { const res = await actions.space.trashPage(id); toastUndo(t('space.page.trashed'), res.undoToken); navigate(ROUTES_SPACE.pages) } catch (e) { reportError(e) }
  }
  if (!page) {
    return <Page width="content" title={t('space.page.notFound')}><EmptyState icon={<IconFile size={20} />} title={t('space.page.notFound')} body={t('space.page.notFoundBody')} primary={<Button onClick={() => { navigate(ROUTES_SPACE.pages) }}>{t('space.pages.title')}</Button>} /></Page>
  }
  const openComments = page.comments.filter((c) => !c.resolved).length
  const status = save === 'saving' ? t('space.page.saving') : save === 'saved' ? t('space.page.saved') : save === 'failed' ? t('space.page.saveFailed') : dirty.current ? t('space.page.unsaved') : t('space.page.edited', { when: relativeTime(page.updatedAt, lang) })
  return (
    <div className={css.shell}>
      <div className={css.topbar}>
        <Breadcrumb items={[{ label: t('space.pages.title'), onClick: () => { navigate(ROUTES_SPACE.pages) } }, { label: loc(page.title) || t('space.page.untitled') }]} />
        <div className={css.topActions}>
        <span className={css.status} role="status" aria-live="polite" data-state={save}><IconClock size={12} />{status}</span>
        <Button icon={<IconComment size={16} />} aria-label={t('space.comments.title')} onClick={() => { setPanel('comments') }}><span className={css.lbl}>{openComments > 0 ? t('space.comments.btn', { n: openComments }) : t('space.comments.title')}</span></Button>
        <Button icon={<IconShare size={16} />} aria-label={t('space.share.title')} onClick={() => { setPanel('share') }}><span className={css.lbl}>{t('space.share.title')}</span></Button>
        <Menu open={menu} onClose={() => { setMenu(false) }} portal align="end" items={[{ id: 'history', label: t('space.history.title'), icon: <IconHistory size={14} /> }, { type: 'separator', id: 's' }, { id: 'trash', label: t('space.page.toTrash'), icon: <IconTrash size={14} />, danger: true, disabled: readOnly }]}
          onSelect={(x) => { setMenu(false); if (x === 'history') setPanel('history'); else void trash() }}
          anchor={<Button iconOnly aria-label={t('space.page.more')} aria-haspopup="menu" aria-expanded={menu} icon={<IconMore size={16} />} onClick={() => { setMenu(!menu) }} />} />
      </div>
      </div>
      <StateGate empty={null} onReload={() => { clearForcedState(); dirty.current = false; setBlocks(page.blocks); lastJson.current = JSON.stringify(page.blocks); setConflict(false) }} onKeepMine={() => { clearForcedState(); void flush(blocks, true) }} whoCanGrant={t('space.page.editors')}>
        {page.deletedAt !== undefined && <Notice tone="warn" title={t('space.page.inTrash')} action={<Button size="sm" onClick={() => { void actions.space.untrashPage(id) }}>{t('common.restore')}</Button>}>{t('space.page.inTrashBody')}</Notice>}
        {me?.role === 'guest' && <Notice tone="info" title={t('space.page.readOnly')}>{t('space.page.readOnlyBody')}</Notice>}
        {conflict && <ConflictNotice title={t('common.conflictTitle')} body={t('common.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} onReload={() => { dirty.current = false; setBlocks(page.blocks); lastJson.current = JSON.stringify(page.blocks); rev.current = page.revision; setConflict(false); setSave('idle') }} onKeepMine={() => { void flush(blocks, true) }} />}
        <article className={css.article}>
          <div className={css.cover} aria-hidden="true" style={{ '--hue': `var(--dsx-cat-${pageHue(page.id)})` } as React.CSSProperties} />
          <div className={css.titleRow}>
            <span className={css.pageIcon} aria-hidden="true">{page.icon}</span>
            <input className={css.title} value={title} readOnly={readOnly} autoFocus={query.get('new') === '1'} placeholder={t('space.page.untitled')} aria-label={t('space.page.titleLabel')} onChange={(e) => { setTitle(e.target.value) }} onBlur={() => { void saveTitle() }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
          </div>
          <SpaceDocumentBlocks blocks={blocks} onChange={edit} readOnly={readOnly} />
        </article>
      </StateGate>
      <SpaceComments page={page} open={panel === 'comments'} onClose={() => { setPanel(null) }} readOnly={state === 'forbidden'} />
      <SpacePageShare page={page} open={panel === 'share'} onClose={() => { setPanel(null) }} readOnly={readOnly} />
      <SpaceRevisionHistory page={page} open={panel === 'history'} onClose={() => { setPanel(null) }} readOnly={readOnly} />
    </div>
  )
}
void locText
