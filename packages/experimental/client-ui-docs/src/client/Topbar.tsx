/**
 * Page actions in the shell top bar while the Docs panel is selected:
 * save state, outline, source mode, comments, Share, and the page menu.
 * Every non-database document (including legacy `folder` docs) exposes full page controls.
 */
import { useSyncExternalStore, type ReactNode } from 'react'
import { Code2, FileText, ListTree, MessageSquare, MoreHorizontal, Share2 } from 'lucide-react'
import { kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { DocsController, DocsModel } from './controller.ts'
import type { DocsT } from './locales.ts'
import css from './Docs.module.css'

const { IconButton, Menu, fullWidthEntry, usePageFullWidth } = kit

const COMPACT_TOPBAR_QUERY = '(max-width: 480px)'

function subscribeCompactTopbar(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const media = window.matchMedia(COMPACT_TOPBAR_QUERY)
  media.addEventListener('change', onStoreChange)
  return () => { media.removeEventListener('change', onStoreChange) }
}

function getCompactTopbar(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(COMPACT_TOPBAR_QUERY).matches
    : false
}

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
  const compact = useSyncExternalStore(subscribeCompactTopbar, getCompactTopbar, () => false)
  if (!isDocsPanelId(panel) || model.status !== 'ready' || node === undefined) return null
  const { save, outlineOpen, sourceMode } = model.ui
  const isDb = node.kind === 'db'
  const isPage = !isDb
  const duplicate = (): void => {
    void commands.duplicate(node, `${node.title} ${t('menu.copySuffix')}`).then((outcome) => {
      if (outcome.ok) commands.select((outcome.value as { readonly id: string }).id)
    })
  }
  const menuItems: kit.MenuEntry[] = [
    ...(compact && isPage ? [
      { id: 'mode', label: t(sourceMode ? 'mode.blocks' : 'mode.source'), onSelect: () => { commands.toggleSourceMode() } },
      { id: 'outline', label: t('outline.title'), onSelect: () => { commands.toggleOutline() } },
      { id: 'comments', label: t('comments.title'), onSelect: () => { commands.toggleComments() } },
      { type: 'sep' as const },
    ] : []),
    fullWidthEntry(node.id, fullWidth.full, t('menu.fullWidth')),
    { type: 'sep' },
    ...(isDb ? [] : [{ id: 'new', label: t('menu.new'), onSelect: () => { commands.openDialog('templates', node.id) } }]),
    { id: 'move', label: t('menu.move'), onSelect: () => { commands.openDialog('move') } },
    { id: 'dup', label: t('menu.duplicate'), onSelect: duplicate },
    ...(isPage ? [
      { id: 'history', label: t('menu.history'), onSelect: () => { commands.openDialog('history') } },
      { id: 'savetpl', label: t('menu.saveTemplate'), onSelect: () => { commands.openDialog('saveTemplate') } },
      { id: 'tplm', label: t('menu.manageTemplates'), onSelect: () => { commands.openDialog('manageTemplates') } },
    ] : []),
    { id: 'impexp', label: t('menu.importExport'), onSelect: () => { commands.openDialog('importExport') } },
    { id: 'trash', label: t('menu.trash'), onSelect: () => { commands.openDialog('trash') } },
    { type: 'sep' },
    { id: 'delete', label: t('menu.delete'), danger: true, onSelect: () => { commands.openDialog('delete') } },
  ]
  return (
    <div className={css.topslot}>
      {!isPage ? null : <span className={css.caption} data-doc-saved="" aria-live="polite">{t(save === 'saving' ? 'saving' : save === 'conflict' ? 'conflict.short' : 'saved')}</span>}
      {!isPage || compact ? null : (
        <Button
          className={css.modeToggle}
          variant="ghost"
          size="sm"
          icon={sourceMode ? <FileText size={16} /> : <Code2 size={16} />}
          aria-label={t(sourceMode ? 'mode.blocks' : 'mode.source')}
          onClick={() => { commands.toggleSourceMode() }}
        >
          <span className={css.topslotLabel}>{t(sourceMode ? 'mode.blocks' : 'mode.source')}</span>
        </Button>
      )}
      {!isPage || compact ? null : <IconButton icon={ListTree} label={t('outline.title')} pressed={outlineOpen} onClick={() => { commands.toggleOutline() }} />}
      {!isPage || compact ? null : <IconButton icon={MessageSquare} label={t('comments.title')} pressed={model.ui.commentsOpen} onClick={() => { commands.toggleComments() }} />}
      <Button
        className={css.shareButton}
        variant="secondary"
        size="sm"
        icon={<Share2 size={16} />}
        aria-label={t('share')}
        onClick={() => { commands.openDialog('share') }}
      >
        <span className={css.topslotLabel}>{t('share')}</span>
      </Button>
      <Menu align="end" label={t('menu.label')}
        trigger={p => <IconButton ref={p.ref} icon={MoreHorizontal} label={t('menu.more')} aria-expanded={p.open} onClick={p.onClick} />}
        items={menuItems} />
    </div>
  )
}
