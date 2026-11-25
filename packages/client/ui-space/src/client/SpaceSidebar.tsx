/** Space selection and the current Space's compact navigation tree. */
import { useState, type ReactNode } from 'react'
import {
  IconCheckOutlineRegular, IconChevronsUpDownOutlineRegular, IconChevronRightOutlineRegular, IconDatabaseOutlineRegular,
  IconDeliverDocRegular, IconEllipsisOutlineRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular,
  IconSettingsOutlineRegular, Menu, Tooltip,
  type MenuEntry,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime, PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceInjected } from './index.ts'
import { SpaceIdentityTile } from './SpaceSettings.tsx'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import { ordinaryNavigationPages } from './ordinary-navigation.ts'
import css from './SpaceSidebar.module.css'

const treeLimit = 6

type SwitcherProps = Pick<SpaceInjected, 'useSpace' | 'actions' | 't' | 'navigate'> & { readonly wide: boolean }

/**
 * Select active Spaces and open the Space directory, creation wizard or settings.
 * @param props - sidebar width, current Space snapshot and navigation actions.
 * @returns the sidebar Space switcher.
 */
export function SpaceSwitcher({ wide, useSpace, actions, t, navigate }: SwitcherProps): ReactNode {
  const screen = useSpace(value => value)
  const [open, setOpen] = useState(false)
  const spaces = screen.spaces.filter(space => !space.archived)
  const current = spaces.find(space => space.id === screen.spaceId)
  const snapshot = screen.snapshot?.space.id === current?.id ? screen.snapshot : null
  const members = snapshot?.members.filter(member => member.status === 'active').length ?? 0
  const name = current?.title ?? t('create.title')
  const items: MenuEntry[] = [
    { type: 'label', id: 'label', text: t('space.label') },
    ...spaces.map(space => ({ id: `space:${space.id}`, label: space.title, icon: <span className={css.menuCheck}>
      {space.id === current?.id && <IconCheckOutlineRegular size={14} />}
    </span> })),
    { type: 'separator', id: 'directory' },
    { id: 'all', label: t('space.all') },
    { id: 'create', label: t('create.title'), icon: <IconPlusOutlineRegular size={14} /> },
    ...(current === undefined ? [] : [{ id: 'settings', label: t('settings.heading'), icon: <IconSettingsOutlineRegular size={14} /> }]),
  ]
  return <Menu open={open} onClose={() => { setOpen(false) }} items={items} portal align="start"
    onSelect={(id) => {
      setOpen(false)
      if (id === 'all' || id === 'settings' || id === 'create') navigate(id)
      else if (id.startsWith('space:')) void actions.selectSpace(id.slice(6))
    }}
    anchor={<button type="button" className={css.switcher} data-compact={!wide || undefined}
      aria-label={t('space.switcher')} aria-haspopup="menu" aria-expanded={open}
      title={wide ? undefined : name} onClick={() => { setOpen(value => !value) }}>
      <SpaceIdentityTile icon={current?.settings.icon} accent={current?.settings.accent} size={16} />
      {wide && <><span className={css.switcherText}><strong>{name}</strong>
        {current !== undefined && <span>{t('space.memberCount', { count: members })}</span>}
      </span><IconChevronsUpDownOutlineRegular size={14} /></>}
    </button>} />
}

/**
 * Render the current Space's documents, databases and contributed navigation.
 * @param props - sidebar width, authorized Space data and navigation callbacks.
 * @returns the Space section of expanded navigation.
 */
