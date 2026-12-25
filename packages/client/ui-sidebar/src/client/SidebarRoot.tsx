/** Sidebar shell with a fixed header and account row around one navigation scrollport. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  Button, OrsusMark, Tooltip, isComposingKey, isDarwinDesktop, kit, popupSelector, IconArrowLeftOutlineRegular,
  IconCopyOutlineRegular, IconDocumentOutlineRegular, IconEllipsisOutlineRegular, IconNewChatOutlineMedium,
  IconPanelLeftOutlineRegular, IconTerminalOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import { FILES_PANEL_ID, type InjectFace, type PropsRenderSlots, type PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {
  SidebarPanelMetadata, SidebarRootComponentProps, SidebarRootInjected, SidebarSectionOwnerProps,
} from './contract/slots.ts'
import { splitNavigation } from './navigation.ts'
import { SearchButton } from './SearchButton.tsx'
import css from './SidebarRoot.module.css'

/** Wide-content unmount delay; matches the 150ms wide-content fade-out. */
const COLLAPSE_SETTLE_MS = 150

/**
 * How long the column's scrollbars stay drawn after the pointer leaves it.
 * The bar is a pointer affordance here, and hiding it on the leave event
 * itself makes it blink out while the pointer is only crossing the column's
 * edge — on the way to the conversation, or around a portalled menu.
 */
const SCROLLBAR_LINGER_MS = 2000
const SIDEBAR_SCROLL_STORAGE_KEY = 'orsus.sidebar.scrollTop.v1'
/** Main panels whose content is the Space page tree shown by the sidebar Pages section. */
const PAGE_TREE_PANELS: ReadonlySet<string> = new Set(['docs', 'docs-spaces', 'spaces'])

/** Format complete-build metadata for the local brand badge. */
function localBuildVersion(): string | undefined {
  const version = process.env.ORSUS_CLIENT_VERSION
  if (version === undefined) return undefined
  const commit = process.env.ORSUS_CLIENT_COMMIT_HASH
  return version
    + (commit === undefined ? '' : `-${commit}`)
    + (process.env.ORSUS_CLIENT_GIT_DIRTY === 'true' ? '-dirty' : '')
}

type SidebarView =
  | { readonly kind: 'main' }
  | { readonly kind: 'more' }
  | { readonly kind: 'panel'; readonly id: SidebarPanelMetadata['id'] }

type SectionTab = 'sessions' | 'pages' | 'files'

function scrollStorageKey(section: SectionTab): string {
  return `${SIDEBAR_SCROLL_STORAGE_KEY}:${section}`
}

function panelSection(panelId: SidebarPanelMetadata['id'] | null): SectionTab | undefined {
  if (panelId === null) return 'sessions'
  if (PAGE_TREE_PANELS.has(panelId)) return 'pages'
  if (panelId === FILES_PANEL_ID) return 'files'
  return undefined
}

function hasRegionContent(region: HTMLElement): boolean {
  for (const section of region.children) {
    for (const child of section.childNodes) {
      if (!(child instanceof HTMLElement) || !child.hasAttribute('data-slot') || child.childNodes.length > 0) {
        return true
      }
    }
  }
  return false
}

function isScrollRegionHidden(body: HTMLElement, region: HTMLElement): boolean {
  return Boolean(body.hidden) || Boolean(region.hidden)
    || window.getComputedStyle(body).display === 'none'
    || window.getComputedStyle(region).display === 'none'
}

type PanelRowProps =
  Pick<SidebarPanelMetadata, 'id' | 'label'>
  & Pick<SidebarSectionOwnerProps, 'wide'>
  & Pick<PropsRuntime<'sidebar'>, 'usePanelInfo'>
  & Pick<InjectFace<SidebarRootInjected>, 'selectPanel'>
  & PropsRenderSlots<'sidebar.panellist' | 'sidebar.panel.badge'>
  & { badge: boolean; hasView: boolean; onEnterView: (id: SidebarPanelMetadata['id'], source: HTMLButtonElement, viaKeyboard: boolean) => void }

