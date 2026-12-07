/**
 * Docs sidebar navigation replacing legacy SpaceSidebar: Space section, Favorites, recursive doc/database tree,
 * row hover actions, and Trash entry.
 * @module @moonweaveai/cantilune-experimental-client-ui-docs/DocsSidebar
 */

import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Copy, MoreHorizontal, Pencil, Plus, Star, Trash2 } from 'lucide-react'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type {} from '@moonweaveai/cantilune-client-ui-sidebar/client'
import type { PropsRuntime, SnapshotSelectorHook } from '@moonweaveai/cantilune-client-ui-slots'
import type { DocsController, DocsModel } from './controller.ts'
import type { DocsT } from './locales.ts'
import { isDocsPanelId } from './Topbar.tsx'
import { buildTree, docIcon, type TreeNode } from './tree.ts'
import type { DocEntity } from './types.ts'
import css from './Docs.module.css'

const { I, Menu } = lab

/** Props of {@link DocsSidebar}. */
export interface DocsSidebarProps extends Pick<PropsRuntime<'sidebar.navigation'>, 'wide'> {
  readonly t: DocsT
  readonly commands: DocsController
  readonly useModel: SnapshotSelectorHook<DocsModel>
  readonly usePanel: SnapshotSelectorHook<{ readonly activePanelId: string | null }>
  readonly spaceName: () => string
  readonly onSelectPanel: () => void
}

/**
 * Render the Space docs navigation tree in the sidebar.
 * @param props - sidebar width, model/panel hooks, commands, and panel selector.
 * @returns the collapsible Space docs tree, or null when collapsed to icon rail.
 */
