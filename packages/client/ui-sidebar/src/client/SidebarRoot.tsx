/** Sidebar shell with a fixed header and account row around one navigation scrollport. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  OrsusMark, IconNewChatOutlineRegular,
  IconPanelLeftOutlineRegular, isDarwinDesktop, Tooltip,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsRenderSlots, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {
  SidebarPanelMetadata, SidebarRootComponentProps, SidebarRootInjected, SidebarSectionOwnerProps,
} from './contract/slots.ts'
import { arrangeNavigation, hasNavigationRow } from './navigation.ts'
import { ResponsiveNavigation } from './ResponsiveNavigation.tsx'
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

/** Format complete-build metadata for the local brand badge. */
function localBuildVersion(): string | undefined {
  const version = process.env.ORSUS_CLIENT_VERSION
  if (version === undefined) return undefined
  const commit = process.env.ORSUS_CLIENT_COMMIT_HASH
  return version
    + (commit === undefined ? '' : `-${commit}`)
    + (process.env.ORSUS_CLIENT_GIT_DIRTY === 'true' ? '-dirty' : '')
}

type PanelRowProps =
  Pick<SidebarPanelMetadata, 'id' | 'label'>
  & Pick<SidebarSectionOwnerProps, 'wide'>
  & Pick<PropsRuntime<'sidebar'>, 'usePanelInfo'>
  & Pick<InjectFace<SidebarRootInjected>, 'selectPanel'>
  & PropsRenderSlots<'sidebar.panellist' | 'sidebar.panel.badge'>
  & { badge: boolean }

