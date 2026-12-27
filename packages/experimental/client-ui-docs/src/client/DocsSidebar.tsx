/**
 * Docs page tree of the sidebar's Pages section: a titled header with Trash and New page, then the recursive
 * page tree. A row shows a disclosure chevron when it has children, an open or closed folder, a page or a
 * file glyph, and reveals its New child page and More actions on hover or focus.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DocsSidebar
 */

import { useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  IconChevronRightOutlineMedium, IconFolderCloseRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular,
  IconTrashOutlineRegular, Button, kit, isComposingKey, useUnmountSave,
} from '@moonweaveai/orsus-client-ui-primitives'
import { Copy, File, FileText, Ellipsis, Pencil, Plus, Star, Table2, Trash2 } from 'lucide-react'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type { PropsRuntime, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { DocsController, DocsModel } from './controller.ts'
import type { DocsT } from './locales.ts'
import { isDocsPanelId } from './Topbar.tsx'
import { buildTree, flatten, type TreeNode } from './tree.ts'
import type { DocEntity } from './types.ts'
import css from './Docs.module.css'

const { Menu, IconButton } = kit

/** The buttons at a tree row's end. They stay shown while their menu is open, wherever the pointer is. */
function RowActions({ children }: { readonly children: (onOpenChange: (open: boolean) => void) => ReactNode }) {
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <span className={css.sideActs} data-menu-open={menuOpen || undefined} onClick={(event) => { event.stopPropagation() }}>
      {children(setMenuOpen)}
    </span>
  )
}

/** Left padding in px of a top-level sidebar row. */
export const SIDEBAR_BASE_INDENT_PX = 6

/** Indentation added per nesting level in px. */
export const SIDEBAR_DEPTH_STEP_PX = 14

/** Props of {@link DocsSidebar}. */
export interface DocsSidebarProps extends Pick<PropsRuntime<'sidebar.navigation'>, 'wide'> {
  readonly t: DocsT
  readonly commands: DocsController
  readonly useModel: SnapshotSelectorHook<DocsModel>
  readonly usePanel: SnapshotSelectorHook<{ readonly activePanelId: string | null }>
  readonly onSelectPanel: () => void
  /** Closes the narrow-window drawer after a page is opened; absent on wide windows. */
  readonly dismissDrawer?: (() => void) | undefined
  /** False for a guest or without a Space member identity: the tree only opens pages. */
  readonly canWrite?: boolean
}

/** Glyph of one row: folders follow their disclosure state, a childless page reads as a document and a table as a table. */
function rowIcon(node: TreeNode, open: boolean): ReactNode {
  if (node.children.length > 0) return open ? <IconFolderOpenOutlineRegular size={14} /> : <IconFolderCloseRegular size={14} />
  const Glyph = node.doc.kind === 'page' ? FileText : node.doc.kind === 'db' ? Table2 : File
  return <Glyph size={14} aria-hidden />
}

/**
 * Render the Space docs navigation tree in the sidebar.
 * @param props - sidebar width, model/panel hooks, commands, and panel selector.
 * @returns the Space page tree, or null when the sidebar is the icon rail.
 */
