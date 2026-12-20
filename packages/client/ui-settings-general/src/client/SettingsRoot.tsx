/** Settings sections open in the main pane when a layout outlet is available.
 * The onboarding coordinator mounts one eligible step at a time. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  ConnectionIndicator, Tooltip, focusWithoutRing, isBehindModal, useModalLayer,
  IconAgentPresetOutlineMedium, IconArchiveOutlineMedium, IconCloseOutlineRegular,
  IconSettingsOutlineMedium, PageFrame, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ConnectionIndicatorState } from '@moonweaveai/orsus-client-ui-primitives'
import type { SettingsRootComponentProps, SettingsSectionRow } from './shell-contract.ts'
import type { SettingsKey } from './locales.ts'
import css from './SettingsRoot.module.css'
import { DesktopUpdateIndicator } from './DesktopUpdateIndicator.tsx'

const RECOVERY_CONFIRMATION_MS = 2_000

/** Minimum visible time for the connecting pill; shorter attempts read as flicker. */
const CONNECTING_MIN_VISIBLE_MS = 800

function LucideGlyph({ paths }: { readonly paths: readonly string[] }) {
  return (
    <svg className={css.navIcon} width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths.map(d => <path key={d} d={d} />)}
    </svg>
  )
}

const SECTION_GLYPHS: Readonly<Record<string, readonly string[]>> = {
  account: ['M18 20a6 6 0 0 0-12 0', 'M12 14a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
  appearance: ['M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z', 'M13.5 6.5h.01', 'M17.5 10.5h.01', 'M6.5 12.5h.01', 'M8.5 7.5h.01'],
  language: ['m5 8 6 6', 'm4 14 6-6 2-3', 'M2 5h12', 'M7 2h1', 'm22 22-5-10-5 10', 'M14 18h6'],
  notifications: ['M10.268 21a2 2 0 0 0 3.464 0', 'M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326'],
  autonomy: ['M10.268 21a2 2 0 0 0 3.464 0', 'M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326'],
  shortcuts: ['M10 8h.01', 'M12 12h.01', 'M14 8h.01', 'M16 12h.01', 'M18 8h.01', 'M6 8h.01', 'M7 16h10', 'M8 12h.01', 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z'],
  workspace: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M16 3.128a4 4 0 0 1 0 7.744', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z'],
  agents: ['M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z', 'm9 12 2 2 4-4'],
  models: ['M12 20v2', 'M12 2v2', 'M17 20v2', 'M17 2v2', 'M2 12h2', 'M2 17h2', 'M2 7h2', 'M20 12h2', 'M20 17h2', 'M20 7h2', 'M7 20v2', 'M7 2v2', 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z', 'M9 9h6v6H9z'],
  'agent-loop': ['M12 18V5', 'M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4', 'M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5', 'M17.997 5.125a4 4 0 0 1 2.526 5.77', 'M18 18a4 4 0 0 0 2-7.464', 'M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517', 'M6 18a4 4 0 0 1-2-7.464', 'M6.003 5.125a4 4 0 0 0-2.526 5.77'],
  shell: ['m7 11 2-2-2-2', 'M11 13h4', 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z'],
  'web-search': ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z', 'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20', 'M2 12h20'],
  'session-log': ['M16 14v2.2l1.6 1', 'M7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2', 'M16 10a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z'],
  privacy: ['M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z', 'M7 11V7a5 5 0 0 1 10 0v4'],
  'computer-use': ['M3 4h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z', 'M8 20h8', 'M12 16v4'],
  memory: ['M12 8c4.97 0 9-1.343 9-3s-4.03-3-9-3-9 1.343-9 3 4.03 3 9 3Z', 'M3 5v14c0 1.657 4.03 3 9 3s9-1.343 9-3V5', 'M3 12c0 1.657 4.03 3 9 3s9-1.343 9-3'],
}

/** Nav glyph by section id; unknown ids fall back to the settings gear. */
function navIcon(id: string) {
  const paths = SECTION_GLYPHS[id]
  if (paths !== undefined) return <LucideGlyph paths={paths} />
  if (id === 'agent-presets') return <IconAgentPresetOutlineMedium className={css.navIcon} size={16} />
  if (id === 'archived-sessions') return <IconArchiveOutlineMedium className={css.navIcon} size={16} />
  return <IconSettingsOutlineMedium className={css.navIcon} size={16} />
}

/**
 * Host the Settings page inside the app layout.
 * @param props - The callback that receives the current page mount node.
 * @returns The portal target for the full-page settings surface.
 */
export function SettingsPageOutlet({ attach }: { attach: (node: HTMLDivElement | null) => void }) {
  return <div className={css.pageMount} ref={attach} data-shell-hide-bottom />
}

const noPage = () => null
const preferenceGroups = {
  appearance: ['appearance', 'font-size'],
  language: ['language', 'week-start'],
  notifications: ['permission', 'inbox-notifications'],
  privacy: ['session-log-orsus'],
} as const
type PreferenceGroup = keyof typeof preferenceGroups
/** Personal sections follow the person across workspaces; every other section belongs to the workspace. */
const personalOrder = ['account', 'appearance', 'language', 'notifications', 'autonomy', 'shortcuts', 'general']
const workspaceOrder = [
  'workspace', 'agents', 'models', 'agent-presets', 'credentials',
  'computer-use', 'memory',
  'agent-loop', 'shell', 'web-search', 'session-log', 'archived-sessions', 'privacy',
]
const sectionOrder = [...personalOrder, ...workspaceOrder]
type SettingsScope = 'personal' | 'workspace'
const scopeOf = (id: string): SettingsScope => personalOrder.includes(id) ? 'personal' : 'workspace'
const subtitleKeys: Readonly<Record<string, SettingsKey>> = {
  account: 'subtitle.account',
  appearance: 'subtitle.appearance',
  language: 'subtitle.language',
  notifications: 'subtitle.notifications',
  autonomy: 'subtitle.notifications',
  shortcuts: 'subtitle.shortcuts',
  general: 'subtitle.general',
  workspace: 'subtitle.workspace',
  agents: 'subtitle.agents',
  models: 'subtitle.models',
  'agent-presets': 'subtitle.agent-presets',
  credentials: 'subtitle.credentials',
  'computer-use': 'subtitle.computer-use',
  memory: 'subtitle.memory',
  'agent-loop': 'subtitle.agent-loop',
  shell: 'subtitle.shell',
  'web-search': 'subtitle.web-search',
  'session-log': 'subtitle.session-log',
  'archived-sessions': 'subtitle.archived-sessions',
  privacy: 'subtitle.privacy',
}
const emptyIds: readonly string[] = []
const noIds = () => emptyIds
const noName = () => null
const idleSubscribe = () => () => {}

type PanelProps = {
  target: HTMLDivElement | null
  generalIds: readonly string[]
  groupLabels: Record<PreferenceGroup, string>
  groupDescriptions: Pick<Record<PreferenceGroup, string>, 'appearance' | 'notifications'>
  scopeLabels: Record<SettingsScope, string>
  sectionsLabel: string
  subtitleOf: (id: string | undefined) => string | undefined
  rows: readonly SettingsSectionRow[]
  renderSlot: SettingsRootComponentProps['renderSlot']
  activeId: string | undefined
  onSelect: (id: string) => void
  onClose: () => void
}

function resolveGroups(
  sections: readonly SettingsSectionRow[],
  generalIds: readonly string[],
  groupLabels: Record<PreferenceGroup, string>,
): Array<{ readonly id: PreferenceGroup; readonly order: number; readonly label: string; readonly items: readonly string[] }> {
  return (Object.keys(preferenceGroups) as PreferenceGroup[]).map(id => ({
    id,
    order: 0,
    label: groupLabels[id],
    items: preferenceGroups[id].filter(item => generalIds.includes(item)),
  })).filter(group => group.items.length > 0 && !sections.some(section => section.id === group.id))
}

function SettingsPanel({
  target, rows: sections, generalIds, groupLabels, groupDescriptions, scopeLabels, sectionsLabel, subtitleOf,
  renderSlot, activeId, onSelect, onClose,
}: PanelProps) {
  const groups = resolveGroups(sections, generalIds, groupLabels)
  const hasPrivacy = sections.some(row => row.id === 'privacy')
  const groupAnchor = hasPrivacy ? 'privacy' : 'general'
  const projected = groups.length ? sections.flatMap(row => row.id === groupAnchor ? [...groups, row] : [row]) : sections
  const rows = target ? [
    ...sectionOrder.flatMap(id => projected.filter(row => row.id === id)),
    ...projected.filter(row => !sectionOrder.includes(row.id)),
  ] : projected
  const firstVisible = rows[0]?.id === 'privacy' ? sections.find(row => row.id === 'general')?.id ?? 'privacy' : rows[0]?.id
  const active = rows.find(row => row.id === activeId)?.id ?? rows.find(row => row.id === 'account')?.id ?? firstVisible
  const group = groups.find(entry => entry.id === active)
  const groupedItems = new Set<string>(groups.flatMap(entry => [...entry.items]))
  if (sections.some(row => row.id === 'shortcuts')) groupedItems.add('shortcuts')
  if (hasPrivacy) groupedItems.add('session-log-orsus')
  const generalItemIds = group?.items
    ?? ((target || hasPrivacy || groupedItems.size > 0) && active === 'general'
      ? generalIds.filter(id => !groupedItems.has(id))
      : undefined)
  const titleId = useId()

  const panel = useRef<HTMLDivElement>(null)
  useModalLayer(panel, target === null, onClose)
  useLayoutEffect(() => {
    if (target === null || panel.current === null || isBehindModal(panel.current)) return
    const selected = panel.current.querySelector<HTMLElement>('[aria-current="page"]') ?? panel.current
    focusWithoutRing(selected, { preventScroll: true })
  }, [target])
  useEffect(() => {
    if (target === null) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || document.querySelector('[aria-modal="true"]')) return
      const source = event.target
      if (source instanceof HTMLElement && (source.isContentEditable || source.matches('input, textarea, select'))) return
      onClose()
    }
    window.addEventListener('keydown', onEscape)
    return () => { window.removeEventListener('keydown', onEscape) }
  }, [onClose, target])

  const closeButton = (
    <button type="button" className={css.close} onClick={onClose}>
      <IconCloseOutlineRegular size={14} />
      <span className={css.hiddenLabel}>{renderSlot('settings.close', {})}</span>
    </button>
  )
  const body = (
    <>
      {target === null && (active === 'appearance' || active === 'notifications') && <p className={css.description}>{groupDescriptions[active]}</p>}
      {active !== undefined && renderSlot('settings.section', { close: onClose, ...(target ? { fullPage: true } : {}), ...(generalItemIds ? { generalItemIds } : {}) }, { only: group ? 'general' : active })}
      {hasPrivacy && active === 'privacy' && generalIds.includes('session-log-orsus') &&
        renderSlot('settings.section', { close: onClose, ...(target ? { fullPage: true } : {}), generalItemIds: ['session-log-orsus'] }, { only: 'general' })}
    </>
  )
  const mobileOptions = (['personal', 'workspace'] as const).flatMap(scope =>
    rows.filter(row => scopeOf(row.id) === scope).map(row => ({
      id: row.id, label: row.label, group: scopeLabels[scope],
    })))

  // Portalled beside #root like the Modal primitive: a covering surface mounted
  // inside the root would precede the columns' chrome in document order, so a
  // chrome row that declares window drag after it would override its subtraction.
  // Beside the root, base.css's `body > :not(#root)` rule subtracts it instead.
  return createPortal((
    <div className={target ? css.pageLayout : css.overlay} data-section={active} role="presentation">
      {!target && <div className={css.mask} aria-hidden="true" onClick={onClose} />}
      <div ref={panel} tabIndex={-1} data-shortcut-modal={target ? undefined : 'settings'} data-section={active} className={target ? css.pagePanel : css.panel} role={target ? 'region' : 'dialog'} aria-modal={target ? undefined : true} aria-labelledby={titleId}>
        {target !== null && active !== undefined && mobileOptions.length > 0 && (
          <div className={css.mobilePicker}>
            <kit.SelectMenu
              ariaLabel={sectionsLabel}
              value={active}
              onChange={onSelect}
              options={mobileOptions}
            />
          </div>
        )}
        <nav className={css.nav} aria-labelledby={titleId}>
          <h1 className={target ? css.hiddenLabel : css.navTitle} id={titleId} tabIndex={-1}
            data-modal-autofocus={active === undefined ? '' : undefined}>{renderSlot('settings.header', {})}</h1>
          <div className={css.navList} onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
            if (index < 0) return
            event.preventDefault()
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
            buttons[next]?.focus()
            buttons[next]?.click()
          }}>
            {(['personal', 'workspace'] as const).map((scope) => {
              const scoped = rows.filter(row => scopeOf(row.id) === scope)
              if (scoped.length === 0) return null
              return (
                <div key={scope} className={css.navGroup} role="group" aria-label={scopeLabels[scope]}>
                  <div className={css.navGroupLabel} aria-hidden="true">{scopeLabels[scope]}</div>
                  {scoped.map(row => (
                    <button
                      key={row.id}
                      type="button"
                      className={clsx(css.navCell, row.id === active && css.active)}
                      aria-current={row.id === active ? (target ? 'page' : 'true') : undefined}
                      data-modal-autofocus={row.id === active ? '' : undefined}
                      onClick={() => { onSelect(row.id) }}
                    >
                      {navIcon(row.id)}
                      <span className={css.navLabel}>{row.label}</span>
                    </button>
                  ))}
                </div>
              )
            })}
          </div>
        </nav>
        <div className={css.content}>
          {target
            ? (
              <div className={css.pageScroll}>
                <PageFrame
                  title={rows.find(row => row.id === active)?.label ?? ''}
                  {...(subtitleOf(active) === undefined ? {} : { subtitle: subtitleOf(active) })}
                  width="content"
                  {...(css.pageFrame === undefined ? {} : { className: css.pageFrame })}
                >
                  {body}
                </PageFrame>
              </div>
            )
            : (
              <>
                <div className={css.header}>
                  <div className={css.actions}>{renderSlot('settings.action', {})}</div>
                  {closeButton}
                </div>
                <div className={css.options}>{body}</div>
              </>
            )}
        </div>
      </div>
    </div>
  ), target ?? document.body)
}

