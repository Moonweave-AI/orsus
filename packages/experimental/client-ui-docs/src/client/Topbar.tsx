/**
 * Page actions in the shell top bar while the Docs panel is selected:
 * save state, comments, Share, and the page menu, which also holds source mode and the outline.
 * Every non-database document (including legacy `folder` docs) exposes full page controls.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { MessageSquare, Ellipsis, Share2 } from 'lucide-react'
import { Button, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { DocsController, DocsModel } from './controller.ts'
import type { DocsKey, DocsT } from './locales.ts'
import css from './Docs.module.css'

const { IconButton, Menu, fullWidthEntry, usePageFullWidth } = kit

/** Main-panel id of the Docs page. */
export const DOCS_PANEL = 'docs'

/**
 * Whether a shell main-panel id belongs to the Docs panel.
 * @param panelId - active main panel id, or null.
 * @returns true only for `'docs'`.
 */
export function isDocsPanelId(panelId: string | null): boolean {
  return panelId === DOCS_PANEL
}

/** Props of {@link DocsTopbar}. */
export interface DocsTopbarProps {
  readonly t: DocsT
  readonly commands: DocsController
  readonly useModel: SnapshotSelectorHook<DocsModel>
  readonly usePanel: SnapshotSelectorHook<{ readonly activePanelId: string | null }>
}

/**
 * Render the Docs actions.
 * @param props - translator, commands, and the model and panel sources.
 * @returns the actions, or nothing while another panel is selected.
 */
export function DocsTopbar(props: DocsTopbarProps): ReactNode {
  const { t, commands, useModel, usePanel } = props
  const panel = usePanel(info => info.activePanelId)
  const model = useModel(current => current)
  const node = model.docs.find(doc => doc.id === model.ui.docId && doc.trashed !== true)
  const fullWidth = usePageFullWidth(node?.id)
  const [actionError, setActionError] = useState<DocsKey | null>(null)
  useEffect(() => { setActionError(null) }, [node?.id])
  if (!isDocsPanelId(panel) || model.status !== 'ready' || node === undefined) return null
  const { save, saveError, outlineOpen, sourceMode } = model.ui
  const isDb = node.kind === 'db'
  const isPage = !isDb
  const duplicate = (): void => {
    setActionError(null)
    void commands.duplicate(node, `${node.title} ${t('menu.copySuffix')}`).then((outcome) => {
      if (outcome.ok) commands.select((outcome.value as { readonly id: string }).id)
      else setActionError(outcome.key)
    })
  }
  const favorites = model.docs
    .filter(doc => doc.fav === true && doc.trashed !== true)
    .toSorted((a, b) => a.order - b.order || a.title.localeCompare(b.title))
  // A member who may view or comment reads the access list and cannot change it, or the page.
  const limited = model.ui.body?.id === node.id && model.ui.body.status === 'ready' && model.ui.body.access !== undefined
  const writes = new Set(['new', 'move', 'fav', 'delete'])
  const menuItems: kit.MenuEntry[] = [
    { id: 'all-pages', label: t('home.allPages'), onSelect: () => { commands.select(null) } },
    { type: 'sep' },
    ...(isPage ? [
      { id: 'mode', label: t(sourceMode ? 'mode.blocks' : 'mode.source'), onSelect: () => { commands.toggleSourceMode() } },
      { id: 'outline', label: t('outline.title'), checked: outlineOpen, onSelect: () => { commands.toggleOutline() } },
      { type: 'sep' as const },
    ] : []),
    fullWidthEntry(node.id, fullWidth.full, t('menu.fullWidth')),
    { type: 'sep' },
    ...(isDb ? [] : [{ id: 'new', label: t('menu.new'), onSelect: () => { commands.openDialog('templates', node.id) } }]),
    { id: 'move', label: t('menu.move'), onSelect: () => { commands.openDialog('move') } },
    { id: 'dup', label: t('menu.duplicate'), onSelect: duplicate },
    {
      id: 'fav',
      label: t(node.fav === true ? 'sidebar.unfavorite' : 'sidebar.favorite'),
      onSelect: () => {
        setActionError(null)
        void commands.run('toggleDocFav', { id: node.id, fav: node.fav !== true }).then((outcome) => {
          if (!outcome.ok) setActionError(outcome.key)
        })
      },
    },
    ...(isPage ? [{ id: 'history', label: t('menu.history'), onSelect: () => { commands.openDialog('history') } }] : []),
    { id: 'savetpl', label: t('menu.saveTemplate'), onSelect: () => { commands.openDialog('saveTemplate') } },
    { id: 'tplm', label: t('menu.manageTemplates'), onSelect: () => { commands.openDialog('manageTemplates') } },
    { id: 'impexp', label: t('menu.importExport'), onSelect: () => { commands.openDialog('importExport') } },
    { id: 'trash', label: t('menu.trash'), onSelect: () => { commands.openDialog('trash') } },
    // The page's only list of favorite pages: the sidebar tree shows the page hierarchy alone.
    ...(favorites.length === 0 ? [] : [
      { type: 'sep' as const },
      { type: 'label' as const, label: t('sidebar.favorites') },
      ...favorites.map((doc): kit.MenuEntry => ({ id: `fav:${doc.id}`, label: doc.title, checked: doc.id === node.id, role: 'menuitemradio', onSelect: () => { commands.select(doc.id) } })),
    ]),
    { type: 'sep' },
    { id: 'delete', label: t('menu.delete'), danger: true, onSelect: () => { commands.openDialog('delete') } },
  ]
  const saveNotice = !isPage || save === 'idle' ? null
    : save === 'error' ? (
      <span className={css.row} data-doc-saved="error" role="alert">
        <span className={css.nbError}>{t(saveError ?? 'save.failed')}</span>
        <Button variant="ghost" size="xs" onClick={() => { void commands.retrySave() }}>{t('retry')}</Button>
      </span>
    ) : (
      <span className={css.caption} data-doc-saved={save} aria-live="polite">
        {t(save === 'saving' ? 'saving' : save === 'conflict' ? 'conflict.short' : 'saved')}
      </span>
    )
  return (
    <div className={css.topslot}>
      {actionError !== null && <span className={css.nbError} role="alert">{t(actionError)}</span>}
      {saveNotice}
      {!isPage ? null : <IconButton icon={MessageSquare} label={t('comments.title')} pressed={model.ui.commentsOpen} onClick={() => { commands.toggleComments() }} />}
      <IconButton icon={Share2} label={t(limited ? 'share.access' : 'share')} onClick={() => { commands.openDialog('share') }} />
      <Menu align="end" label={t('menu.label')}
        trigger={p => <IconButton ref={p.ref} icon={Ellipsis} label={t('menu.label')} aria-expanded={p.open} onClick={p.onClick} />}
        items={limited ? menuItems.filter(item => !('id' in item) || !writes.has(item.id)) : menuItems} />
    </div>
  )
}
