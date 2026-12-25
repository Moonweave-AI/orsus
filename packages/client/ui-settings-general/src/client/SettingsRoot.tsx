/** Settings sections open in the main pane when a layout outlet is available.
 * The onboarding coordinator mounts one eligible step at a time. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  Button, ConnectionIndicator, EmptyState, Tooltip, focusWithoutRing, isBehindModal, useClosablePage, useModalLayer,
  IconAppearanceOutlineRegular, IconCloseOutlineRegular, IconGlobeOutlineRegular, IconHistoryOutlineRegular,
  IconKeyboardOutlineRegular, IconLanguageOutlineRegular, IconLockOutlineRegular, IconMonitorOutlineRegular,
  IconNotificationOutlineRegular, PageFrame, conceptIcons, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ConnectionIndicatorState } from '@moonweaveai/orsus-client-ui-primitives'
import type { SettingsRootComponentProps, SettingsSectionRow } from './shell-contract.ts'
import type { SettingsKey } from './locales.ts'
import css from './SettingsRoot.module.css'
import { DesktopUpdateIndicator } from './DesktopUpdateIndicator.tsx'

const RECOVERY_CONFIRMATION_MS = 2_000

/** Minimum visible time for the connecting pill; shorter attempts read as flicker. */
const CONNECTING_MIN_VISIBLE_MS = 800

/** Nav icon by section id. */
const SECTION_ICONS: Readonly<Record<string, typeof conceptIcons.settings>> = {
  account: conceptIcons.person,
  appearance: IconAppearanceOutlineRegular,
  language: IconLanguageOutlineRegular,
  notifications: IconNotificationOutlineRegular,
  autonomy: IconNotificationOutlineRegular,
  shortcuts: IconKeyboardOutlineRegular,
  workspace: conceptIcons.team,
  agents: conceptIcons.agent,
  models: conceptIcons.model,
  'agent-presets': conceptIcons.display,
  'agent-loop': conceptIcons.refresh,
  shell: conceptIcons.terminal,
  'web-search': IconGlobeOutlineRegular,
  'session-log': IconHistoryOutlineRegular,
  privacy: IconLockOutlineRegular,
  'archived-sessions': conceptIcons.archive,
  'computer-use': IconMonitorOutlineRegular,
  apps: conceptIcons.plugin,
  memory: conceptIcons.memory,
  'trusted-folders': conceptIcons.folder,
}