/** Each panel row subscribes only to its own selection state. */
function PanelRow({ id, label, badge, hasView, wide, usePanelInfo, selectPanel, onEnterView, renderSlot }: PanelRowProps) {
  const active = usePanelInfo(info => info.activePanelId === id)
  const count = useId()
  return (
    <Tooltip label={label} delayMs={500} disabled={wide} portal>
      <button
        type="button"
        className={clsx(css.panelRow, active && css.panelActive)}
        data-panel-id={id}
        data-selected={active || undefined}
        aria-label={label}
        aria-describedby={badge ? count : undefined}
        aria-current={active ? 'page' : undefined}
        onClick={(event) => {
          if (hasView) onEnterView(id, event.currentTarget, event.detail === 0)
          else selectPanel(id)
        }}
      >
        <span className={css.panelGlyph} aria-hidden="true">
          {renderSlot('sidebar.panellist', { size: 16, active }, { only: id })}
        </span>
        {wide && (
          <span className={clsx(css.panelTitle, css.wide)}>
            {label}
          </span>
        )}
        {badge && <span id={count} className={css.panelBadge}>
          {renderSlot('sidebar.panel.badge', { wide }, { only: id })}
        </span>}
      </button>
    </Tooltip>
  )
}

/**
 * Render the sidebar column shell.
 * @param props - composed slot props (runtime share + injected callbacks, contract/slots.ts).
 * @returns the sidebar element tree.
 */
