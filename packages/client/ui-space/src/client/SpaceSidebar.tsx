/** Space selection and the current Space's compact navigation tree. */
import { useState, type ReactNode } from 'react'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconDatabaseOutlineRegular, IconDeliverDocRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular,
  IconSettingsOutlineRegular, IconTrashOutlineRegular, Menu, Tooltip, TreeRow, useTreeKeys,
  type MenuEntry,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceInjected } from './index.ts'
import { SpaceIdentityTile } from './SpaceSettings.tsx'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import { spaceDirectory, type SpaceDirectoryPage } from './ordinary-navigation.ts'
import { displayPageTitle } from './page-title.ts'
import css from './SpaceSidebar.module.css'

type SwitcherProps = Pick<SpaceInjected, 'useSpace' | 'actions' | 't' | 'navigate'> & { readonly wide: boolean }

/**
 * Name the Space that owns the shown page as the first breadcrumb.
 * @param props - the Space snapshot hook.
 * @returns the Space title, or nothing while no active Space is selected.
 */
export function SpaceRootCrumb({ useSpace }: Pick<SpaceInjected, 'useSpace'>): ReactNode {
  const title = useSpace(value => value.spaces.find(space => space.id === value.spaceId && !space.archived)?.title)
  return title === undefined ? null : <span className={css.rootCrumb} title={title}>{title}</span>
}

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
      {wide && <><span className={css.switcherText}><strong>{name}</strong></span><IconChevronDownOutlineRegular size={14} /></>}
    </button>} />
}

/**
 * Render the current Space's documents and databases as one tree.
 * @param props - sidebar width, authorized Space data, persisted folding and navigation callbacks.
 * @returns the Space section of expanded navigation.
 */
export function SpaceSidebar({ wide, useSpace, useSpaceTree, actions, t, navigate, openPage, setSpaceTreeOpen, setSpaceBranchOpen }:
Pick<PropsRuntime<'sidebar.navigation'>, 'wide'>
& Pick<SpaceInjected, 'useSpace' | 'useSpaceTree' | 'actions' | 't' | 'navigate' | 'openPage' | 'setSpaceTreeOpen' | 'setSpaceBranchOpen'>): ReactNode {
  const screen = useSpace(value => value)
  const treeKeys = useTreeKeys()
  const open = useSpaceTree(value => value.open)
  const closedBranches = useSpaceTree(value => value.closedBranches)
  const current = screen.spaces.find(space => space.id === screen.spaceId && !space.archived)
  if (!wide || current === undefined) return null
  const snapshot = screen.snapshot?.space.id === current.id ? screen.snapshot : null
  const { documents, databases } = spaceDirectory(snapshot)
  const documentIds = new Set(documents.map(page => page.id))
  const roots = documents.filter(page => page.parentId === null || !documentIds.has(page.parentId))
  const trashed = snapshot?.pages.filter(page => page.lifecycle === 'trashed').length ?? 0
  const reading = (screen.surface ?? 'page') === 'page'
  const create = (parentId: string | null): void => {
    void actions.createPage('content', '', parentId).then((created) => {
      if (!created) return
      if (parentId !== null) setSpaceBranchOpen(parentId, true)
      navigate('page')
    })
  }
  const row = (page: SpaceDirectoryPage, child = false, branch: { readonly expanded: boolean } | null = null): ReactNode => {
    const title = displayPageTitle(page.title, t('page.new'))
    return <TreeRow name={title} depth={child ? 1 : 0} kind={branch === null ? 'leaf' : 'branch'} expanded={branch?.expanded ?? false}
      selected={reading && screen.pageId === page.id} toggleLabel={t(branch?.expanded === true ? 'nav.collapse' : 'nav.expand', { title })}
      icon={page.icon !== null ? <SpaceIconValue value={page.icon} size={14} /> : page.organizationRole === 'database'
        ? <IconDatabaseOutlineRegular size={14} /> : <IconDeliverDocRegular size={14} />}
      onOpen={() => { openPage(page.id) }}
      {...(branch === null ? {} : { onToggle: () => { setSpaceBranchOpen(page.id, !branch.expanded) } })} />
  }
  const add = (page: SpaceDirectoryPage): ReactNode => snapshot?.creatableParentPageIds.includes(page.id) === true
    && <button type="button" className={css.add} aria-label={t('space.treeAddChild', { title: displayPageTitle(page.title, t('page.new')) })}
      title={t('space.treeAddChild', { title: displayPageTitle(page.title, t('page.new')) })} onClick={() => { create(page.id) }}>
      <IconPlusOutlineRegular size={13} />
    </button>
  return <nav className={css.sections} aria-label={t('nav.label')}>
    <section aria-label={current.title}>
      <div className={css.head}>
        <button type="button" className={css.treeToggle} aria-expanded={open} onClick={() => { setSpaceTreeOpen(!open) }}>
          {open ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
          <span>{t('space.treeTitle', { name: current.title })}</span>
        </button>
        <Tooltip label={t('space.overview')} portal><button type="button" className={css.iconButton}
          aria-label={t('space.overview')} onClick={() => { navigate('home') }}><IconFolderOpenOutlineRegular size={14} /></button></Tooltip>
        {snapshot?.canCreateRoot === true && <Tooltip label={t('page.new')} portal><button type="button" className={css.iconButton}
          aria-label={t('page.new')} onClick={() => { create(null) }}><IconPlusOutlineRegular size={14} /></button></Tooltip>}
      </div>
      {open && <ul className={css.rows} onKeyDown={treeKeys}>
        {roots.map((page) => {
          const children = documents.filter(child => child.parentId === page.id)
          const expanded = !closedBranches.includes(page.id)
          return <li key={page.id}>
            <div className={css.item}>
              {row(page, false, children.length > 0 ? { expanded } : null)}
              {add(page)}
            </div>
            {expanded && children.length > 0 && <ul className={css.rows}>{children.map(child => <li key={child.id}>
              <div className={css.item}>{row(child, true)}</div>
            </li>)}</ul>}
          </li>
        })}
        {databases.map(database => <li key={database.id}><div className={css.item}>{row(database)}</div></li>)}
        {trashed > 0 && <li><div className={css.item}>
          <button type="button" className={css.entry} aria-current={screen.surface === 'trash' ? 'page' : undefined}
            onClick={() => { navigate('trash') }}>
            <IconTrashOutlineRegular size={13} /><span>{t('space.pageTrash')}</span><span className={css.count}>{trashed}</span>
          </button>
        </div></li>}
      </ul>}
    </section>
  </nav>
}
