/** Settings sections open in the main pane when a layout outlet is available.
 * The onboarding coordinator mounts one eligible step at a time. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  ConnectionIndicator, Tooltip, focusWithoutRing, isBehindModal, useModalLayer,
  IconAgentPresetOutlineMedium, IconArchiveOutlineMedium, IconCloseOutlineRegular, IconDataOutlineMedium,
  IconPersonalizationOutlineMedium, IconSettingsOutlineMedium, IconShieldOutlineRegular, IconSparkleRegular,
  IconUserOutlineMedium, PageFrame,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { ConnectionIndicatorState } from '@moonweaveai/dsh-client-ui-primitives'
import type { SettingsRootComponentProps, SettingsSectionRow } from './shell-contract.ts'
import css from './SettingsRoot.module.css'
import { DesktopUpdateIndicator } from './DesktopUpdateIndicator.tsx'

const RECOVERY_CONFIRMATION_MS = 2_000

/** Minimum visible time for the connecting pill; shorter attempts read as flicker. */
const CONNECTING_MIN_VISIBLE_MS = 800

/** Nav glyph by section id; unknown ids fall back to the settings gear. */
function navIcon(id: string) {
  if (id === 'account') return <IconUserOutlineMedium className={css.navIcon} size={16} />
  if (id === 'models') return <IconSparkleRegular className={css.navIcon} size={16} />
  if (id === 'appearance') return <IconPersonalizationOutlineMedium className={css.navIcon} size={16} />
  if (id === 'privacy' || id === 'autonomy') return <IconShieldOutlineRegular className={css.navIcon} size={16} />
  if (id === 'agent-presets') return <IconAgentPresetOutlineMedium className={css.navIcon} size={16} />
  if (id === 'plugins') return <IconDataOutlineMedium className={css.navIcon} size={16} />
  if (id === 'archived-sessions') return <IconArchiveOutlineMedium className={css.navIcon} size={16} />
  return <IconSettingsOutlineMedium className={css.navIcon} size={16} />
}

/**
 * Host the Settings page inside the app layout.
 * @param props - The callback that receives the current page mount node.
 * @returns The portal target for the full-page settings surface.
 */
export function SettingsPageOutlet({ attach }: { attach: (node: HTMLDivElement | null) => void }) {
  return <div className={css.pageMount} ref={attach} data-shell-hide-trail data-shell-hide-bottom />
}

const noPage = () => null
const preferenceGroups = {
  appearance: ['appearance', 'font-size', 'language'],
  autonomy: ['permission', 'inbox-notifications'],
  privacy: ['session-log-cantilune'],
} as const
type PreferenceGroup = keyof typeof preferenceGroups
/** Personal sections follow the person across workspaces; every other section belongs to the workspace. */
const personalOrder = ['account', 'appearance', 'autonomy', 'shortcuts', 'general']
const workspaceOrder = ['models', 'agent-presets', 'agents', 'credentials', 'plugins', 'privacy']
const sectionOrder = [...personalOrder, ...workspaceOrder]
type SettingsScope = 'personal' | 'workspace'
const scopeOf = (id: string): SettingsScope => personalOrder.includes(id) ? 'personal' : 'workspace'
const emptyIds: readonly string[] = []
const noIds = () => emptyIds
const idleSubscribe = () => () => {}

type PanelProps = {
  target: HTMLDivElement | null
  generalIds: readonly string[]
  groupLabels: Record<PreferenceGroup, string>
  groupDescriptions: Pick<Record<PreferenceGroup, string>, 'appearance' | 'autonomy'>
  scopeLabels: Record<SettingsScope, string>
  rows: readonly SettingsSectionRow[]
  renderSlot: SettingsRootComponentProps['renderSlot']
  activeId: string | undefined
  onSelect: (id: string) => void
  onClose: () => void
}