export function SidebarRoot({
  collapsed,
  width,
  onNavigate,
  drawer,
  startSession,
  toggleSidebar,
  openSearch,
  selectPanel,
  attachIconRenderer,
  usePanels,
  useNavIds,
  useShortcuts,
  useSessionTarget,
  useSearchEntry,
  useSearchRequested,
  usePanelInfo,
  t,
  renderSlot,
}: SidebarRootComponentProps) {
  useLayoutEffect(() => attachIconRenderer?.(renderSlot), [attachIconRenderer, renderSlot])
  const panels = usePanels(snapshot => snapshot)
  const navIds = useNavIds(snapshot => snapshot)
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  const newShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.new'))
  const sessionTarget = useSessionTarget(target => target)
  const searchEntry = useSearchEntry(entry => entry)
  const searchRequested = useSearchRequested(requested => requested)
  const searchShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.search'))
  const toggleLabel = collapsed ? t('toggle.open') : t('toggle.collapse')
  const { primary: primaryNav, secondary: secondaryNav } = splitNavigation(panels)
  const activePanelId = usePanelInfo(info => info.activePanelId)
  const secondaryActive = secondaryNav.some(panel => panel.id === activePanelId)
  const pagesEntryId = navIds.includes('docs-spaces') ? 'docs-spaces' : navIds.includes('spaces') ? 'spaces' : undefined
  const hasFilesEntry = navIds.includes(FILES_PANEL_ID)
  const hasFavoritesEntry = navIds.includes('favorites')
  const hasSectionSwitcher = pagesEntryId !== undefined || hasFilesEntry
  const [sidebarView, setSidebarView] = useState<SidebarView>({ kind: 'main' })
  const [sectionTab, setSectionTab] = useState<SectionTab>(() => panelSection(activePanelId) ?? 'sessions')
  const [trackedPanelId, setTrackedPanelId] = useState<SidebarPanelMetadata['id'] | null>(activePanelId)
  if (trackedPanelId !== activePanelId) {
    setTrackedPanelId(activePanelId)
    // The Conversation, the page tree and the file browser each bring their own section forward; other pages keep the choice.
    const nextSection = panelSection(activePanelId)
    if (nextSection !== undefined && nextSection !== sectionTab) setSectionTab(nextSection)
  }
  const activeSection: SectionTab = !hasSectionSwitcher
    ? 'sessions'
    : sectionTab === 'pages' && pagesEntryId !== undefined
      ? 'pages'
      : sectionTab === 'files' && hasFilesEntry
        ? 'files'
        : 'sessions'
  const [checklistHost, setChecklistHost] = useState<HTMLDivElement | null>(null)
  const backButtonRef = useRef<HTMLButtonElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const lastOriginRef = useRef<HTMLButtonElement | null>(null)
  const manualDismissedForRef = useRef<SidebarPanelMetadata['id'] | null>(null)
  const autoOpenedForRef = useRef<SidebarPanelMetadata['id'] | null>(null)
  const prevActivePanelIdRef = useRef<SidebarPanelMetadata['id'] | null>(activePanelId)
  const prevActiveViewPanelIdRef = useRef<SidebarPanelMetadata['id'] | null>(null)
  const activeViewPanelId = activePanelId !== null
    && panels.some(panel => panel.id === activePanelId && panel.hasView === true)
    ? activePanelId
    : null
  const sections = !hasSectionSwitcher ? [] : [
    { id: 'sessions' as const, label: t('sections.sessions'), Icon: IconTerminalOutlineRegular },
    ...(pagesEntryId === undefined ? [] : [{ id: 'pages' as const, label: t('sections.pages'), Icon: IconDocumentOutlineRegular }]),
    ...(hasFilesEntry ? [{ id: 'files' as const, label: t('sections.files'), Icon: IconCopyOutlineRegular }] : []),
  ]
  /** A rail section button shows its section in the expanded sidebar. */
  const openSection = (id: typeof sectionTab): void => {
    setSectionTab(id)
    setSidebarView({ kind: 'main' })
    toggleSidebar()
  }
  const openMore = (viaKeyboard: boolean): void => {
    // More is a toggle: a second press brings the list back.
    if (sidebarView.kind === 'more' && !collapsed) {
      setSidebarView({ kind: 'main' })
      return
    }
    lastOriginRef.current = moreButtonRef.current
    setSidebarView({ kind: 'more' })
    if (collapsed) toggleSidebar()
    if (viaKeyboard) window.requestAnimationFrame(() => { backButtonRef.current?.focus() })
  }
  const openPanelView = (id: SidebarPanelMetadata['id'], source: HTMLButtonElement, viaKeyboard: boolean): void => {
    lastOriginRef.current = source
    manualDismissedForRef.current = null
    setSidebarView({ kind: 'panel', id })
    if (collapsed) toggleSidebar()
    if (viaKeyboard) window.requestAnimationFrame(() => { backButtonRef.current?.focus() })
  }
  const returnHome = (viaKeyboard = true): void => {
    const previous = sidebarView
    if (previous.kind === 'panel' && activePanelId === previous.id) {
      manualDismissedForRef.current = previous.id
    }
    setSidebarView({ kind: 'main' })
    if (!viaKeyboard) return
    window.requestAnimationFrame(() => {
      const origin = lastOriginRef.current
      if (origin !== null && origin.isConnected) {
        origin.focus()
        return
      }
      if (previous.kind === 'panel') {
        column.current?.querySelector<HTMLButtonElement>(`[data-panel-id="${previous.id}"]`)?.focus()
        return
      }
      moreButtonRef.current?.focus()
    })
  }
  const openPanel = (id: SidebarPanelMetadata['id']): void => {
    selectPanel(id)
    // A destination picked from More hands the list region back to the open section.
    setSidebarView(current => current.kind === 'more' ? { kind: 'main' } : current)
    onNavigate?.()
  }
  const createSession = (): void => {
    startSession()
    onNavigate?.()
  }
  // Wide content stays mounted while the collapse animates (fading via
  // .collapsed .wide), unmounts at settle, and remounts right away on expand.
  const [settled, setSettled] = useState(collapsed)
  useEffect(() => {
    if (!collapsed) { setSettled(false); return }
    const timer = window.setTimeout(() => { setSettled(true) }, COLLAPSE_SETTLE_MS)
    return () => { window.clearTimeout(timer) }
  }, [collapsed])
  const windowsTitlebar = document.documentElement.hasAttribute('data-windows-titlebar')
  const wide = windowsTitlebar ? !collapsed : !collapsed || !settled
  // The Windows caption menus occupy the strip to the right of these controls
  // (that is what --dsw-windows-menu-start reserves), so a right-side bubble
  // lands under their text. Below the caption is the only clear side.
  const captionTooltipSide = windowsTitlebar ? 'bottom' : 'right'
  // Freeze the content at its expanded width while it fades out (collapsed
  // && wide): the sliding column then clips it instead of reflowing it. The
  // rail layout (.collapsed styles) only applies once the fade settles.
  const lastWideWidth = useRef(width)
  if (!collapsed) lastWideWidth.current = width

  // Rail-in only crossfades a live collapse: a refresh straight into the
  // collapsed state renders the rail statically (no delay-hidden icons).
  const everWide = useRef(!collapsed)
  if (!collapsed) everWide.current = true

  // Scrollbars in the column follow the pointer (.quietBars rebinds them
  // away): drawn while it is inside, and for SCROLLBAR_LINGER_MS after it
  // leaves. A pointer that returns within that window cancels the pending
  // hide rather than restarting from a hidden bar.
  const column = useRef<HTMLDivElement>(null)
  const navBody = useRef<HTMLDivElement>(null)
  const regionRef = useRef<HTMLDivElement>(null)
  const storedScrollRef = useRef<Partial<Record<SectionTab, number>>>({})
  const pendingRestoreRef = useRef<{ readonly section: SectionTab; readonly top: number } | null>(null)
  const lastScrollTopRef = useRef(0)
  const programmaticTopRef = useRef<number | null>(null)
  const sawLayoutRef = useRef(false)
  const scrolledEmptyStubRef = useRef(false)

  const readStoredScroll = (section: SectionTab): number => {
    let raw: string | null = null
    try {
      raw = window.sessionStorage.getItem(scrollStorageKey(section))
    } catch (error) {
      // Blocked sessionStorage falls back to in-memory section positions.
      void error
    }
    if (raw !== null) {
      const parsed = Number(raw)
      if (Number.isFinite(parsed) && parsed >= 0) {
        storedScrollRef.current[section] = parsed
        return parsed
      }
    }
    return storedScrollRef.current[section] ?? 0
  }

  const writeStoredScroll = (section: SectionTab, top: number): void => {
    storedScrollRef.current[section] = top
    try {
      window.sessionStorage.setItem(scrollStorageKey(section), String(top))
    } catch (error) {
      // Blocked sessionStorage only skips scroll persistence across reloads.
      void error
    }
  }

  const applyRestore = (el: HTMLDivElement, region: HTMLDivElement, section: SectionTab, target: number): boolean => {
    const hasContent = hasRegionContent(region)
    const hasLayout = el.clientHeight > 0 || el.scrollHeight > 0
    if (hasLayout) sawLayoutRef.current = true
    if (target <= 0) {
      pendingRestoreRef.current = null
      lastScrollTopRef.current = el.scrollTop
      return true
    }
    if (collapsed || !wide || isScrollRegionHidden(el, region)) return false
    if (hasLayout || sawLayoutRef.current) {
      if (!hasContent || el.clientHeight <= 0 || el.scrollHeight - el.clientHeight < target) return false
    } else if (!hasContent && !scrolledEmptyStubRef.current) {
      return false
    }
    const before = el.scrollTop
    el.scrollTop = target
    const applied = el.scrollTop
    programmaticTopRef.current = applied === before ? null : applied
    lastScrollTopRef.current = applied
    if (pendingRestoreRef.current?.section === section) pendingRestoreRef.current = null
    return true
  }
  // Before the paint, so that the page and its view in the side bar appear together.
  useLayoutEffect(() => {
    const previousPanelId = prevActivePanelIdRef.current
    prevActivePanelIdRef.current = activePanelId
    const previousViewPanelId = prevActiveViewPanelIdRef.current
    prevActiveViewPanelIdRef.current = activeViewPanelId
    if (activeViewPanelId === null) {
      autoOpenedForRef.current = null
      manualDismissedForRef.current = null
      if (previousViewPanelId !== null || previousPanelId !== activePanelId) {
        setSidebarView(current => (current.kind === 'panel' && current.id !== activePanelId ? { kind: 'main' } : current))
      }
      return
    }
    if (manualDismissedForRef.current === activeViewPanelId || autoOpenedForRef.current === activeViewPanelId) return
    autoOpenedForRef.current = activeViewPanelId
    setSidebarView({ kind: 'panel', id: activeViewPanelId })
  }, [activePanelId, activeViewPanelId])
  useEffect(() => {
    if (!wide) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isComposingKey(event)) return
      if (activeViewPanelId !== null && (event.metaKey || event.ctrlKey) && event.shiftKey && event.code === 'Backslash') {
        event.preventDefault()
        if (sidebarView.kind === 'panel' && sidebarView.id === activeViewPanelId) returnHome()
        else {
          manualDismissedForRef.current = null
          setSidebarView({ kind: 'panel', id: activeViewPanelId })
          window.requestAnimationFrame(() => { backButtonRef.current?.focus() })
        }
        return
      }
      if (sidebarView.kind === 'main' || event.key !== 'Escape') return
      if (document.querySelector(`[role="dialog"], ${popupSelector}`) !== null) return
      const target = event.target
      if (target instanceof Element && column.current?.contains(target) === true
        && target.closest('input, textarea, [contenteditable]') === null) {
        event.preventDefault()
        returnHome()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [sidebarView, activeViewPanelId, wide])
  useEffect(() => {
    // Only the mounted Session list can open its search.
    if (!searchRequested) return
    setSidebarView({ kind: 'main' })
    setSectionTab('sessions')
  }, [searchRequested])
  useEffect(() => {
    if (hasSectionSwitcher && sectionTab !== activeSection) setSectionTab(activeSection)
  }, [hasSectionSwitcher, sectionTab, activeSection])
  useLayoutEffect(() => {
    if (collapsed || !wide || sidebarView.kind !== 'main') return
    const el = navBody.current
    const region = regionRef.current
    if (el === null || region === null) return
    programmaticTopRef.current = null
    lastScrollTopRef.current = el.scrollTop
    const saved = readStoredScroll(activeSection)
    if (!applyRestore(el, region, activeSection, saved)) {
      pendingRestoreRef.current = { section: activeSection, top: saved }
    }
    const retryPending = (): void => {
      const pending = pendingRestoreRef.current
      if (pending === null || pending.section !== activeSection) return
      applyRestore(el, region, activeSection, pending.top)
    }
    const mutationObserver = new MutationObserver(retryPending)
    mutationObserver.observe(region, { childList: true, subtree: true })
    const resizeObserver = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(retryPending)
    resizeObserver?.observe(el)
    resizeObserver?.observe(region)
    return () => {
      mutationObserver.disconnect()
      resizeObserver?.disconnect()
    }
  }, [sidebarView.kind, activeSection, wide, collapsed])
  useLayoutEffect(() => {
    const pending = pendingRestoreRef.current
    if (pending === null || pending.section !== activeSection || collapsed || !wide || sidebarView.kind !== 'main') return
    const el = navBody.current
    const region = regionRef.current
    if (el !== null && region !== null) applyRestore(el, region, activeSection, pending.top)
  })
  const [pointerInside, setPointerInside] = useState(false)
  const lingerTimer = useRef<number | undefined>(undefined)
  const armLinger = (): void => {
    if (lingerTimer.current !== undefined) return
    lingerTimer.current = window.setTimeout(() => {
      lingerTimer.current = undefined
      setPointerInside(false)
    }, SCROLLBAR_LINGER_MS)
  }
  const cancelLinger = (): void => {
    window.clearTimeout(lingerTimer.current)
    lingerTimer.current = undefined
  }
  // Leaving is decided by the column's BOX, not by DOM containment, and only
  // while the bars are drawn. ui-settings renders its full-viewport panel as a
  // fixed-position DESCENDANT of this column, so a pointer moved onto that
  // panel — or onto the conversation once it closes — fires no `pointerleave`
  // here, and the bars would stay drawn over a column nobody is pointing at.
  // The element's own leave stays as the one signal geometry cannot give: a
  // pointer that leaves the window emits no further moves.
  useEffect(() => {
    if (!pointerInside) return
    const onMove = (event: PointerEvent): void => {
      const rect = column.current?.getBoundingClientRect()
      /* v8 ignore next -- the listener only exists while the column is mounted and revealed. */
      if (rect === undefined) return
      const inside = event.clientX >= rect.left && event.clientX < rect.right
        && event.clientY >= rect.top && event.clientY < rect.bottom
      if (inside) cancelLinger()
      else armLinger()
    }
    document.addEventListener('pointermove', onMove)
    return () => {
      document.removeEventListener('pointermove', onMove)
      cancelLinger()
    }
  }, [pointerInside])

  const buildVersion = localBuildVersion()

  const darwinDesktop = isDarwinDesktop()
  const toggle = (
    <Tooltip label={toggleLabel} shortcutKeys={shortcut?.keys} delayMs={500} side={captionTooltipSide} portal>
      <Button
        size="sm"
        className={clsx(css.iconButton, css.toggle)}
        aria-label={toggleLabel}
        aria-keyshortcuts={shortcut?.aria}
        data-sidebar-toggle
        onClick={() => { toggleSidebar() }}
      >
        <IconPanelLeftOutlineRegular size={16} />
        {!wide && renderSlot('sidebar.toggle.badge', {})}
      </Button>
    </Tooltip>
  )

  const renderPanelRows = (items: readonly SidebarPanelMetadata[]) => items.map(panel => (
    <PanelRow
      key={panel.id}
      id={panel.id}
      label={panel.label}
      badge={panel.badge === true}
      hasView={panel.hasView === true}
      wide={wide}
      usePanelInfo={usePanelInfo}
      selectPanel={openPanel}
      onEnterView={openPanelView}
      renderSlot={renderSlot}
    />
  ))

  return (
    <div
      ref={column}
      className={clsx(
        css.root, !wide && css.collapsed, !wide && everWide.current && css.railIn,
        collapsed && wide && css.fading, !pointerInside && css.quietBars,
      )}
      data-nav=""
      data-drawer={drawer === true || undefined}
      style={wide ? { width: collapsed ? lastWideWidth.current : width } : undefined}
      onPointerEnter={() => {
        cancelLinger()
        setPointerInside(true)
      }}
      onPointerLeave={() => { armLinger() }}
    >
      {/* macOS hiddenInset titlebar: the strip shares the row with the
          traffic lights and aligns the toggle beside them at top-left. */}
      {darwinDesktop && <div className={css.topStrip} data-window-drag>{toggle}</div>}
      <div className={css.logoRow} data-window-drag>
        {!darwinDesktop && toggle}
        {
          /* Expanded, the brand doubles as a New Session shortcut — except on
             macOS, where it stays part of the logo row's window-drag surface
             (a button would subtract itself through the global no-drag rule);
             the collapsed rail's logo is the expand toggle below instead. */
          renderSlot('sidebar.space.switcher', { wide }, { fallback: wide && (() => {
            const identity = (
              <span className={css.brandIdentity} aria-hidden="true">
                <span className={css.brandMark}>
                  {renderSlot('sidebar.brand.mark', { size: 24 }, { fallback: <OrsusMark size={24} /> })}
                </span>
                <span className={css.brandName}>
                  {renderSlot('sidebar.brand.name', {}, {
                    fallback: buildVersion === undefined
                      ? <span className={css.fallbackBrandName}>{t('brand.localBuild')}</span>
                      : (
                        <span className={css.localBuildBrand}>
                          <span className={css.localBuildTitle}>{t('brand.localBuild')}</span>
                          <span className={css.buildVersion}>{buildVersion}</span>
                        </span>
                      ),
                  })}
                </span>
              </span>
            )
            return darwinDesktop
              ? <span className={clsx(css.brand, css.wide)}>{identity}</span>
              : (
                <button
                  type="button"
                  className={clsx(css.brand, css.wide)}
                  aria-label={t('session.new.label')}
                  aria-keyshortcuts={newShortcut?.aria}
                  onClick={createSession}
                >
                  {identity}
                </button>
              )
          })() })
        }
      </div>

      <div className={css.quickRow} data-sidebar-actions>
        <Tooltip label={t('session.new.label')} shortcutKeys={newShortcut?.keys} delayMs={500} side={captionTooltipSide} portal>
          <button
            type="button"
            className={clsx(css.iconButton, css.newSession)}
            aria-label={t('session.new.label')}
            aria-keyshortcuts={newShortcut?.aria}
            onClick={createSession}
          >
            <IconNewChatOutlineMedium size={16} />
            {wide && <span className={css.newSessionLabel}>{t('session.new.label')}</span>}
            {wide && sessionTarget !== undefined && (
              <span className={css.newSessionTarget} title={sessionTarget.path}>{sessionTarget.label}</span>
            )}
          </button>
        </Tooltip>
        {renderSlot('sidebar.command', { wide, ...(onNavigate !== undefined ? { dismissDrawer: onNavigate } : {}) }, {
          // The rail hides the browsing sections, so without a palette it has a search button of its own.
          fallback: !wide && !windowsTitlebar
            ? <SearchButton entry={searchEntry} shortcut={searchShortcut} openSearch={openSearch} className={css.iconButton} />
            : null,
        })}
        {/* The collapsed Windows caption row keeps only New Session and this search button. */}
        {windowsTitlebar && collapsed && (
          <SearchButton entry={searchEntry} shortcut={searchShortcut} openSearch={openSearch} className={css.captionSearch} />
        )}
      </div>

      {panels.length > 0 && (
        <nav className={css.panelList} aria-label={t('nav.primaryAria')} data-sidebar-nav>
          <div className={css.group}>
            {renderPanelRows(primaryNav)}
            {secondaryNav.length > 0 && (
              <Tooltip label={t('nav.more')} delayMs={500} disabled={wide} portal>
                <button
                  ref={moreButtonRef}
                  type="button"
                  className={clsx(css.panelRow, secondaryActive && css.panelActive)}
                  data-selected={secondaryActive || undefined}
                  data-sidebar-more
                  aria-expanded={sidebarView.kind === 'more'}
                  aria-label={t('nav.more')}
                  aria-current={secondaryActive ? 'page' : undefined}
                  onClick={(event) => { openMore(event.detail === 0) }}
                >
                  <span className={css.panelGlyph} aria-hidden="true">
                    <IconEllipsisOutlineRegular size={16} />
                  </span>
                  {wide && <span className={clsx(css.panelTitle, css.wide)}>{t('nav.more')}</span>}
                </button>
              </Tooltip>
            )}
          </div>
          {renderSlot('sidebar.actions', { wide })}
        </nav>
      )}

      {hasSectionSwitcher && (wide ? (
        <div className={css.sectionsBar} data-sidebar-sections>
          <kit.Segmented<SectionTab | 'none'>
            value={sidebarView.kind === 'main' ? activeSection : 'none'}
            aria-label={t('sections.aria')}
            onChange={(id) => {
              if (id === 'none') return
              setSectionTab(id)
              setSidebarView({ kind: 'main' })
            }}
            items={sections.map(({ id, label }) => ({ id, label }))}
          />
        </div>
      ) : (
        <div className={css.group} data-sidebar-sections>
          {sections.map(({ id, label, Icon }) => (
            <Tooltip key={id} label={label} delayMs={500} side={captionTooltipSide} portal>
              <button type="button" className={css.panelRow} aria-label={label} onClick={() => { openSection(id) }}>
                <span className={css.panelGlyph} aria-hidden="true"><Icon size={16} /></span>
              </button>
            </Tooltip>
          ))}
        </div>
      ))}

      {sidebarView.kind !== 'main' && wide && (
        <button ref={backButtonRef} type="button" className={clsx(css.backButton, css.wide)} onClick={(event) => { returnHome(event.detail === 0) }}>
          <IconArrowLeftOutlineRegular size={16} />
          <span>{t('nav.back')}</span>
        </button>
      )}

      {sidebarView.kind === 'panel' && wide ? (
        // Its own element for each view, so that one list never starts at the scroll position of another.
        <div key={`panel:${sidebarView.id}`} className={css.panelViewArea} data-sidebar-view={sidebarView.id}>
          {renderSlot('sidebar.panel.view', {
            wide,
            activePanelId,
            ...(onNavigate === undefined ? {} : { dismissDrawer: onNavigate }),
            returnToMain: returnHome,
          }, { only: sidebarView.id })}
        </div>
      ) : sidebarView.kind === 'more' && wide ? (
        <div key="more" className={css.body} data-sidebar-body data-sidebar-scroll data-sidebar-view="more">
          <h2 className={css.moreHeading}>{t('nav.moreTools')}</h2>
          <div className={css.group}>
            {renderPanelRows(secondaryNav)}
          </div>
        </div>
      ) : (
        <div
          key={activeSection}
          ref={navBody}
          className={css.body}
          data-sidebar-body
          data-sidebar-scroll
          onScroll={(event) => {
            if (collapsed || !wide || sidebarView.kind !== 'main') return
            const el = event.currentTarget
            const region = regionRef.current
            if (region === null || isScrollRegionHidden(el, region)) return
            const top = el.scrollTop
            if (programmaticTopRef.current !== null) {
              const expected = programmaticTopRef.current
              programmaticTopRef.current = null
              if (Math.abs(top - expected) < 1) {
                lastScrollTopRef.current = top
                return
              }
            }
            const hasContent = hasRegionContent(region)
            const hasLayout = el.clientHeight > 0 || el.scrollHeight > 0
            if (hasLayout) sawLayoutRef.current = true
            const prevTop = lastScrollTopRef.current
            if (hasLayout || sawLayoutRef.current) {
              const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
              if (!hasContent || el.clientHeight <= 0 || maxScroll <= 0 || (top < prevTop && top >= maxScroll)) {
                lastScrollTopRef.current = top
                const saved = readStoredScroll(activeSection)
                if (saved > top && pendingRestoreRef.current === null) {
                  pendingRestoreRef.current = { section: activeSection, top: saved }
                }
                return
              }
            } else if (!hasContent) {
              if (top <= 0) {
                lastScrollTopRef.current = 0
                const saved = readStoredScroll(activeSection)
                if (saved > 0 && pendingRestoreRef.current === null) {
                  pendingRestoreRef.current = { section: activeSection, top: saved }
                }
                return
              }
              scrolledEmptyStubRef.current = true
            }
            lastScrollTopRef.current = top
            if (pendingRestoreRef.current?.section === activeSection) pendingRestoreRef.current = null
            writeStoredScroll(activeSection, top)
          }}
        >
          <div ref={regionRef} className={css.regionArea}>
            {/* Pages a member keeps out of More stand at the top of the list; without pins nothing is drawn. */}
            {hasSectionSwitcher && hasFavoritesEntry && (
              <div className={css.section} data-sidebar-section="favorites">
                {renderSlot('sidebar.navigation', {
                  wide,
                  expandSidebar: () => { if (collapsed) toggleSidebar() },
                  ...(onNavigate === undefined ? {} : { dismissDrawer: onNavigate }),
                }, { only: 'favorites' })}
              </div>
            )}
            {!hasSectionSwitcher && (
              <div className={css.section} data-sidebar-section="navigation">
                {renderSlot('sidebar.navigation', {
                  wide,
                  expandSidebar: () => { if (collapsed) toggleSidebar() },
                  ...(onNavigate === undefined ? {} : { dismissDrawer: onNavigate }),
                })}
              </div>
            )}
            {(!hasSectionSwitcher || activeSection === 'sessions') && (
              <div className={css.section} data-sidebar-section="workspaces">
                {renderSlot('sidebar.workspaces', {
                  wide,
                  expandSidebar: () => { if (collapsed) toggleSidebar() },
                  ...(onNavigate === undefined ? {} : { dismissDrawer: onNavigate }),
                })}
              </div>
            )}
            {hasSectionSwitcher && activeSection === 'pages' && pagesEntryId !== undefined && (
              <div className={css.section} data-sidebar-section="pages">
                {renderSlot('sidebar.navigation', {
                  wide,
                  expandSidebar: () => { if (collapsed) toggleSidebar() },
                  ...(onNavigate === undefined ? {} : { dismissDrawer: onNavigate }),
                }, { only: pagesEntryId })}
              </div>
            )}
            {hasSectionSwitcher && activeSection === 'files' && hasFilesEntry && (
              <div className={css.section} data-sidebar-section="files">
                {renderSlot('sidebar.navigation', {
                  wide,
                  expandSidebar: () => { if (collapsed) toggleSidebar() },
                  ...(onNavigate === undefined ? {} : { dismissDrawer: onNavigate }),
                }, { only: FILES_PANEL_ID })}
              </div>
            )}
          </div>
        </div>
      )}

      <div ref={setChecklistHost} className={css.onboardingArea} data-sidebar-section="onboarding" />

      {/* Footer actions stack above Settings in both sidebar widths. */}
      <div className={css.footArea}>
        <div className={css.footerActions}>
          {renderSlot('sidebar.footer.action', { wide })}
        </div>
        <div className={css.accountRow} data-sidebar-section="account">
          <div className={css.settingsArea}>
            {renderSlot('sidebar.settings', { wide })}
          </div>
          {renderSlot('sidebar.onboarding', { wide, checklistHost })}
          {renderSlot('sidebar.account.action', { wide })}
        </div>
      </div>
    </div>
  )
}