/**
 * Render the settings trigger and panel.
 * @param props - composed slot props (contract/slots.ts).
 * @returns the settings shell element tree.
 */
export function SettingsRoot(props: SettingsRootComponentProps) {
  const {
    wide, reconnect, useConnectionState, useSections, useOnboardingSteps, useSessions, renderSlot, t,
    useDesktopUpdate, openDesktopUpdate, useStore, actions, useShortcuts,
  } = props
  const { generalItems, pageHost, spaceName } = props
  const subscribeGeneralItems = useCallback((listener: () => void) =>
    generalItems === undefined ? idleSubscribe() : generalItems.subscribe(listener), [generalItems])
  const generalIds = useSyncExternalStore(subscribeGeneralItems, () => generalItems === undefined ? noIds() : generalItems.getSnapshot())
  const subscribeSpaceName = useCallback((listener: () => void) =>
    spaceName === undefined ? idleSubscribe() : spaceName.subscribe(listener), [spaceName])
  const activeSpaceName = useSyncExternalStore(subscribeSpaceName, () => spaceName === undefined ? noName() : spaceName.getSnapshot())
  const subscribePageHost = useCallback((listener: () => void) =>
    pageHost === undefined ? idleSubscribe() : pageHost.subscribe(listener), [pageHost])
  const pageTarget = useSyncExternalStore(subscribePageHost, () => pageHost === undefined ? noPage() : pageHost.getSnapshot())
  const { open, activeId } = useStore(state => state)
  const openSettings = props.openPage ?? actions.open
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'settings.open'))
  const close = actions.close
  const openSection = props.openPage ?? actions.openSection
  const [requestedOnboarding, setRequestedOnboarding] = useState<string | undefined>()
  const [completedOnboarding, setCompletedOnboarding] = useState<ReadonlySet<string>>(() => new Set())
  const [showRecovery, setShowRecovery] = useState(false)
  const [holdConnecting, setHoldConnecting] = useState(false)
  const connectingShownAt = useRef<number | undefined>(undefined)

  // The ledger tick keeps the nav rows fresh: registrants re-register with
  // freshly localized text on locale change, and the trigger/header/close
  // seats re-render through their own outlets' subscriptions.
  const rows = useSections(s => s)
  const desktopUpdate = useDesktopUpdate(state => state)
  const connectionState = useConnectionState(state => state)
  const previousConnectionState = useRef(connectionState)
  const onboardingSteps = useOnboardingSteps(s => s)
  const onboardingActive = useSessions((state) => {
    const main = Object.values(state.byId)
      .find(session => (session.retainedBy.mainView ?? 0) > 0)
    return state.phase === 'ready' && (main === undefined || main.blank)
  })
  const onboardingStep = requestedOnboarding !== undefined
    ? onboardingSteps.find(step => step.id === requestedOnboarding)
    : onboardingActive
      ? onboardingSteps.find(step => !completedOnboarding.has(step.id))
      : undefined

  useEffect(() => {
    if (onboardingActive) return
    setCompletedOnboarding(new Set())
  }, [onboardingActive])

  const onboardingStepSeen = useRef(onboardingStep)
  // An onboarding step owns the viewport and marks `#root` inert. The panel portals
  // beside `#root`, outside that mark, so a step that appears while the panel is open
  // takes the panel down rather than leaving it focusable behind the onboarding mask.
  useEffect(() => {
    const appeared = onboardingStepSeen.current === undefined && onboardingStep !== undefined
    onboardingStepSeen.current = onboardingStep
    if (appeared && open) close()
  }, [onboardingStep, open, close])

  useLayoutEffect(() => {
    const previous = previousConnectionState.current
    previousConnectionState.current = connectionState
    if (connectionState !== 'connected') {
      setShowRecovery(false)
      return
    }
    if (previous !== 'disconnected' && previous !== 'connecting') return
    setShowRecovery(true)
  }, [connectionState])

  // The confirmation window starts when the recovered pill becomes visible,
  // which the connecting minimum-visible hold can delay past the transition.
  useLayoutEffect(() => {
    if (!showRecovery || holdConnecting) return
    const timeout = window.setTimeout(() => { setShowRecovery(false) }, RECOVERY_CONFIRMATION_MS)
    return () => { window.clearTimeout(timeout) }
  }, [showRecovery, holdConnecting])

  useLayoutEffect(() => {
    if (connectionState === 'connecting') {
      connectingShownAt.current = Date.now()
      return
    }
    const shownAt = connectingShownAt.current
    if (shownAt === undefined) return
    connectingShownAt.current = undefined
    const remaining = CONNECTING_MIN_VISIBLE_MS - (Date.now() - shownAt)
    if (remaining <= 0) return
    setHoldConnecting(true)
    const timeout = window.setTimeout(() => { setHoldConnecting(false) }, remaining)
    return () => {
      window.clearTimeout(timeout)
      setHoldConnecting(false)
    }
  }, [connectionState])

  const completeOnboardingStep = useCallback((id: string) => {
    setRequestedOnboarding(undefined)
    setCompletedOnboarding((previous) => {
      if (previous.has(id)) return previous
      return new Set([...previous, id])
    })
  }, [])

  let connectionIndicator: ConnectionIndicatorState | undefined
  if (connectionState === 'connecting' || holdConnecting) {
    connectionIndicator = 'connecting'
  } else if (connectionState === 'disconnected') {
    connectionIndicator = 'disconnected'
  } else if (showRecovery) {
    connectionIndicator = 'recovered'
  }

  return (
    <>
      <div className={clsx(css.triggerRow, !wide && css.railRow)}>
        {renderSlot('settings.launcher', {
          wide, settingsOpen: open || pageTarget !== null, openSettings,
          ...(shortcut?.keys.length ? { settingsShortcut: { keys: shortcut.keys, aria: shortcut.aria } } : {}),
          openOnboarding: (id) => { close(); setRequestedOnboarding(id) },
        }, { fallback: <Tooltip disabled={open} label={t('trigger')} shortcutKeys={shortcut?.keys}>
          <button
            type="button"
            className={clsx(css.trigger, !wide && css.rail)}
            aria-label={t('trigger')}
            aria-keyshortcuts={shortcut?.aria}
            aria-haspopup={props.openPage === undefined ? 'dialog' : undefined}
            aria-expanded={open || pageTarget !== null}
            onClick={() => { openSettings() }}
          >
            {renderSlot('settings.trigger', { wide })}
          </button>
        </Tooltip> })}
        <ConnectionIndicator
          state={wide && desktopUpdate.presentation?.phase !== 'installing' ? connectionIndicator : undefined}
          disconnectedLabel={t('connection.error')}
          connectingLabel={t('connection.connecting')}
          recoveredLabel={t('connection.connected')}
          reconnectActionLabel={t('connection.reconnect')}
          restartActionLabel={t('connection.restart')}
          onReconnect={reconnect}
        />
        <DesktopUpdateIndicator wide={wide} hidden={connectionIndicator !== undefined && desktopUpdate.presentation?.phase !== 'installing'}
          t={t} view={desktopUpdate} onOpen={openDesktopUpdate} />
      </div>
      {(open || pageTarget !== null) && (
        <SettingsPanel
          target={open ? null : pageTarget}
          generalIds={generalIds}
          groupLabels={{
            appearance: t('appearance.nav'),
            language: t('language.nav'),
            notifications: t('notifications.nav'),
            privacy: t('privacy.nav'),
          }}
          groupDescriptions={{ appearance: t('appearance.description'), notifications: t('autonomy.description') }}
          scopeLabels={{
            personal: t('scope.personal'),
            workspace: activeSpaceName ? t('scope.space', { name: activeSpaceName }) : t('scope.workspace'),
          }}
          sectionsLabel={t('sections.label')}
          subtitleOf={(id) => {
            if (id === undefined) return undefined
            const key = subtitleKeys[id] ?? 'subtitle.default'
            return t(key)
          }}
          rows={rows}
          renderSlot={renderSlot}
          activeId={activeId}
          onSelect={actions.select}
          onClose={open ? close : (props.closePage ?? close)}
        />
      )}
      {/* Dialog chrome and `#root` inert ownership live inside each step's
          visible branch. A step still deciding (private facts loading)
          renders null, so nothing paints or blocks while it decides. */}
      {onboardingStep !== undefined && renderSlot('settings.onboarding', {
        stepId: onboardingStep.id,
        explicit: requestedOnboarding !== undefined,
        complete: () => { completeOnboardingStep(onboardingStep.id) },
        openSection,
      }, { only: onboardingStep.id })}
    </>
  )
}