/** Nav glyph by section id; unknown ids fall back to the settings gear. */
function navIcon(id: string) {
  const Icon = SECTION_ICONS[id] ?? conceptIcons.settings
  return <Icon className={css.navIcon} size={16} />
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
  'agent-loop', 'shell', 'web-search', 'session-log', 'archived-sessions', 'privacy',
  'computer-use', 'memory',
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
  'trusted-folders': 'subtitle.trusted-folders',
  apps: 'subtitle.apps',
}
const emptyIds: readonly string[] = []
/** The credentials address shows the credential list inside the Models section under its own title. */
const credentialsHash = () => /^#\/settings\/credentials(?:[/?]|$)/i.test(window.location.hash)
const subscribeHash = (listener: () => void) => {
  window.addEventListener('hashchange', listener)
  return () => { window.removeEventListener('hashchange', listener) }
}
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
  missing: {
    readonly title: string
    readonly heading: string
    readonly body: string
    readonly open: (name: string) => string
  }
  credentialsTitle: string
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
  target, rows: sections, generalIds, groupLabels, groupDescriptions, scopeLabels, sectionsLabel, missing, subtitleOf,
  credentialsTitle,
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
  // A requested section with no registration shows its own notice instead of another page.
  const unavailable = activeId !== undefined && activeId !== 'account' && rows.length > 0
    && !rows.some(row => row.id === activeId)
  const fallback = rows.find(row => row.id === 'account') ?? rows.find(row => row.id === firstVisible)
  const active = unavailable ? undefined
    : rows.find(row => row.id === activeId)?.id ?? rows.find(row => row.id === 'account')?.id ?? firstVisible
  const group = groups.find(entry => entry.id === active)
  const groupedItems = new Set<string>(groups.flatMap(entry => [...entry.items]))
  if (hasPrivacy) groupedItems.add('session-log-orsus')
  const generalItemIds = group?.items
    ?? ((target || hasPrivacy || groupedItems.size > 0) && active === 'general'
      ? generalIds.filter(id => !groupedItems.has(id))
      : undefined)
  const titleId = useId()
  const credentials = useSyncExternalStore(subscribeHash, credentialsHash) && active === 'models'

  const panel = useRef<HTMLDivElement>(null)
  useModalLayer(panel, target === null, onClose)
  useClosablePage(panel, target !== null, onClose)
  useLayoutEffect(() => {
    const page = panel.current
    if (target === null || page === null || isBehindModal(page)) return
    const opener = document.activeElement
    const selected = page.querySelector<HTMLElement>('[aria-current="page"]') ?? page
    focusWithoutRing(selected, { preventScroll: true })
    return () => {
      // The control that opened the page takes the focus back, unless the member has moved it elsewhere.
      const focused = document.activeElement
      if (!(opener instanceof HTMLElement) || !opener.isConnected) return
      if (focused === null || focused === document.body || page.contains(focused)) focusWithoutRing(opener, { preventScroll: true })
    }
  }, [target])
  useEffect(() => {
    if (target === null) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape' || document.querySelector('[aria-modal="true"]')) return
      const source = event.target
      // Escape belongs to a field that holds text or an open list; a slider or a switch has no use for it.
      if (source instanceof HTMLElement && (source.isContentEditable
        || source.matches('input:not([type="range"], [type="checkbox"], [type="radio"]), textarea, select'))) return
      onClose()
    }
    window.addEventListener('keydown', onEscape)
    return () => { window.removeEventListener('keydown', onEscape) }
  }, [onClose, target])

  const closeButton = (
    <Button size="sm" className={css.close} onClick={onClose}>
      <IconCloseOutlineRegular size={16} />
      <span className={css.hiddenLabel}>{renderSlot('settings.close', {})}</span>
    </Button>
  )
  const sectionContent = (
    <>
      {active !== undefined && renderSlot('settings.section', { close: onClose, ...(target ? { fullPage: true } : {}), ...(generalItemIds ? { generalItemIds } : {}) }, { only: group ? 'general' : active })}
      {hasPrivacy && active === 'privacy' && generalIds.includes('session-log-orsus') &&
        renderSlot('settings.section', { close: onClose, ...(target ? { fullPage: true } : {}), generalItemIds: ['session-log-orsus'] }, { only: 'general' })}
    </>
  )
  const body = (
    <>
      {target === null && (active === 'appearance' || active === 'notifications') && <p className={css.description}>{groupDescriptions[active]}</p>}
      {fallback !== undefined && unavailable && <div role="status">
        <EmptyState compact={target === null} illustration="missing" title={missing.heading} body={missing.body} action={
          <Button variant="primary" size="sm" onClick={() => { onSelect(fallback.id) }}>{missing.open(fallback.label)}</Button>
        } />
      </div>}
      {active === 'privacy' ? <div className={css.privacyRows}>{sectionContent}</div> : sectionContent}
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
        {target !== null && mobileOptions.length > 0 && (
          <div className={css.mobilePicker}>
            <kit.SelectMenu
              ariaLabel={sectionsLabel}
              value={active ?? ''}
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
                  title={unavailable ? missing.title
                    : credentials ? credentialsTitle : rows.find(row => row.id === active)?.label ?? ''}
                  {...(subtitleOf(active) === undefined ? {} : { subtitle: subtitleOf(credentials ? 'credentials' : active) })}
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
          missing={{
            title: t('missing.title'), heading: t('missing.heading'), body: t('missing.body'),
            open: name => t('missing.open', { name }),
          }}
          credentialsTitle={t('credentials.nav')}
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

/** {@link SettingsRoot} with the outline of its buttons drawn inside them; the registered shell. */
export const SettingsShell = SettingsRoot
