/** Space selection and the current Space's compact navigation tree. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Button, ErrorBar, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconDatabaseOutlineRegular, IconDeliverDocRegular, IconEditOutlineRegular, IconFolderCloseRegular,
  IconFolderOpenOutlineRegular, IconLinkOutlineRegular, IconPlusOutlineRegular, IconSettingsOutlineRegular,
  IconTrashOutlineRegular, IconUsersOutlineRegular, Input, Menu, MenuItemButton, Modal, Tag, Tooltip, TreeRow, useTreeKeys,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SpaceInjected } from './index.ts'
import { SpaceIdentityTile } from './SpaceSettings.tsx'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import { spaceDirectory, type SpaceDirectoryPage } from './ordinary-navigation.ts'
import { displayPageTitle } from './page-title.ts'
import css from './SpaceSidebar.module.css'

const HASH_JOIN_RE = /^#\/join\/([A-Za-z0-9_-]{6,128})$/u

function readHashJoinToken(): string {
  if (typeof window === 'undefined') return ''
  return HASH_JOIN_RE.exec(window.location.hash)?.[1] ?? ''
}

type SwitcherProps = Pick<SpaceInjected, 'useSpace' | 'actions' | 't' | 'navigate'> & { readonly wide: boolean }

/**
 * Name the current Space in the page header, where the sidebar's own switcher is out of view.
 * @param props - the Space snapshot hook.
 * @returns the Space name, or nothing while no active Space is selected.
 */
export function SpaceRootCrumb({ useSpace }: Pick<SpaceInjected, 'useSpace'>): ReactNode {
  const title = useSpace(value => value.spaces.find(space => space.id === value.spaceId && !space.archived)?.title)
  return title === undefined ? null : <small className={css.rootCrumb}>{title}</small>
}

/**
 * Select active Spaces and open the Space directory, creation wizard, members, or settings.
 * @param props - sidebar width, current Space snapshot and navigation actions.
 * @returns the sidebar Space switcher.
 */
