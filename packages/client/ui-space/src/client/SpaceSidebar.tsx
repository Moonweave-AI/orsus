/** Space and project trees sharing the application's global navigation column. */
import { useState } from 'react'
import { Button, Input, Menu, Modal, Tooltip, IconFolderOpenOutlineRegular, IconPlusOutlineRegular,
  IconEllipsisOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { MenuEntry } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceInjected } from './index.ts'
import { NavigationSection } from './SpaceNavigation.tsx'
import { SpaceProjectTree } from './SpaceProjectTree.tsx'
import { ordinaryNavigationPages } from './ordinary-navigation.ts'
import css from './SpaceSidebar.module.css'

/**
 * Render the authorized page tree and linked projects alongside Work.
 * @param props - sidebar geometry, shared space state, and navigation commands.
 * @returns the two navigation sections, or their compact rail action.
 */
export function SpaceSidebar({ wide, expandSidebar, useSpace, actions, t, navigate, openPage }:
Pick<PropsRuntime<'sidebar.navigation'>, 'wide' | 'expandSidebar'>
& Pick<SpaceInjected, 'useSpace' | 'actions' | 't' | 'navigate' | 'openPage'>) {
  const screen = useSpace(value => value)
  const [menuOpen, setMenuOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [spaceTitle, setSpaceTitle] = useState('')
  if (!wide) return <Tooltip label={t('shell.team')}><button type="button" className={css.rail}
    aria-label={t('shell.team')} onClick={expandSidebar}><IconFolderOpenOutlineRegular size={18} /></button></Tooltip>
  const pages = ordinaryNavigationPages(screen.snapshot).filter(page => page.kind !== 'agent')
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
      <NavigationSection title={t('shell.team')} pages={pages} screen={screen} actions={actions} t={t}
        onOpen={openPage} onCreated={created} />
    </div>
    <SpaceProjectTree screen={screen} actions={actions} t={t} active={screen.contentNavigation?.destination === 'mounts'}
      onOpen={() => { navigate('mounts') }} onManage={() => { navigate('project-management') }} />
    <Modal open={createOpen} title={t('create.title')} closeLabel={t('confirm.cancel')}
      onClose={() => { setCreateOpen(false) }}><form className={css.createForm} onSubmit={(event) => {
        event.preventDefault()
        void actions.createSpace(spaceTitle).then((success) => {
          if (!success) return
          setCreateOpen(false); setSpaceTitle(''); created()
        })
      }}><Input aria-label={t('create.placeholder')} placeholder={t('create.placeholder')} value={spaceTitle}
          onChange={(event) => { setSpaceTitle(event.target.value) }} required />
        <Button type="submit" variant="primary" disabled={spaceTitle.trim() === ''}>{t('create.action')}</Button></form></Modal>
  </nav>
}
