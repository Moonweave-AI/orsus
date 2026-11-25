/** Sidebar shell with a fixed header and account row around one navigation scrollport. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  CantiluneMark, IconChevronRightOutlineRegular, IconPlusOutlineRegular,
  IconPanelLeftOutlineRegular, isDarwinDesktop, Tooltip,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { InjectFace, PropsRenderSlots, PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {
  SidebarPanelMetadata, SidebarRootComponentProps, SidebarRootInjected, SidebarSectionOwnerProps,
} from './contract/slots.ts'
import { arrangeNavigation, type NavigationGroupId } from './navigation.ts'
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

/** Format complete-build metadata for the local brand badge. */
function localBuildVersion(): string | undefined {
  const version = process.env.DSH_CLIENT_VERSION
  if (version === undefined) return undefined
  const commit = process.env.DSH_CLIENT_COMMIT_HASH
  return version
    + (commit === undefined ? '' : `-${commit}`)
    + (process.env.DSH_CLIENT_GIT_DIRTY === 'true' ? '-dirty' : '')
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
        {badge && <span id={count} className={css.panelBadge} data-attention={id === 'inbox' || undefined}>
          {renderSlot('sidebar.panel.badge', { wide }, { only: id })}
        </span>}
      </button>
    </Tooltip>
  )
}

type PanelGroupProps =
  Pick<SidebarSectionOwnerProps, 'wide'>
  & Pick<PropsRuntime<'sidebar'>, 'usePanelInfo'>
  & Pick<InjectFace<SidebarRootInjected>, 'selectPanel'>
  & PropsRenderSlots<'sidebar.panellist' | 'sidebar.panel.badge'>
  & {
    id: NavigationGroupId
    label: string
    panels: readonly SidebarPanelMetadata[]
    collapsed: boolean | undefined
    onToggle: (id: NavigationGroupId, collapsed: boolean) => void
  }

/**
 * A labelled navigation group remains open while it owns the selected page.
 * The rail has no room for headers, so it renders every member icon flat and ignores folding.
 */
function PanelGroup({ id, label, panels, collapsed, onToggle, wide, usePanelInfo, selectPanel, renderSlot }: PanelGroupProps) {
  const active = usePanelInfo(info => panels.some(panel => panel.id === info.activePanelId))
  const single = panels.length === 1
  const folded = collapsed === true && !single && !active
  const rows = (folded && wide ? [] : panels).map(({ id: panelId, label: panelLabel, badge }) => (
    <PanelRow
      key={panelId} id={panelId} label={panelLabel} wide={wide} badge={badge === true}
      usePanelInfo={usePanelInfo} selectPanel={selectPanel} renderSlot={renderSlot}
    />
  ))
  if (!wide) return <div className={css.group}>{rows}</div>
  const itemsId = `sidebar-group-${id}`
  return (
    <div className={css.group} role="group" aria-label={label}>
      {single ? <div className={css.groupHeader}>{label}</div> : <button
        type="button"
        className={clsx(css.groupHeader, !folded && css.groupOpen)}
        aria-expanded={!folded}
        aria-controls={itemsId}
        onClick={() => { onToggle(id, collapsed !== true) }}
      >
        <span className={css.groupLabel}>{label}</span>
        <IconChevronRightOutlineRegular className={css.groupChevron} size={12} aria-hidden="true" />
      </button>}
      <div id={itemsId} className={css.groupItems}>{rows}</div>
    </div>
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
  const navigation = arrangeNavigation(panels)
  const openPanel = (id: SidebarPanelMetadata['id']): void => {
    selectPanel(id)
    onNavigate?.()
  }
  const createSession = (): void => {
    startSession()
    onNavigate?.()
  }
  const [foldedGroups, setFoldedGroups] = useState<ReadonlySet<NavigationGroupId>>(() => new Set())
  const toggleGroup = (id: NavigationGroupId, folded: boolean): void => {
    setFoldedGroups((current) => {
      const next = new Set(current)
      if (folded) next.add(id)
      else next.delete(id)
      return next
    })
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
  // (that is what --dsh-windows-menu-start reserves), so a right-side bubble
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
          traffic lights and keeps the toggle at the sidebar's top-right. */}
      {darwinDesktop && <div className={css.topStrip} data-window-drag>{toggle}</div>}
      <div className={css.logoRow} data-window-drag>
        {/* Expanded, the brand doubles as a New Session shortcut — except on
            macOS, where it stays part of the logo row's window-drag surface
            (a button would subtract itself through the global no-drag rule);
            the collapsed rail's logo is the expand toggle below instead. */}
        {renderSlot('sidebar.space.switcher', { wide }, { fallback: wide && (() => {
          const identity = (
            <span className={css.brandIdentity} aria-hidden="true">
              <span className={css.brandMark}>
                {renderSlot('sidebar.brand.mark', { size: 24 }, { fallback: <CantiluneMark size={24} /> })}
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
        {!darwinDesktop && toggle}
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
            <IconPlusOutlineRegular size={16} />
          </button>
        </Tooltip>
      </div>

      <div className={css.body} data-sidebar-body data-sidebar-scroll>
        {panels.length > 0 && (
          <nav className={css.panelList} aria-label={t('panels.label')} data-sidebar-nav>
            {navigation.map(entry => entry.kind === 'panel'
              ? (
                <div key={entry.panel.id} className={clsx(css.group, css.utilityGroup)}>
                  <PanelRow
                    id={entry.panel.id}
                    label={entry.panel.label}
                    badge={entry.panel.badge === true}
                    wide={wide}
                    usePanelInfo={usePanelInfo}
                    selectPanel={openPanel}
                    renderSlot={renderSlot}
                  />
                </div>
              )
              : (
                <PanelGroup
                  key={entry.id}
                  id={entry.id}
                  label={t(`group.${entry.id}`)}
                  panels={entry.panels}
                  collapsed={foldedGroups.has(entry.id)}
                  onToggle={toggleGroup}
                  wide={wide}
                  usePanelInfo={usePanelInfo}
                  selectPanel={openPanel}
                  renderSlot={renderSlot}
                />
              ))}
            {renderSlot('sidebar.actions', { wide })}
          </nav>
        )}

        <div className={clsx(css.regionArea, panels.length > 0 && css.regionAfterNav)}>
          {renderSlot('sidebar.navigation', {
            wide,
            expandSidebar: () => { if (collapsed) toggleSidebar() },
            ...(onNavigate === undefined ? {} : { dismissDrawer: onNavigate }),
          })}
          {renderSlot('sidebar.workspaces', {
            wide,
            expandSidebar: () => { if (collapsed) toggleSidebar() },
          })}
        </div>
      </div>

      {/* Footer actions stack above Settings in both sidebar widths. */}
      <div className={css.footArea}>
        <div className={css.footerActions}>
          {renderSlot('sidebar.footer.action', { wide })}
        </div>
        <div className={css.settingsArea}>
          {renderSlot('sidebar.settings', { wide })}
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