export function SpaceSwitcher({ wide, useSpace, actions, t, navigate }: SwitcherProps): ReactNode {
  const screen = useSpace(value => value)
  const [open, setOpen] = useState(false)
  const [joinOpen, setJoinOpen] = useState(false)
  const [joinInput, setJoinInput] = useState('')
  const [joinBusy, setJoinBusy] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  const spaces = screen.spaces.filter(space => !space.archived)
  const current = spaces.find(space => space.id === screen.spaceId)
  const name = current?.title ?? t('create.title')
  const loadedSnapshot = screen.snapshot
  const viewerRoleFor = (spaceId: string): 'owner' | 'admin' | 'member' | 'guest' | undefined => {
    if (loadedSnapshot?.space.id !== spaceId) return undefined
    const activeMembers = loadedSnapshot.members.filter(member => member.status === 'active')
    if (screen.actorId !== null) {
      return activeMembers.find(member => member.principalId === screen.actorId)?.role
    }
    return activeMembers.find(member => member.role === 'owner')?.role
  }
  const factsFor = (spaceId: string): string | null => {
    if (loadedSnapshot?.space.id !== spaceId) return null
    const pages = loadedSnapshot.pages.filter(page =>
      page.lifecycle === 'active' && page.kind !== 'task' && page.organizationRole !== 'folder').length
    const members = loadedSnapshot.members.filter(member => member.status === 'active').length
    return t('space.cardFacts', {
      pages: t(pages === 1 ? 'space.cardFacts.pages.one' : 'space.cardFacts.pages', { count: pages }),
      members: t(members === 1 ? 'space.cardFacts.members.one' : 'space.cardFacts.members', { count: members }),
    })
  }
  const acceptJoinToken = useCallback(async (rawToken: string, fromHash = false): Promise<void> => {
    const token = rawToken.trim()
    if (token === '' || typeof fetch !== 'function') return
    setJoinBusy(true)
    setJoinError(null)
    try {
      const response = await fetch('/api/space-peer.join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
      })
      if (response.status === 401) {
        setJoinInput(token)
        setJoinError(t('space.joinSpaceSignInRequired'))
        setJoinOpen(true)
        return
      }
      if (!response.ok) {
        setJoinInput(token)
        setJoinError(t('space.joinSpaceInvalid'))
        if (fromHash) setJoinOpen(true)
        return
      }
      const parsed: unknown = await response.json()
      const joinedSpaceId = typeof parsed === 'object' && parsed !== null && 'joined' in parsed
        && typeof (parsed as { joined?: { spaceId?: unknown } }).joined?.spaceId === 'string'
        ? (parsed as { joined: { spaceId: string } }).joined.spaceId
        : undefined
      if (typeof window !== 'undefined' && HASH_JOIN_RE.test(window.location.hash)) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
      }
      setJoinOpen(false)
      setJoinInput('')
      if (joinedSpaceId !== undefined) {
        await actions.selectSpace(joinedSpaceId)
      }
    } catch {
      setJoinInput(token)
      setJoinError(t('space.joinSpaceInvalid'))
      if (fromHash) setJoinOpen(true)
    } finally {
      setJoinBusy(false)
    }
  }, [actions, t])
  useEffect(() => {
    const checkHash = (): void => {
      const token = readHashJoinToken()
      if (token !== '') void acceptJoinToken(token, true)
    }
    checkHash()
    if (typeof window === 'undefined') return undefined
    window.addEventListener('hashchange', checkHash)
    return () => { window.removeEventListener('hashchange', checkHash) }
  }, [acceptJoinToken])
  const choose = (destination: 'create' | 'members-invite' | 'settings' | 'all'): void => {
    setOpen(false)
    if (destination === 'members-invite' && typeof document !== 'undefined') {
      const peopleNav = document.querySelector<HTMLElement>('[data-nav-panel="people"], [data-panel-id="people"], a[href="#/org"]')
      if (peopleNav !== null) {
        window.location.hash = '#/org/invite'
        return
      }
    }
    navigate(destination)
  }
  return <>
    <Menu open={open} onClose={() => { setOpen(false) }} portal align="start" listClassName={css.switcherMenu}
      anchor={<button type="button" className={css.switcher} data-compact={!wide || undefined}
        aria-label={t('space.switcher', { name })} aria-haspopup="menu" aria-expanded={open}
        title={wide ? undefined : name} onClick={() => { setOpen(value => !value) }}>
        <SpaceIdentityTile icon={current?.settings.icon} size={16} />
        {wide && <>
          <span className={css.switcherText}><strong>{name}</strong></span>
          <IconChevronDownOutlineRegular size={14} className={css.switcherChevron} />
        </>}
      </button>}
    >
      <div className={css.menuLabel}>{t('space.spacesLabel')}</div>
      {spaces.map((space) => {
        const active = space.id === current?.id
        const facts = factsFor(space.id)
        const role = viewerRoleFor(space.id)
        return (
          <button
            key={space.id}
            type="button"
            role="menuitemradio"
            aria-checked={active}
            className={css.spaceCard}
            data-active={active || undefined}
            onClick={() => {
              setOpen(false)
              void actions.selectSpace(space.id)
            }}
          >
            <SpaceIdentityTile icon={space.settings.icon} size={16} />
            <span className={css.spaceCardBody}>
              <span className={css.spaceCardName}>{space.title}</span>
              {facts !== null && <span className={css.spaceCardMeta}>{facts}</span>}
            </span>
            {role !== undefined && <Tag tone="neutral">{t(`role.${role}`)}</Tag>}
            {active && <span className={css.menuCheck}><IconCheckOutlineRegular size={14} /></span>}
          </button>
        )
      })}
      <div className={css.menuSep} role="separator" />
      <MenuItemButton icon={<IconPlusOutlineRegular size={14} />} onSelect={() => { choose('create') }}>
        {t('create.title')}
      </MenuItemButton>
      <MenuItemButton icon={<IconLinkOutlineRegular size={14} />} onSelect={() => {
        setOpen(false)
        setJoinError(null)
        setJoinOpen(true)
      }}>
        {t('space.joinSpace')}
      </MenuItemButton>
      <MenuItemButton icon={<IconUsersOutlineRegular size={14} />} onSelect={() => { choose('members-invite') }}>
        {t('space.inviteMembers')}
      </MenuItemButton>
      {current !== undefined && (
        <MenuItemButton icon={<IconSettingsOutlineRegular size={14} />} onSelect={() => { choose('settings') }}>
          {t('settings.heading')}
        </MenuItemButton>
      )}
      <MenuItemButton icon={<IconEditOutlineRegular size={14} />} onSelect={() => { choose('all') }}>
        {t('space.manageSpaces')}
      </MenuItemButton>
    </Menu>
    {joinOpen && (
      <Modal open title={t('space.joinSpaceTitle')} description={t('space.joinSpaceDesc')} closeLabel={t('confirm.cancel')}
        onClose={() => { if (!joinBusy) { setJoinOpen(false); setJoinError(null) } }}
        footer={<>
          <Button size="sm" variant="ghost" disabled={joinBusy} onClick={() => { setJoinOpen(false); setJoinError(null) }}>
            {t('confirm.cancel')}
          </Button>
          <Button size="sm" variant="primary" disabled={joinBusy || joinInput.trim() === ''} onClick={() => { void acceptJoinToken(joinInput) }}>
            {t(joinBusy ? 'space.joinSpaceBusy' : 'space.joinSpaceSubmit')}
          </Button>
        </>}>
        <form onSubmit={(event) => { event.preventDefault(); void acceptJoinToken(joinInput) }}>
          <Input data-modal-autofocus aria-label={t('space.joinSpaceInput')} placeholder={t('space.joinSpacePlaceholder')}
            value={joinInput} disabled={joinBusy} onChange={(event) => { setJoinInput(event.target.value); setJoinError(null) }} />
          {joinError !== null && <ErrorBar onDismiss={() => { setJoinError(null) }}>{joinError}</ErrorBar>}
        </form>
      </Modal>
    )}
  </>
}