export function DocsSidebar(props: DocsSidebarProps): ReactNode {
  const { wide, t, commands, useModel, usePanel, onSelectPanel, canWrite = true } = props
  const model = useModel(current => current)
  const isDocsPanel = usePanel(info => isDocsPanelId(info.activePanelId))
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({})
  const [renaming, setRenaming] = useState<{ readonly id: string; readonly value: string } | null>(null)
  const tree = buildTree(model.docs, { stopAtDatabase: true })
  const activeId = isDocsPanel ? model.ui.docId : null
  const [revealed, setRevealed] = useState<string | null>(null)
  if (activeId !== null && activeId !== revealed) {
    const row = flatten(tree).find(item => item.node.doc.id === activeId)
    if (row !== undefined) {
      setRevealed(activeId)
      setExpanded(prev => ({ ...prev, ...Object.fromEntries(row.parents.map(parent => [parent.doc.id, true])) }))
    }
  }
  const owed = useUnmountSave()
  if (!wide) return null

  const openDoc = (id: string): void => {
    commands.select(id)
    onSelectPanel()
    props.dismissDrawer?.()
  }

  // A dialog opened from the narrow-window drawer leads to the page behind it, so the drawer closes first.
  const openCreate = (parentId: string | null): void => {
    props.dismissDrawer?.()
    commands.openDialog('templates', parentId)
    onSelectPanel()
  }

  const commitRename = (doc: DocEntity, next: string): void => {
    owed.drop()
    setRenaming(null)
    const trimmed = next.trim()
    if (trimmed === '' || trimmed === doc.title) return
    void commands.run('renameDoc', { id: doc.id, title: trimmed })
  }

  const toggleExpand = (id: string): void => {
    setExpanded(prev => ({ ...prev, [id]: prev[id] !== true }))
  }

  const onRowKey = (event: KeyboardEvent<HTMLDivElement>, id: string, hasKids: boolean, activate: () => void): void => {
    if (event.target !== event.currentTarget) return
    // Rows are rendered only inside the tree.
    const list = event.currentTarget.closest('[role=tree]') as HTMLElement
    const rows = [...list.querySelectorAll<HTMLElement>('[role=treeitem]')]
    const at = rows.indexOf(event.currentTarget)
    const open = expanded[id] === true
    if (event.key === 'ArrowDown') rows[at + 1]?.focus()
    else if (event.key === 'ArrowUp') rows[at - 1]?.focus()
    else if (event.key === 'ArrowRight' && hasKids && !open) toggleExpand(id)
    else if (event.key === 'ArrowLeft' && hasKids && open) toggleExpand(id)
    else if (event.key === 'Enter' || event.key === ' ') activate()
    else return
    event.preventDefault()
  }

  const renderRowActions = (doc: DocEntity): ReactNode => (
    <RowActions>{onOpenChange => <>
      {doc.kind !== 'db' && (
        <IconButton size="xs" icon={Plus} label={t('sidebar.newChild')} onClick={() => { openCreate(doc.id) }} />
      )}
      <Menu
        onOpenChange={onOpenChange}
        align="end"
        label={t('sidebar.more')}
        trigger={p => <IconButton ref={p.ref} size="xs" icon={Ellipsis} label={t('sidebar.more')} aria-expanded={p.open} onClick={p.onClick} />}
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
    </>}</RowActions>
  )

  const renderNode = (node: TreeNode, depth: number): ReactNode => {
    const { doc, children } = node
    const hasKids = children.length > 0
    const isOpen = expanded[doc.id] === true
    const selected = activeId === doc.id
    const isRenaming = renaming?.id === doc.id
    // A folder row discloses its children; every other row opens its page.
    const activate = (): void => {
      if (isRenaming) return
      if (doc.kind === 'folder' && hasKids) toggleExpand(doc.id)
      else openDoc(doc.id)
    }
    return (
      <div key={doc.id}>
        <div
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={hasKids ? isOpen : undefined}
          aria-selected={selected}
          tabIndex={0}
          className={css.sideRow}
          data-sel={selected || undefined}
          data-depth={depth}
          style={{ paddingLeft: SIDEBAR_BASE_INDENT_PX + depth * SIDEBAR_DEPTH_STEP_PX }}
          onClick={activate}
          onKeyDown={(event) => { onRowKey(event, doc.id, hasKids, activate) }}
        >
          <button
            type="button"
            tabIndex={-1}
            className={css.sideChev}
            data-chev-slot=""
            data-open={isOpen}
            aria-label={t('sidebar.toggle')}
            aria-expanded={hasKids ? isOpen : undefined}
            style={{ visibility: hasKids ? 'visible' : 'hidden' }}
            onClick={(event) => { event.stopPropagation(); toggleExpand(doc.id) }}
          >
            <IconChevronRightOutlineMedium size={12} />
          </button>
          <span className={css.sideIcon}>{rowIcon(node, isOpen)}</span>
          {isRenaming ? (
            <input
              autoFocus
              className={css.sideRename}
              value={renaming.value}
              aria-label={t('sidebar.rename')}
              onClick={(event) => { event.stopPropagation() }}
              onChange={(event) => {
                const value = event.target.value
                setRenaming({ id: doc.id, value })
                owed.hold(() => { commitRename(doc, value) })
              }}
              onBlur={() => { commitRename(doc, renaming.value) }}
              onKeyDown={(event) => {
                if (isComposingKey(event)) return
                if (event.key === 'Enter') { event.preventDefault(); commitRename(doc, renaming.value) }
                if (event.key === 'Escape') { event.preventDefault(); owed.drop(); setRenaming(null) }
              }}
            />
          ) : (
            <span className={`${css.sideLabel} ${css.trunc}`}>{doc.title}</span>
          )}
          {!isRenaming && doc.fav === true && <Star size={12} className={css.sideFavMark} aria-hidden="true" />}
          {!isRenaming && canWrite && renderRowActions(doc)}
        </div>
        {hasKids && isOpen && <div role="group">{children.map(child => renderNode(child, depth + 1))}</div>}
      </div>
    )
  }

  return (
    <section className={css.sideSection} aria-label={t('sidebar.pages')}>
      <div className={css.sideHead}>
        <button
          type="button"
          className={`${css.sideHeadBtn} ${css.trunc}`}
          onClick={() => { commands.select(null); onSelectPanel(); props.dismissDrawer?.() }}
        >
          {t('sidebar.pages')}
        </button>
        {canWrite && <>
          <IconButton
            icon={IconTrashOutlineRegular}
            size="xs"
            label={t('sidebar.trash')}
            onClick={() => { props.dismissDrawer?.(); commands.openDialog('trash'); onSelectPanel() }}
          />
          <IconButton icon={IconPlusOutlineRegular} size="xs" label={t('sidebar.newPage')} onClick={() => { openCreate(null) }} />
        </>}
      </div>
      {tree.length === 0 ? canWrite && (
        <Button variant="ghost" size="sm" className={css.sideEmptyNewBtn} icon={<Plus size={14} />} onClick={() => { openCreate(null) }}>
          {t('sidebar.newPage')}
        </Button>
      ) : (
        <div role="tree" aria-label={t('sidebar.pages')}>{tree.map(node => renderNode(node, 0))}</div>
      )}
    </section>
  )
}