export function SpaceSidebar({ wide, useSpace, actions, t, navigate, openPage, renderSlot }:
Pick<PropsRuntime<'sidebar.navigation'>, 'wide'>
& Pick<SpaceInjected, 'useSpace' | 'actions' | 't' | 'navigate' | 'openPage'>
& PropsRenderSlots<'space.sidebar.children'>): ReactNode {
  const screen = useSpace(value => value)
  const [expanded, setExpanded] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const current = screen.spaces.find(space => space.id === screen.spaceId && !space.archived)
  if (!wide || current === undefined) return null
  const pages = ordinaryNavigationPages(screen.snapshot?.space.id === current.id ? screen.snapshot : null)
  const agents = pages.filter(page => page.kind === 'agent')
  const databases = pages.filter(page => page.organizationRole === 'database')
  const databaseIds = new Set(databases.map(page => page.id))
  const documents = pages.filter(page => page.kind === 'content' && page.organizationRole !== 'database'
    && (page.parentId === null || !databaseIds.has(page.parentId)))
  const documentIds = new Set(documents.map(page => page.id))
  const roots = documents.filter(page => page.parentId === null || !documentIds.has(page.parentId))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  const rows = roots.flatMap(page => [{ page, depth: 0 }, ...documents.filter(child => child.parentId === page.id)
    .map(child => ({ page: child, depth: 1 }))]).slice(0, treeLimit)
  const row = (page: (typeof pages)[number], depth: number): ReactNode => <button type="button" key={page.id}
    className={css.entry} data-depth={depth} aria-current={screen.pageId === page.id ? 'page' : undefined}
    onClick={() => { openPage(page.id) }}>
    {page.icon !== null ? <SpaceIconValue value={page.icon} size={14} /> : page.organizationRole === 'database'
      ? <IconDatabaseOutlineRegular size={14} /> : <IconDeliverDocRegular size={14} />}
    <span>{page.title}</span>
  </button>
  const navigationItems: MenuEntry[] = [
    { id: 'page', label: t('page.new'), disabled: !screen.snapshot?.canCreateRoot }, { id: 'databases', label: t('space.homeDatabases') },
    { id: 'external', label: t('external.new') },
    { type: 'separator', id: 'navigate' },
    { id: 'search', label: t('search') }, { id: 'home', label: t('entry.home') },
    { id: 'inbox', label: t('shell.inbox') }, { id: 'tasks', label: t('task.overview') },
    { id: 'templates', label: t('shell.templates') }, { id: 'trash', label: t('trash.heading') },
    { id: 'members', label: t('nav.members') }, { id: 'mounts', label: t('mounts.heading') },
    { id: 'project-management', label: t('project.attach') },
    { id: 'settings', label: t('settings.heading') }, { id: 'help', label: t('help.entry') },
    ...(agents.length === 0 ? [] : [{ id: 'agents', label: t('nav.agents'), submenu: agents.map(page => ({
      id: `agent:${page.id}`, label: page.title,
    })) }]),
  ]
  return <nav className={css.sections} aria-label={t('nav.label')}>
    <section aria-label={current.title}>
      <div className={css.header}>{t('space.label')}</div>
      <div className={css.spaceHead}>
        <button type="button" className={css.spaceRow} aria-expanded={expanded} onClick={() => {
          setExpanded(value => !value)
        }}>
          <IconChevronRightOutlineRegular size={14} className={expanded ? css.open : undefined} />
          <span>{current.title}</span>
        </button>
        <Tooltip label={t('space.label')} portal><button type="button" className={css.iconButton}
          aria-label={t('space.label')} onClick={() => { navigate('home') }}><IconFolderOpenOutlineRegular size={14} /></button></Tooltip>
      </div>
      {expanded && <div className={css.children}>
        <div className={css.spaceHead}>
          <div className={css.header}>{t('space.homePages')}</div>
          {screen.snapshot?.canCreateRoot && <Tooltip label={t('page.new')} portal>
            <button className={css.iconButton} type="button" aria-label={t('page.new')} onClick={() => {
              void actions.createPage('content', t('page.new')).then((created) => { if (created) navigate('page') })
            }}><IconPlusOutlineRegular size={14} /></button>
          </Tooltip>}
          <Menu open={menuOpen} onClose={() => { setMenuOpen(false) }} items={navigationItems} portal align="end"
            onSelect={(id) => {
              setMenuOpen(false)
              if (id === 'page') void actions.createPage('content', t('page.new')).then((created) => { if (created) navigate('page') })
              else if (id.startsWith('agent:')) openPage(id.slice(6))
              else if (id === 'databases' || id === 'external' || id === 'search' || id === 'tasks' || id === 'templates' || id === 'trash'
              || id === 'home' || id === 'inbox' || id === 'project-management'
              || id === 'members' || id === 'mounts' || id === 'settings' || id === 'help') navigate(id)
            }}
            anchor={<Tooltip label={t('page.menu')} portal><button type="button" className={css.iconButton}
              aria-expanded={menuOpen} aria-label={t('page.menu')} onClick={() => { setMenuOpen(value => !value) }}>
              <IconEllipsisOutlineRegular size={15} /></button></Tooltip>} />
        </div>
        {rows.map(item => row(item.page, item.depth))}
        <button type="button" className={css.more} onClick={() => { navigate('pages') }}>
          {documents.length > treeLimit ? t('space.allPages', { count: documents.length }) : t('space.homePages')}
        </button>
        {databases.length > 0 && <div className={css.header}>{t('space.homeDatabases')}</div>}
        {databases.map(database => row(database, 0))}
      </div>}
      {expanded && renderSlot('space.sidebar.children', { spaceId: current.id })}
    </section>
  </nav>
}