/** Each panel row subscribes only to its own selection state. */
function PanelRow({ id, label, badge, wide, usePanelInfo, selectPanel, renderSlot }: PanelRowProps) {
  const active = usePanelInfo(info => info.activePanelId === id)
  const count = useId()
  return (
    <Tooltip label={label} delayMs={500} disabled={wide} portal>
      <button
        type="button"
        className={clsx(css.panelRow, active && css.panelActive)}
        data-selected={active || undefined}
        aria-label={label}
        aria-describedby={badge ? count : undefined}
        aria-current={active ? 'page' : undefined}
        onClick={() => { selectPanel(id) }}
      >
        <span className={css.panelGlyph} aria-hidden="true">
          {renderSlot('sidebar.panellist', { size: 16, active }, { only: id })}
        </span>
        {wide && (
          <span className={clsx(css.panelTitle, css.wide)}>
            {label}
          </span>
        )}
        {badge && <span id={count} className={css.panelBadge} data-attention={id === 'comms-inbox' || id === 'inbox' || undefined}>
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
  responsiveNavigation,
  startSession,
  toggleSidebar,
  selectPanel,
  attachIconRenderer,
  usePanels,
  useShortcuts,
  usePanelInfo,
  t,
  renderSlot,
}: SidebarRootComponentProps) {
  useLayoutEffect(() => attachIconRenderer?.(renderSlot), [attachIconRenderer, renderSlot])
  const panels = usePanels(snapshot => snapshot)
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  const newShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.new'))
  const toggleLabel = collapsed ? t('toggle.open') : t('toggle.collapse')
  const navigation = arrangeNavigation(panels).filter(panel => hasNavigationRow(panel.id))
  const openPanel = (id: SidebarPanelMetadata['id']): void => {
    selectPanel(id)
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
  useLayoutEffect(() => {
    const el = navBody.current
    if (el === null) return
    let raw: string | null = null
    try {
      raw = window.sessionStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)
    } catch (error) {
      // Blocked sessionStorage only skips scroll restoration across reloads.
      void error
    }
    const saved = raw === null ? Number.NaN : Number(raw)
    if (Number.isFinite(saved) && saved > 0) el.scrollTop = saved
  }, [])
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
      <button
        type="button"
        className={clsx(css.iconButton, css.toggle)}
        aria-label={toggleLabel}
        aria-keyshortcuts={shortcut?.aria}
        onClick={() => { toggleSidebar() }}
      >
        <IconPanelLeftOutlineRegular size={16} />
        {!wide && renderSlot('sidebar.toggle.badge', {})}
      </button>
    </Tooltip>
  )

  return (
    <div
      ref={column}
      className={clsx(
        css.root, !wide && css.collapsed, !wide && everWide.current && css.railIn,
        collapsed && wide && css.fading, !pointerInside && css.quietBars,
      )}
      data-drawer={responsiveNavigation !== undefined || undefined}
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
        {/* Expanded, the brand doubles as a New Session shortcut — except on
            macOS, where it stays part of the logo row's window-drag surface
            (a button would subtract itself through the global no-drag rule);
            the collapsed rail's logo is the expand toggle below instead. */}
        {renderSlot('sidebar.space.switcher', { wide }, { fallback: wide && (() => {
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
        })() })}
      </div>

      <div className={css.quickRow}>
        {renderSlot('sidebar.command', { wide, ...(onNavigate !== undefined ? { dismissDrawer: onNavigate } : {}) })}
        <Tooltip label={t('session.new.label')} shortcutKeys={newShortcut?.keys} delayMs={500} side={captionTooltipSide} portal>
          <button
            type="button"
            className={clsx(css.iconButton, css.newSession)}
            aria-label={t('session.new.label')}
            aria-keyshortcuts={newShortcut?.aria}
            onClick={createSession}
          >
            <IconNewChatOutlineRegular size={16} />
            {wide && <span className={css.newSessionLabel}>{t('session.new.label')}</span>}
          </button>
        </Tooltip>
      </div>

      {panels.length > 0 && (
        <nav className={css.panelList} aria-label={t('panels.label')} data-sidebar-nav>
          <div className={css.group}>
            {navigation.map(panel => (
              <PanelRow
                key={panel.id}
                id={panel.id}
                label={panel.label}
                badge={panel.badge === true}
                wide={wide}
                usePanelInfo={usePanelInfo}
                selectPanel={openPanel}
                renderSlot={renderSlot}
              />
            ))}
          </div>
          {renderSlot('sidebar.actions', { wide })}
        </nav>
      )}

      <div
        ref={navBody}
        className={css.body}
        data-sidebar-body
        data-sidebar-scroll
        onScroll={(event) => {
          try {
            window.sessionStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, String(event.currentTarget.scrollTop))
          } catch (error) {
            // Blocked sessionStorage only skips scroll persistence across reloads.
            void error
          }
        }}
      >
        <div className={clsx(css.regionArea, panels.length > 0 && css.regionAfterNav)}>
          <div className={css.section} data-sidebar-section="navigation">
            {renderSlot('sidebar.navigation', {
              wide,
              expandSidebar: () => { if (collapsed) toggleSidebar() },
              ...(onNavigate === undefined ? {} : { dismissDrawer: onNavigate }),
            })}
          </div>
          <div className={css.section} data-sidebar-section="workspaces">
            {renderSlot('sidebar.workspaces', {
              wide,
              expandSidebar: () => { if (collapsed) toggleSidebar() },
            })}
          </div>
        </div>
      </div>

      <div className={css.onboardingArea} data-sidebar-section="onboarding">
        {renderSlot('sidebar.onboarding', { wide })}
      </div>

      {/* Footer actions stack above Settings in both sidebar widths. */}
      <div className={css.footArea}>
        <div className={css.footerActions}>
          {renderSlot('sidebar.footer.action', { wide })}
        </div>
        <div className={css.accountRow} data-sidebar-section="account">
          <div className={css.settingsArea}>
            {renderSlot('sidebar.settings', { wide })}
          </div>
          {renderSlot('sidebar.account.action', { wide })}
        </div>
      </div>
      {responsiveNavigation?.element != null && createPortal(
        <ResponsiveNavigation
          {...responsiveNavigation}
          usePanelInfo={usePanelInfo}
          usePanels={usePanels}
          selectPanel={openPanel}
          renderSlot={renderSlot}
          t={t}
        />,
        responsiveNavigation.element,
      )}
    </div>
  )
}
