/** Compact space navigation, with stable page identities and explicit management destinations. */
import { useState } from 'react'
import {
  Button,
  Input,
  Menu,
  Modal,
  Tooltip,
  IconArchiveOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconDatabaseOutlineRegular,
  IconDeliverDocRegular,
  IconEllipsisOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconNewChatOutlineRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  IconSettingsOutlineRegular,
  IconTrashOutlineRegular,
  IconUsersOutlineRegular,
  IconLinkOutlineRegular,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/dsh-client-ui-primitives'
import type { PageRecord } from '@moonweaveai/dsh-api-space-controller/types'
import type { SpaceActions, SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import { SpaceProjectTree } from './SpaceProjectTree.tsx'
import { ordinaryNavigationPages } from './ordinary-navigation.ts'
import css from './SpaceNavigation.module.css'

import type { SpaceDestination } from './navigation.ts'

/** Navigation data and callbacks supplied by the workspace panel. */
export interface SpaceNavigationProps {
  readonly screen: SpaceScreen
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly destination: SpaceDestination | 'page'
  readonly onNavigate: (destination: SpaceDestination) => void
  readonly onOpenPage: (pageId: string) => void
  readonly onPageCreated: () => void
  readonly onStartChat: () => void
  readonly onManageProjects: () => void
}

type Page = PageRecord & { id: string }
const PAGE_DRAG = 'application/x-cantilune-space-page'

/**
 * Render the page tree and contextual actions without exposing management forms in the reading surface.
 * @param props - current space, authorized pages, and navigation commands.
 * @returns the independently scrollable space navigation.
 */
export function SpaceNavigation({
  screen,
  actions,
  t,
  destination,
  onNavigate,
  onOpenPage: openPage,
  onPageCreated: pageCreated,
  onStartChat,
  onManageProjects,
}: SpaceNavigationProps) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const onOpenPage = (pageId: string): void => {
    setMobileOpen(false)
    openPage(pageId)
  }
  const onPageCreated = (): void => {
    setMobileOpen(false)
    pageCreated()
  }
  const [newOpen, setNewOpen] = useState(false)
  const [spacesOpen, setSpacesOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [spaceTitle, setSpaceTitle] = useState('')
  const pages = ordinaryNavigationPages(screen.snapshot)
  const recentPages = (screen.snapshot?.recentVisits ?? [])
    .flatMap((visit) => {
      const page = pages.find(candidate => candidate.id === visit.pageId)
      return page === undefined ? [] : [page]
    })
    .slice(0, 5)
  const agents = screen.snapshot?.agents ?? []
  const agentPages = new Set(agents.map(agent => agent.pageId))
  const privatePages = new Set(
    screen.snapshot?.pageMeta.filter(meta => meta.audience === 'private').map(meta => meta.pageId),
  )
  const unread =
    screen.snapshot?.notices.filter(notice => notice.readAt === null && notice.archivedAt === null)
      .length ?? 0
  const select = (target: SpaceDestination): void => {
    setMobileOpen(false)
    onNavigate(target)
  }
  const create = async (kind: string): Promise<void> => {
    setNewOpen(false)
    if (kind === 'external' || kind === 'agent') {
      select(kind)
      return
    }
    if (kind === 'database') await actions.createDatabase(t('database.title'), t('database.status'), t('due'))
    else
      await actions.createPage(
        kind === 'task' ? 'task' : 'content',
        t(kind === 'task' ? 'task.new' : kind === 'meeting' ? 'entry.meeting' : 'page.new'),
      )
    onPageCreated()
  }
  const newItems: MenuEntry[] = [
    { id: 'page', label: t('page.new'), icon: <IconDeliverDocRegular size={16} /> },
    { id: 'task', label: t('task.new'), icon: <IconChecklistOutlineRegular size={16} /> },
    { id: 'database', label: t('database.new'), icon: <IconDatabaseOutlineRegular size={16} /> },
    { type: 'separator', id: 'creations' },
    { id: 'agent', label: t('agent.new'), icon: <IconAgentPresetOutlineRegular size={16} /> },
    { id: 'meeting', label: t('entry.meeting'), icon: <IconDeliverDocRegular size={16} /> },
    { id: 'external', label: t('external.new'), icon: <IconLinkOutlineRegular size={16} /> },
  ]
  return (
    <aside className={css.navigation} aria-label={t('nav.label')} data-expanded={mobileOpen}>
      <button
        type="button"
        className={css.mobileToggle}
        aria-label={t('nav.label')}
        aria-expanded={mobileOpen}
        onClick={() => { setMobileOpen(value => !value) }}
      >
        <IconFolderOpenOutlineRegular size={16} />
        <span>{screen.snapshot?.space.title}</span>
        <IconChevronDownOutlineRegular size={14} />
      </button>
      <div className={css.topline}>
        <button
          type="button"
          className={css.inbox}
          onClick={() => {
            select('inbox')
          }}
          data-active={destination === 'inbox'}
        >
          <IconArchiveOutlineRegular size={15} />
          <span>{t('shell.inbox')}</span>
          {unread > 0 && <span className={css.count}>{unread}</span>}
        </button>
        <Menu
          open={newOpen}
          portal
          onClose={() => {
            setNewOpen(false)
          }}
          items={newItems}
          onSelect={(kind) => {
            void create(kind)
          }}
          anchor={
            <button
              type="button"
              className={css.newButton}
              onClick={() => {
                setNewOpen(value => !value)
              }}
              aria-expanded={newOpen}
            >
              <IconPlusOutlineRegular size={15} />
              {t('new.menu')}
            </button>
          }
        />
      </div>
      <nav className={css.primary}>
        <button
          type="button"
          className={css.navButton}
          data-active={destination === 'search'}
          onClick={() => {
            select('search')
          }}
        >
          <IconSearchOutlineRegular size={16} />
          <span>{t('search')}</span>
        </button>
        <button
          type="button"
          className={css.navButton}
          data-active={destination === 'home'}
          onClick={() => {
            select('home')
          }}
        >
          <IconFolderOpenOutlineRegular size={16} />
          <span>{t('entry.home')}</span>
        </button>
        <button type="button" className={css.navButton} onClick={onStartChat}>
          <IconNewChatOutlineRegular size={16} />
          <span>{t('entry.chat')}</span>
        </button>
        <button
          type="button"
          className={css.navButton}
          onClick={() => {
            void create('meeting')
          }}
        >
          <IconDeliverDocRegular size={16} />
          <span>{t('entry.meeting')}</span>
        </button>
      </nav>
      <div className={css.scroll}>
        <SpaceProjectTree screen={screen} actions={actions} t={t} active={destination === 'mounts'}
          onOpen={() => { select('mounts') }} onManage={() => { setMobileOpen(false); onManageProjects() }} />
        {recentPages.length > 0 && (
          <NavigationSection
            title={t('shell.recent')}
            pages={recentPages}
            screen={screen}
            actions={actions}
            t={t}
            onOpen={onOpenPage}
            onCreated={onPageCreated}
            flat
          />
        )}
        {pages.some(page => page.favorite) && (
          <NavigationSection
            title={t('shell.favorites')}
            pages={pages.filter(page => page.favorite)}
            screen={screen}
            actions={actions}
            t={t}
            onOpen={onOpenPage}
            onCreated={onPageCreated}
            flat
          />
        )}
        <NavigationSection
          title={t('nav.agents')}
          pages={pages.filter(page => agentPages.has(page.id))}
          screen={screen}
          actions={actions}
          t={t}
          onOpen={onOpenPage}
          onCreated={onPageCreated}
        />
        <NavigationSection
          title={t('shell.team')}
          pages={pages.filter(page => !agentPages.has(page.id) && !privatePages.has(page.id))}
          screen={screen}
          actions={actions}
          t={t}
          onOpen={onOpenPage}
          onCreated={onPageCreated}
        />
        <NavigationSection
          title={t('shell.private')}
          pages={pages.filter(page => !agentPages.has(page.id) && privatePages.has(page.id))}
          screen={screen}
          actions={actions}
          t={t}
          onOpen={onOpenPage}
          onCreated={onPageCreated}
        />
        <button
          type="button"
          className={`${css.navButton} ${css.addPage}`}
          onClick={() => {
            void create('page')
          }}
        >
          <IconPlusOutlineRegular size={15} />
          <span>{t('page.new')}</span>
        </button>
      </div>
      <div className={css.footer}>
        <button
          type="button"
          className={css.navButton}
          data-active={destination === 'tasks'}
          onClick={() => {
            select('tasks')
          }}
        >
          <IconChecklistOutlineRegular size={16} />
          <span>{t('task.overview')}</span>
        </button>
        <div className={css.utilities}>
          <button
            type="button"
            onClick={() => {
              select('templates')
            }}
          >
            {t('shell.templates')}
          </button>
          <button
            type="button"
            onClick={() => {
              select('help')
            }}
          >
            {t('help.entry')}
          </button>
          <button
            type="button"
            onClick={() => {
              select('trash')
            }}
          >
            {t('trash.heading')}
          </button>
        </div>
        <Menu
          open={spacesOpen}
          portal
          side="top"
          onClose={() => {
            setSpacesOpen(false)
          }}
          selectedId={screen.spaceId ?? undefined}
          items={[
            ...screen.spaces.map(space => ({ id: space.id, label: space.title })),
            { type: 'separator', id: 'space-management' },
            { id: '$members', label: t('nav.members'), icon: <IconUsersOutlineRegular size={16} /> },
            { id: '$mounts', label: t('mounts.heading'), icon: <IconFolderOpenOutlineRegular size={16} /> },
            { id: '$settings', label: t('settings.heading'), icon: <IconSettingsOutlineRegular size={16} /> },
            { type: 'separator', id: 'space-create' },
            { id: '$new', label: t('create.title'), icon: <IconPlusOutlineRegular size={16} /> },
          ]}
          onSelect={(id) => {
            setSpacesOpen(false)
            if (id === '$new') setCreateOpen(true)
            else if (id === '$members') select('members')
            else if (id === '$mounts') select('mounts')
            else if (id === '$settings') select('settings')
            else {
              void actions.selectSpace(id)
              onPageCreated()
            }
          }}
          anchor={
            <button
              type="button"
              className={css.spaceButton}
              aria-label={t('shell.switch')}
              aria-expanded={spacesOpen}
              onClick={() => {
                setSpacesOpen(value => !value)
              }}
            >
              <span className={css.spaceIcon}>{screen.snapshot?.space.title.slice(0, 1)}</span>
              <span>{screen.snapshot?.space.title}</span>
              <IconChevronDownOutlineRegular size={14} />
            </button>
          }
        />
      </div>
      <Modal
        open={createOpen}
        title={t('create.title')}
        closeLabel={t('confirm.cancel')}
        onClose={() => {
          setCreateOpen(false)
        }}
      >
        <form
          className={css.createForm}
          onSubmit={(event) => {
            event.preventDefault()
            void actions.createSpace(spaceTitle).then((created) => {
              if (!created) return
              setCreateOpen(false)
              setSpaceTitle('')
              onPageCreated()
            })
          }}
        >
          <Input
            aria-label={t('create.placeholder')}
            placeholder={t('create.placeholder')}
            value={spaceTitle}
            onChange={(event) => {
              setSpaceTitle(event.target.value)
            }}
            required
          />
          <Button type="submit" variant="primary" disabled={spaceTitle.trim() === ''}>
            {t('create.action')}
          </Button>
        </form>
      </Modal>
    </aside>
  )
}

/**
 * Render a collapsible authorized page tree with its existing page actions.
 * @param props - pages, selection, localized copy, and page operations.
 * @returns the section and nested page rows.
 */
export function NavigationSection({
  title,
  pages,
  screen,
  actions,
  t,
  onOpen,
  onCreated,
  flat = false,
}: {
  title: string
  pages: readonly Page[]
  screen: SpaceScreen
  actions: SpaceActions
  t: SpaceTranslate
  onOpen: (id: string) => void
  onCreated: () => void
  flat?: boolean
}) {
  const [collapsed, setCollapsed] = useState(false)
  const ids = new Set(pages.map(page => page.id))
  const roots = flat
    ? pages
    : pages
      .filter(page => page.parentId === null || !ids.has(page.parentId))
      .sort((a, b) => a.orderKey.localeCompare(b.orderKey))
  return (
    <section className={css.section}>
      <button
        type="button"
        className={css.sectionTitle}
        aria-expanded={!collapsed}
        onClick={() => {
          setCollapsed(value => !value)
        }}
      >
        <span>{title}</span>
        {collapsed ? (
          <IconChevronRightOutlineRegular size={12} />
        ) : (
          <IconChevronDownOutlineRegular size={12} />
        )}
      </button>
      {!collapsed &&
        roots.map(page => (
          <TreeRow
            key={page.id}
            page={page}
            pages={flat ? [] : pages}
            selected={screen.pageId}
            creatableParentPageIds={screen.snapshot?.creatableParentPageIds ?? []}
            actions={actions}
            t={t}
            onOpen={onOpen}
            onCreated={onCreated}
          />
        ))}
      {!collapsed && roots.length === 0 && <p className={css.empty}>{t('nav.empty')}</p>}
    </section>
  )
}

function TreeRow({
  page,
  pages,
  creatableParentPageIds,
  selected,
  actions,
  t,
  onOpen,
  onCreated,
}: {
  page: Page
  pages: readonly Page[]
  creatableParentPageIds: readonly string[]
  selected: string | null
  actions: SpaceActions
  t: SpaceTranslate
  onOpen: (id: string) => void
  onCreated: () => void
}) {
  const [expanded, setExpanded] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dragOver, setDragOver] = useState<'before' | 'inside' | 'after' | null>(null)
  const siblings = pages.filter(item => item.parentId === page.parentId).sort((a, b) => a.orderKey.localeCompare(b.orderKey))
  const siblingIndex = siblings.findIndex(item => item.id === page.id)
  const children = pages
    .filter(item => item.parentId === page.id)
    .sort((a, b) => a.orderKey.localeCompare(b.orderKey))
  const addChild = async (): Promise<void> => {
    const created = await actions.createPage('content', t('page.new'), page.id)
    if (!created) return
    setExpanded(true)
    onCreated()
  }
  return (
    <div className={css.branch}>
      <div
        className={css.pageRow}
        data-active={selected === page.id}
        data-drop={dragOver}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes(PAGE_DRAG)) {
            event.preventDefault()
            const rect = event.currentTarget.getBoundingClientRect()
            const position = (event.clientY - rect.top) / rect.height
            setDragOver(position < 0.25 ? 'before' : position > 0.75 ? 'after' : 'inside')
          }
        }}
        onDragLeave={() => {
          setDragOver(null)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragOver(null)
          const id = event.dataTransfer.getData(PAGE_DRAG)
          if (id === '' || id === page.id) return
          if (dragOver === 'before') void actions.nest(id, page.parentId, page.id)
          else if (dragOver === 'after') void actions.nest(id, page.parentId, siblings[siblingIndex + 1]?.id ?? null)
          else void actions.nest(id, page.id)
        }}
      >
        <button
          type="button"
          className={css.disclosure}
          aria-label={t(expanded ? 'nav.collapse' : 'nav.expand', { title: page.title })}
          aria-expanded={expanded}
          disabled={children.length === 0}
          onClick={() => {
            setExpanded(value => !value)
          }}
        >
          {children.length > 0 &&
            (expanded ? (
              <IconChevronDownOutlineRegular size={12} />
            ) : (
              <IconChevronRightOutlineRegular size={12} />
            ))}
        </button>
        <button
          type="button"
          className={css.pageLink}
          aria-current={selected === page.id ? 'page' : undefined}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(PAGE_DRAG, page.id)
          }}
          onClick={() => {
            onOpen(page.id)
          }}
        >
          <span className={css.pageIcon}>
            {(page.icon ? <SpaceIconValue value={page.icon} size={16} /> : null) ??
              (page.kind === 'agent' ? (
                <IconAgentPresetOutlineRegular size={15} />
              ) : page.kind === 'task' ? (
                <IconChecklistOutlineRegular size={15} />
              ) : page.organizationRole === 'database' ? (
                <IconDatabaseOutlineRegular size={15} />
              ) : page.kind === 'organization' ? (
                <IconFolderOpenOutlineRegular size={15} />
              ) : (
                <IconDeliverDocRegular size={15} />
              ))}
          </span>
          <span className={css.pageName}>{page.title}</span>
        </button>
        <span className={css.rowActions}>
          <Tooltip label={t('shell.child')} portal>
            <button
              type="button"
              className={css.iconButton}
              aria-label={t('shell.child')}
              onClick={() => {
                void addChild()
              }}
            >
              <IconPlusOutlineRegular size={13} />
            </button>
          </Tooltip>
          <Menu
            open={menuOpen}
            portal
            onClose={() => {
              setMenuOpen(false)
            }}
            items={[
              { id: 'open', label: t('nav.open'), icon: <IconDeliverDocRegular size={15} /> },
              { id: 'child', label: t('shell.child'), icon: <IconPlusOutlineRegular size={15} /> },
              ...(creatableParentPageIds.includes(page.id) ? [{ id: 'task', label: t('task.child'),
                icon: <IconChecklistOutlineRegular size={15} /> }] : []),
              { type: 'separator', id: 'page-actions' },
              { id: 'trash', label: t('trash'), danger: true, icon: <IconTrashOutlineRegular size={15} /> },
            ]}
            onSelect={(id) => {
              setMenuOpen(false)
              if (id === 'child') void addChild()
              else if (id === 'task') void actions.createPage('task', t('task.new'), page.id).then((created) => {
                if (created) { setExpanded(true); onCreated() }
              })
              else if (id === 'trash') void actions.trash(page.id)
              else onOpen(page.id)
            }}
            anchor={
              <button
                type="button"
                className={css.iconButton}
                aria-label={t('page.menu')}
                aria-expanded={menuOpen}
                onClick={() => {
                  setMenuOpen(value => !value)
                }}
              >
                <IconEllipsisOutlineRegular size={13} />
              </button>
            }
          />
        </span>
      </div>
      {expanded && children.length > 0 && (
        <div className={css.children}>
          {children.map(child => (
            <TreeRow
              key={child.id}
              page={child}
              pages={pages}
              selected={selected}
              creatableParentPageIds={creatableParentPageIds}
              actions={actions}
              t={t}
              onOpen={onOpen}
              onCreated={onCreated}
            />
          ))}
        </div>
      )}
    </div>
  )
}