/**
 * Render the current Space's folders, documents, and databases as one recursive tree.
 * @param props - sidebar width, authorized Space data, persisted folding and navigation callbacks.
 * @returns the Space section of expanded navigation.
 */
export function SpaceSidebar({
  wide, usePanelInfo, useSpace, useSpaceTree, actions, t, navigate, openPage, setSpaceTreeOpen, setSpaceBranchOpen,
}:
Pick<PropsRuntime<'sidebar.navigation'>, 'wide'>
& Partial<Pick<PropsRuntime<'sidebar.navigation'>, 'usePanelInfo'>>
& Pick<SpaceInjected, 'useSpace' | 'useSpaceTree' | 'actions' | 't' | 'navigate' | 'openPage' | 'setSpaceTreeOpen' | 'setSpaceBranchOpen'>): ReactNode {
  const spaceActive = usePanelInfo === undefined ? true : usePanelInfo(info => info.activePanelId === 'spaces')
  const screen = useSpace(value => value)
  const treeKeys = useTreeKeys()
  const open = useSpaceTree(value => value.open)
  const openBranches = useSpaceTree(value => value.openBranches)
  const closedBranches = useSpaceTree(value => value.closedBranches)
  const current = screen.spaces.find(space => space.id === screen.spaceId && !space.archived)
  if (!wide || current === undefined) return null
  const snapshot = screen.snapshot?.space.id === current.id ? screen.snapshot : null
  const { documents, databases } = spaceDirectory(snapshot)
  const treePages = [...documents, ...databases]
  const pageById = new Map(treePages.map(page => [page.id, page]))
  const childrenByParent = new Map<string | null, SpaceDirectoryPage[]>()
  for (const page of treePages) {
    const parentKey = page.parentId !== null && pageById.has(page.parentId) ? page.parentId : null
    const siblings = childrenByParent.get(parentKey)
    if (siblings === undefined) childrenByParent.set(parentKey, [page])
    else siblings.push(page)
  }
  const roots = childrenByParent.get(null) ?? []
  const trashed = snapshot?.pages.filter(page => page.lifecycle === 'trashed').length ?? 0
  const reading = spaceActive && (screen.surface ?? 'page') === 'page'
  const activeAncestors = new Set<string>()
  if (reading && screen.pageId !== null) {
    let cursor = pageById.get(screen.pageId)?.parentId ?? null
    while (cursor !== null && !activeAncestors.has(cursor)) {
      activeAncestors.add(cursor)
      cursor = pageById.get(cursor)?.parentId ?? null
    }
  }
  const create = (parentId: string | null): void => {
    void actions.createPage('content', '', parentId).then((created) => {
      if (!created) return
      if (parentId !== null) setSpaceBranchOpen(parentId, true)
      navigate('page')
    })
  }
  const row = (page: SpaceDirectoryPage, depth: number, branch: { readonly expanded: boolean } | null = null): ReactNode => {
    const title = displayPageTitle(page.title, t('page.new'))
    const isFolder = page.kind === 'organization' && page.organizationRole === 'folder'
    const icon = page.icon !== null
      ? <SpaceIconValue value={page.icon} size={14} />
      : page.organizationRole === 'database'
        ? <IconDatabaseOutlineRegular size={14} />
        : isFolder
          ? (branch?.expanded === true ? <IconFolderOpenOutlineRegular size={14} /> : <IconFolderCloseRegular size={14} />)
          : <IconDeliverDocRegular size={14} />
    return <TreeRow name={title} depth={depth} kind={branch === null ? 'leaf' : 'branch'} expanded={branch?.expanded ?? false}
      selected={reading && screen.pageId === page.id} toggleLabel={t(branch?.expanded === true ? 'nav.collapse' : 'nav.expand', { title })}
      icon={icon}
      onOpen={() => { openPage(page.id) }}
      {...(branch === null ? {} : { onToggle: () => { setSpaceBranchOpen(page.id, !branch.expanded) } })} />
  }
  const add = (page: SpaceDirectoryPage): ReactNode => snapshot?.creatableParentPageIds.includes(page.id) === true
    && <button type="button" className={css.add} aria-label={t('space.treeAddChild', { title: displayPageTitle(page.title, t('page.new')) })}
      title={t('space.treeAddChild', { title: displayPageTitle(page.title, t('page.new')) })} onClick={() => { create(page.id) }}>
      <IconPlusOutlineRegular size={14} />
    </button>
  const renderNode = (page: SpaceDirectoryPage, depth: number, seen: ReadonlySet<string>): ReactNode => {
    if (seen.has(page.id)) return null
    const children = childrenByParent.get(page.id) ?? []
    const isFolder = page.kind === 'organization' && page.organizationRole === 'folder'
    const isBranch = isFolder || children.length > 0
    const expanded = openBranches.includes(page.id)
      ? true
      : closedBranches.includes(page.id)
        ? false
        : activeAncestors.has(page.id)
    const nextSeen = new Set(seen)
    nextSeen.add(page.id)
    return <li key={page.id}>
      <div className={css.item}>
        {row(page, depth, isBranch ? { expanded } : null)}
        {add(page)}
      </div>
      {isBranch && expanded && children.length > 0 && (
        <ul className={css.rows}>{children.map(child => renderNode(child, depth + 1, nextSeen))}</ul>
      )}
    </li>
  }
  return <nav className={css.sections} aria-label={t('nav.label')}>
    <section className={css.section} aria-label={current.title}>
      <div className={css.head}>
        <button type="button" className={css.treeToggle} aria-expanded={open} onClick={() => { setSpaceTreeOpen(!open) }}>
          {open ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
          <span>{t('space.treeTitle', { name: current.title })}</span>
        </button>
        {snapshot?.canCreateRoot === true && <Tooltip label={t('page.new')} portal><button type="button" className={css.iconButton}
          aria-label={t('page.new')} onClick={() => { create(null) }}><IconPlusOutlineRegular size={14} /></button></Tooltip>}
      </div>
      {open && <ul className={css.rows} onKeyDown={treeKeys}>
        {roots.map(page => renderNode(page, 0, new Set()))}
        {trashed > 0 && <li className={css.trashItem}><div className={css.item}>
          <button type="button" className={`${css.entry} ${css.trashEntry}`} aria-current={spaceActive && screen.surface === 'trash' ? 'page' : undefined}
            onClick={() => { navigate('trash') }}>
            <IconTrashOutlineRegular size={14} /><span>{t('space.pageTrash')}</span><span className={css.count}>{trashed}</span>
          </button>
        </div></li>}
      </ul>}
    </section>
  </nav>
}