function SettingsPanel({
  target, rows: sections, generalIds, groupLabels, groupDescriptions, scopeLabels, renderSlot, activeId, onSelect, onClose,
}: PanelProps) {
  const groups = target ? (Object.keys(preferenceGroups) as PreferenceGroup[]).map(id => ({
    id, order: 0, label: groupLabels[id], items: preferenceGroups[id].filter(item => generalIds.includes(item)),
  })).filter(group => group.items.length && !sections.some(section => section.id === group.id)) : []
  const hasPrivacy = sections.some(row => row.id === 'privacy')
  const groupAnchor = hasPrivacy ? 'privacy' : 'general'
  const projected = groups.length ? sections.flatMap(row => row.id === groupAnchor ? [...groups, row] : [row]) : sections
  const rows = target ? [
    ...sectionOrder.flatMap(id => projected.filter(row => row.id === id)),
    ...projected.filter(row => !sectionOrder.includes(row.id)),
  ] : projected
  const firstVisible = rows[0]?.id === 'privacy' ? sections.find(row => row.id === 'general')?.id ?? 'privacy' : rows[0]?.id
  const active = rows.find(row => row.id === activeId)?.id ?? (target && rows.find(row => row.id === 'account')?.id) ?? firstVisible
  const group = groups.find(entry => entry.id === active)
  const groupedItems = new Set<string>(groups.flatMap(entry => [...entry.items]))
  if (sections.some(row => row.id === 'shortcuts')) groupedItems.add('shortcuts')
  if (hasPrivacy) groupedItems.add('session-log-cantilune')
  const generalItemIds = group?.items ?? ((target || hasPrivacy) && active === 'general' ? generalIds.filter(id => !groupedItems.has(id)) : undefined)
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
      {(active === 'appearance' || active === 'autonomy') && <p className={css.description}>{groupDescriptions[active]}</p>}
      {active !== undefined && renderSlot('settings.section', { close: onClose, ...(target ? { fullPage: true } : {}), ...(generalItemIds ? { generalItemIds } : {}) }, { only: group ? 'general' : active })}
      {hasPrivacy && active === 'privacy' && generalIds.includes('session-log-cantilune') &&
        renderSlot('settings.section', { close: onClose, ...(target ? { fullPage: true } : {}), generalItemIds: ['session-log-cantilune'] }, { only: 'general' })}
    </>
  )

  // Portalled beside #root like the Modal primitive: a covering surface mounted
  // inside the root would precede the columns' chrome in document order, so a
  // chrome row that declares window drag after it would override its subtraction.
  // Beside the root, base.css's `body > :not(#root)` rule subtracts it instead.
  return createPortal((
    <div className={target ? css.pageLayout : css.overlay} role="presentation">
      {!target && <div className={css.mask} aria-hidden="true" onClick={onClose} />}
      <div ref={panel} tabIndex={-1} data-shortcut-modal={target ? undefined : 'settings'} className={target ? css.pagePanel : css.panel} role={target ? 'region' : 'dialog'} aria-modal={target ? undefined : true} aria-labelledby={titleId}>
        <nav className={css.nav} aria-labelledby={titleId}>
          <h1 className={css.navTitle} id={titleId} tabIndex={-1}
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
                  width="content"
                  actions={<div className={css.actions}>{renderSlot('settings.action', {})}{closeButton}</div>}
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
  const { generalItems, pageHost } = props
  const subscribeGeneralItems = useCallback((listener: () => void) =>
    generalItems === undefined ? idleSubscribe() : generalItems.subscribe(listener), [generalItems])
  const generalIds = useSyncExternalStore(subscribeGeneralItems, () => generalItems === undefined ? noIds() : generalItems.getSnapshot())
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
          groupLabels={{ appearance: t('appearance.nav'), autonomy: t('autonomy.nav'), privacy: t('privacy.nav') }}
          groupDescriptions={{ appearance: t('appearance.description'), autonomy: t('autonomy.description') }}
          scopeLabels={{ personal: t('scope.personal'), workspace: t('scope.workspace') }}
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