export function DocsSidebar(props: DocsSidebarProps): ReactNode {
  const { wide, t, commands, useModel, usePanel, spaceName, onSelectPanel } = props
  const model = useModel(current => current)
  const isDocsPanel = usePanel(info => isDocsPanelId(info.activePanelId))
  const [sectionOpen, setSectionOpen] = useState(true)
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({})
  const [renaming, setRenaming] = useState<{ readonly id: string; readonly value: string } | null>(null)
  const [favSelected, setFavSelected] = useState(false)
  if (!wide) return null

  const live = model.docs.filter(doc => doc.trashed !== true)
  const favorites = live.filter(doc => doc.fav === true).toSorted((a, b) => a.order - b.order || a.title.localeCompare(b.title))
  const tree = buildTree(model.docs, { stopAtDatabase: true })
  const activeId = isDocsPanel ? model.ui.docId : null
  const trashedCount = model.docs.filter(doc => doc.trashed === true && doc.trashedWith === doc.id).length

  const openDoc = (id: string): void => {
    commands.select(id)
    onSelectPanel()
  }

  const openCreate = (parentId: string | null): void => {
    commands.openDialog('templates', parentId)
    onSelectPanel()
  }

  const commitRename = (doc: DocEntity, next: string): void => {
    setRenaming(null)
    const trimmed = next.trim()
    if (trimmed === '' || trimmed === doc.title) return
    void commands.run('renameDoc', { id: doc.id, title: trimmed })
  }

  const toggleExpand = (id: string): void => {
    setExpanded(prev => ({ ...prev, [id]: !(prev[id] ?? true) }))
  }

  const renderNode = (node: TreeNode, depth: number, reserveChev: boolean): ReactNode => {
    const { doc, children } = node
    const hasKids = children.length > 0
    const childReserveChev = children.some(child => child.children.length > 0)
    const isOpen = expanded[doc.id] ?? (depth < 2)
    const selected = activeId === doc.id && !(favSelected && doc.fav === true)
    const isRenaming = renaming?.id === doc.id
    return (
      <div key={doc.id} role="treeitem" aria-expanded={hasKids ? isOpen : undefined} aria-selected={selected}>
        <div
          className={css.sideRow}
          data-sel={selected || undefined}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => { if (!isRenaming) { setFavSelected(false); openDoc(doc.id) } }}
        >
          {(hasKids || reserveChev) && (
            <button
              type="button"
              className={css.sideChev}
              data-has={hasKids || undefined}
              tabIndex={hasKids ? 0 : -1}
              aria-label={doc.title}
              onClick={(event) => { event.stopPropagation(); if (hasKids) toggleExpand(doc.id) }}
            >
              {hasKids ? (isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : null}
            </button>
          )}
          <span className={css.sideIcon}>{docIcon(doc, 14)}</span>
          {isRenaming ? (
            <input
              autoFocus
              className={css.sideRename}
              value={renaming.value}
              aria-label={t('sidebar.rename')}
              onClick={(event) => { event.stopPropagation() }}
              onChange={(event) => { setRenaming({ id: doc.id, value: event.target.value }) }}
              onBlur={() => { commitRename(doc, renaming.value) }}
              onKeyDown={(event) => {
                // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 signals IME composition on WebKit/Electron.
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'Enter') { event.preventDefault(); commitRename(doc, renaming.value) }
                if (event.key === 'Escape') { event.preventDefault(); setRenaming(null) }
              }}
            />
          ) : (
            <span className={`${css.sideLabel} ${css.trunc}`}>{doc.title}</span>
          )}
          {!isRenaming && (
            <span className={css.sideActs} onClick={(event) => { event.stopPropagation() }}>
              {doc.kind !== 'db' && (
                <button
                  type="button"
                  className={css.sideActBtn}
                  aria-label={t('sidebar.newChild')}
                  title={t('sidebar.newChild')}
                  onClick={() => { openCreate(doc.id) }}
                >
                  <Plus size={12} />
                </button>
              )}
              <Menu
                align="end"
                label={t('sidebar.more')}
                trigger={p => (
                  <button
                    ref={p.ref}
                    type="button"
                    className={css.sideActBtn}
                    aria-label={t('sidebar.more')}
                    aria-haspopup="menu"
                    aria-expanded={p.open}
                    onClick={p.onClick}
                  >
                    <MoreHorizontal size={12} />
                  </button>
                )}
                items={[
                  { id: 'rename', label: t('sidebar.rename'), icon: Pencil, onSelect: () => { setRenaming({ id: doc.id, value: doc.title }) } },
                  {
                    id: 'dup',
                    label: t('sidebar.duplicate'),
                    icon: Copy,
                    onSelect: () => {
                      void commands.duplicate(doc, `${doc.title} ${t('menu.copySuffix')}`).then((outcome) => {
                        if (outcome.ok) openDoc((outcome.value as { readonly id: string }).id)
                      })
                    },
                  },
                  {
                    id: 'fav',
                    label: t(doc.fav === true ? 'sidebar.unfavorite' : 'sidebar.favorite'),
                    icon: Star,
                    onSelect: () => { void commands.run('toggleDocFav', { id: doc.id, fav: doc.fav !== true }) },
                  },
                  { type: 'sep' },
                  {
                    id: 'trash',
                    label: t('sidebar.moveToTrash'),
                    icon: Trash2,
                    danger: true,
                    onSelect: () => { void commands.run('deleteDoc', { id: doc.id }) },
                  },
                ]}
              />
            </span>
          )}
        </div>
        {hasKids && isOpen && <div role="group">{children.map(child => renderNode(child, depth + 1, childReserveChev))}</div>}
      </div>
    )
  }

  const hasContent = favorites.length > 0 || tree.length > 0
  const resolvedSpaceName = spaceName().trim()
  const spaceLabel = resolvedSpaceName === '' ? t('sidebar.spaceUnnamed') : t('sidebar.space', { name: resolvedSpaceName })
  const trashTitle = trashedCount > 0 ? `${t('sidebar.trash')} (${trashedCount})` : t('sidebar.trash')
  return (
    <section className={css.sideSection} aria-label={spaceLabel}>
      <div className={css.sideHead}>
        <button type="button" className={css.sideHeadBtn} aria-expanded={sectionOpen} onClick={() => { setSectionOpen(v => !v) }}>
          <span className={css.trunc}>{spaceLabel}</span>
          <span className={css.sideHeadChev} data-open={sectionOpen}><I icon={ChevronRight} size={11} /></span>
        </button>
        <div className={css.sideHeadActs}>
          <button
            type="button"
            className={`${css.sideHeadActBtn} ${css.sideHeadTrashBtn}`}
            data-has-count={trashedCount > 0 || undefined}
            aria-label={trashTitle}
            title={trashTitle}
            onClick={() => { commands.openDialog('trash'); onSelectPanel() }}
          >
            <Trash2 size={13} strokeWidth={1.6} />
            {trashedCount > 0 ? <span className={css.sideTrashBadge}>{trashedCount}</span> : null}
          </button>
          <button
            type="button"
            className={css.sideHeadActBtn}
            aria-label={t('sidebar.newPage')}
            title={t('sidebar.newPage')}
            onClick={() => { openCreate(null) }}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>
      {sectionOpen && hasContent && (
        <div className={css.sideBody}>
          {favorites.length > 0 && (
            <div className={css.sideGroup}>
              <div className={css.sideSubhead}>{t('sidebar.favorites')}</div>
              {favorites.map(doc => (
                <button
                  key={`fav:${doc.id}`}
                  type="button"
                  className={css.sideRow}
                  data-sel={(favSelected && activeId === doc.id) || undefined}
                  style={{ paddingLeft: 8 }}
                  onClick={() => { setFavSelected(true); openDoc(doc.id) }}
                >
                  <span className={css.sideIcon}>{docIcon(doc, 14)}</span>
                  <span className={`${css.sideLabel} ${css.trunc}`}>{doc.title}</span>
                </button>
              ))}
            </div>
          )}
          <div role="tree" className={css.sideTree}>
            {tree.map(node => renderNode(node, 0, tree.some(item => item.children.length > 0)))}
          </div>
        </div>
      )}
    </section>
  )
}
