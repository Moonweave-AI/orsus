/** Space and project trees sharing the application's global navigation column. */
import { useState } from 'react'
import { Menu, Tooltip, IconFolderOpenOutlineRegular, IconPlusOutlineRegular,
  IconEllipsisOutlineRegular, IconChevronRightOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime, PropsRenderSlots } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceInjected } from './index.ts'
import { NavigationSection } from './SpaceNavigation.tsx'
import { SpaceCreationDialog } from './SpaceCreationWizard.tsx'
import { SpaceProjectTree } from './SpaceProjectTree.tsx'
import { ordinaryNavigationPages } from './ordinary-navigation.ts'
import css from './SpaceSidebar.module.css'

/**
 * Render the authorized page tree and linked projects alongside Work.
 * @param props - sidebar geometry, shared space state, and navigation commands.
 * @returns the two navigation sections, or their compact rail action.
 */
export function SpaceSidebar({ wide, expandSidebar, useSpace, actions, t, navigate, openPage, renderSlot }:
Pick<PropsRuntime<'sidebar.navigation'>, 'wide' | 'expandSidebar'>
& Pick<SpaceInjected, 'useSpace' | 'actions' | 't' | 'navigate' | 'openPage'>
& PropsRenderSlots<'space.sidebar.children'>) {
  const screen = useSpace(value => value)
  const [menuOpen, setMenuOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  if (!wide) return <Tooltip label={t('shell.team')}><button type="button" className={css.rail}
    aria-label={t('shell.team')} onClick={expandSidebar}><IconFolderOpenOutlineRegular size={18} /></button></Tooltip>
  const allPages = ordinaryNavigationPages(screen.snapshot)
  const pages = allPages.filter(page => page.kind !== 'agent')
  const agents = allPages.filter(page => page.kind === 'agent')
  const created = (): void => { navigate('page') }
  const items: MenuEntry[] = [
    { id: 'new-page', label: t('page.new') }, { id: 'new-task', label: t('task.new') },
    { id: 'new-database', label: t('database.new') }, { id: 'external', label: t('external.new') },
    { type: 'separator', id: 'navigation' },
    { id: 'search', label: t('search') }, { id: 'home', label: t('entry.home') },
    { id: 'inbox', label: t('shell.inbox') }, { id: 'tasks', label: t('task.overview') },
    { id: 'templates', label: t('shell.templates') }, { id: 'trash', label: t('trash.heading') },
    { id: 'members', label: t('nav.members') }, { id: 'settings', label: t('settings.heading') },
    { id: 'help', label: t('help.entry') },
    { type: 'separator', id: 'spaces' },
    ...screen.spaces.map(space => ({ id: `space:${space.id}`, label: space.title })),
    { id: 'new-space', label: t('create.title') },
  ]
  return <nav className={css.sections} aria-label={t('nav.label')}>
    <header className={css.header}><span>{t('nav.workspaces')}</span>
      <Tooltip label={t('create.title')} portal><button type="button" className={css.iconButton}
        aria-label={t('create.title')} onClick={() => { setCreateOpen(true) }}><IconPlusOutlineRegular size={14} /></button></Tooltip>
    </header>
    {screen.spaces.map((space) => {
      const selected = screen.spaceId === space.id
      const expanded = selected && !folded.has(space.id)
      return <section key={space.id} className={css.space} aria-label={space.title}>
        <button type="button" className={css.spaceRow} aria-expanded={expanded} onClick={() => {
          if (!selected) { setFolded(current => new Set([...current].filter(id => id !== space.id))); void actions.selectSpace(space.id) }
          else setFolded((current) => {
            const next = new Set(current)
            if (next.has(space.id)) next.delete(space.id)
            else next.add(space.id)
            return next
          })
        }}><IconFolderOpenOutlineRegular size={16} /><span>{space.title}</span>
          <IconChevronRightOutlineRegular size={12} className={expanded ? css.open : undefined} /></button>
        {expanded && <div className={css.children}>
          <SpaceProjectTree screen={screen} actions={actions} t={t} active={screen.contentNavigation?.destination === 'mounts'}
            onOpen={() => { navigate('mounts') }} onManage={() => { navigate('project-management') }} />
          {renderSlot('space.sidebar.children', { spaceId: space.id })}
          <div className={css.pages}>
            <div className={css.sectionActions}>
              <Tooltip label={t('page.new')} portal><button type="button" className={css.iconButton}
                aria-label={t('page.new')} onClick={() => { void actions.createPage('content', t('page.new')).then(created) }}>
                <IconPlusOutlineRegular size={14} /></button></Tooltip>
              <Menu open={menuOpen} onClose={() => { setMenuOpen(false) }} portal items={items}
                onSelect={(id) => {
                  setMenuOpen(false)
                  if (id === 'new-space') setCreateOpen(true)
                  else if (id.startsWith('space:')) void actions.selectSpace(id.slice(6)).then(created)
                  else if (id === 'new-page' || id === 'new-task') void actions.createPage(id === 'new-task' ? 'task' : 'content',
                    t(id === 'new-task' ? 'task.new' : 'page.new')).then(created)
                  else if (id === 'new-database') void actions.createDatabase(t('database.title'), t('database.status'), t('due')).then(created)
                  else if (id === 'search' || id === 'home' || id === 'inbox' || id === 'tasks' || id === 'templates'
                    || id === 'trash' || id === 'members' || id === 'settings' || id === 'help' || id === 'external') navigate(id)
                }} anchor={<Tooltip label={t('page.menu')} portal><button type="button" className={css.iconButton}
                  aria-label={t('page.menu')} aria-expanded={menuOpen} onClick={() => { setMenuOpen(value => !value) }}>
                  <IconEllipsisOutlineRegular size={14} /></button></Tooltip>} />
            </div>
            <NavigationSection title={t('nav.pages')} pages={pages} screen={screen} actions={actions} t={t}
              onOpen={openPage} onCreated={created} />
          </div>
          {agents.length > 0 && <NavigationSection title={t('nav.agents')} pages={agents} screen={screen} actions={actions} t={t}
            onOpen={openPage} onCreated={created} />}
        </div>}
      </section>
    })}
    {screen.spaces.length === 0 && <button type="button" className={css.spaceRow} onClick={() => { setCreateOpen(true) }}>
      <IconPlusOutlineRegular size={16} />{t('create.title')}</button>}
    {createOpen && <SpaceCreationDialog t={t} createSpace={actions.createSpace} onCancel={() => { setCreateOpen(false) }}
      onFinish={(destination) => { setCreateOpen(false); navigate(destination) }} />}
  </nav>
}
