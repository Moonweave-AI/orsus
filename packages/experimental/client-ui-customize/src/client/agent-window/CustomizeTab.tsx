/**
 * Right-sidebar "Customize" tab for every agent window: connected apps and scope for this Session, skills with a link
 * to the agent's settings, approval mode, model, and persistence to every Session of a resident.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window/CustomizeTab
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { FileText, Plus, SlidersHorizontal } from 'lucide-react'
import { ErrorBar,
  Button, ErrorState, IconButton, Skeleton, Switch, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from '../BrandAppMark.tsx'
import type {
  SidebarRightGuideEntryOwnerProps, UseSidebarRightTabInfo,
} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import { useOutcomeNotice } from '../outcome-notice.ts'
import type { SkillEntity } from '../types.ts'
import { FullAccessDialog } from './Dialogs.tsx'
import { AgentWindowGuideEntry, AgentWindowTabFrame, useAgentWindowTab } from './TabFrame.tsx'
import { buildCustomizeAppRows } from './model.ts'
import type { AgentWindowBridge, WindowApprovalMode } from './services.ts'
import css from './agent-window.module.css'

/** Props passed to {@link CustomizeTabView}. */
export interface CustomizeTabViewProps {
  readonly sessionId: string
  readonly bridge: AgentWindowBridge
  readonly useTabInfo: UseSidebarRightTabInfo
}

type SelectionState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly ids: readonly string[] | undefined }
  | { readonly phase: 'error' }

type SessionSkillsState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly names: readonly string[] | undefined }
  | { readonly phase: 'error' }

function localizedSkillName(skill: SkillEntity, isZh: boolean): string {
  const [zhName, enName] = skill.name
  return isZh ? (zhName || enName) : (enName || zhName)
}

function isSkillEnabledForWindow(
  skill: SkillEntity,
  agentId: string | undefined,
  sessionNames: readonly string[] | undefined,
): boolean {
  if (!skill.on) return false
  if (agentId !== undefined) {
    return skill.agents.includes(agentId)
  }
  if (sessionNames !== undefined) {
    const [, enName] = skill.name
    return sessionNames.includes(skill.id) || sessionNames.includes(enName)
  }
  return skill.on
}

/**
 * Render the agent-window Customize right-sidebar tab body.
 * @param props - Session id, operational bridge, and tab visibility hook.
 * @returns the Customize tab body.
 */
export function CustomizeTabView({
  sessionId,
  bridge,
  useTabInfo,
}: CustomizeTabViewProps): ReactNode {
  const { t, customizeT } = bridge
  const [reloadToken, setReloadToken] = useState(0)
  const handleRefresh = useCallback((): void => {
    bridge.reloadAll()
    setReloadToken(prev => prev + 1)
  }, [bridge])
  const { tab, model, apps, agent } = useAgentWindowTab(bridge, sessionId, useTabInfo, handleRefresh)
  const approvalSubscribe = useCallback(
    (listener: () => void) => bridge.subscribeApprovalMode(sessionId, listener),
    [bridge, sessionId],
  )
  const projectedApproval = useSyncExternalStore(
    approvalSubscribe,
    () => bridge.readApprovalMode(sessionId, agent.person?.autonomy),
    () => bridge.readApprovalMode(sessionId, agent.person?.autonomy),
  )
  const modelSubscribe = useCallback(
    (listener: () => void) => bridge.subscribeModelSnapshot(sessionId, listener),
    [bridge, sessionId],
  )
  const modelSnap = useSyncExternalStore(
    modelSubscribe,
    () => bridge.readModelSnapshot(sessionId, agent.person?.model),
    () => bridge.readModelSnapshot(sessionId, agent.person?.model),
  )

  const { notice, setNotice, run } = useOutcomeNotice(customizeT)
  const [appSelection, setAppSelection] = useState<SelectionState>({ phase: 'idle' })
  const [sessionSkills, setSessionSkills] = useState<SessionSkillsState>({ phase: 'idle' })
  const [appBusyId, setAppBusyId] = useState<string | null>(null)
  const [skillBusyId, setSkillBusyId] = useState<string | null>(null)
  const [localApprovalOverride, setLocalApprovalOverride] = useState<WindowApprovalMode | null>(null)
  const [localModelOverride, setLocalModelOverride] = useState<string | null>(null)
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false)
  const [savingEvery, setSavingEvery] = useState(false)

  // Remote fetches run strictly while the tab is visible and abort when hidden or unmounted.
  useEffect(() => {
    if (!tab.visible) return
    bridge.ensureAuxKindsLoaded()
    const lifetime = new AbortController()
    setAppSelection(prev => (prev.phase === 'ready' ? prev : { phase: 'loading' }))
    setSessionSkills(prev => (prev.phase === 'ready' ? prev : { phase: 'loading' }))
    void bridge.loadAppSelection(sessionId, agent.agentId, lifetime.signal).then((ans) => {
      if (lifetime.signal.aborted) return
      setAppSelection(ans.ok ? { phase: 'ready', ids: ans.ids } : { phase: 'error' })
    })
    void bridge.loadSessionSkills(sessionId, lifetime.signal).then((ans) => {
      if (lifetime.signal.aborted) return
      setSessionSkills(ans.ok ? { phase: 'ready', names: ans.names } : { phase: 'error' })
    })
    void bridge.loadSessionModels(sessionId)
    return () => { lifetime.abort() }
  }, [tab.visible, bridge, sessionId, agent.agentId, reloadToken])

  useEffect(() => {
    setLocalApprovalOverride(null)
    setLocalModelOverride(null)
  }, [sessionId])

  const readOnly = model.viewer === true || !model.online
  const residentAgentId = agent.isResident ? agent.agentId : undefined
  const isZh = customizeT('locale.code') === 'zh'
  const effectiveApproval = localApprovalOverride ?? projectedApproval
  const effectiveModelId = localModelOverride ?? modelSnap.currentId

  const selectedAppIds = appSelection.phase === 'ready' ? appSelection.ids : undefined
  const appRows = useMemo(
    () => (apps.data === undefined ? [] : buildCustomizeAppRows(apps.data, selectedAppIds, t)),
    [apps.data, selectedAppIds, t],
  )
  const approvalOptions = useMemo(() => [
    { id: 'ask' as const, label: t('cu.mode.ask') },
    { id: 'auto' as const, label: t('cu.mode.auto') },
    { id: 'full' as const, label: t('cu.mode.full') },
  ], [t])
  const modelSelectOptions = useMemo(
    () => modelSnap.options.map(opt => ({ id: opt.id, label: opt.label })),
    [modelSnap.options],
  )

  const initialLoading = model.status === 'loading'
    && model.skills.length === 0
    && apps.data === undefined
  const fatalError = model.status === 'error'
    && model.skills.length === 0
    && apps.data === undefined

  const handleToggleApp = (connectionId: string, nextOn: boolean): void => {
    if (apps.data === undefined) return
    const allIds = apps.data.connections.map(conn => conn.id)
    const currentIds = selectedAppIds ?? allIds
    const nextIds = nextOn
      ? (currentIds.includes(connectionId) ? currentIds : [...currentIds, connectionId])
      : currentIds.filter(id => id !== connectionId)
    const previous = appSelection
    setAppSelection({ phase: 'ready', ids: nextIds })
    setAppBusyId(connectionId)
    void bridge.saveAppSelection({ kind: 'session', id: sessionId }, nextIds).then((ok) => {
      if (ok) {
        setNotice({ text: t('cu.apps.updated'), tone: 'success' })
      } else {
        setAppSelection(previous)
        setNotice({ text: customizeT('reason.generic'), tone: 'danger' })
      }
    }).finally(() => {
      setAppBusyId(current => (current === connectionId ? null : current))
    })
  }

  const handleToggleSkill = (skill: SkillEntity, nextOn: boolean): void => {
    setSkillBusyId(skill.id)
    void run(
      bridge.toggleSkill(skill, residentAgentId, nextOn),
      customizeT('skillSaved'),
    ).finally(() => {
      setSkillBusyId(current => (current === skill.id ? null : current))
    })
  }

  const applyApprovalMode = (mode: WindowApprovalMode): void => {
    const prior = localApprovalOverride
    setLocalApprovalOverride(mode)
    void bridge.setApprovalMode(sessionId, mode).then((ok) => {
      if (!ok) {
        setLocalApprovalOverride(prior)
        setNotice({ text: customizeT('reason.generic'), tone: 'danger' })
      }
    })
  }

  const handleSelectApproval = (id: string): void => {
    const mode: WindowApprovalMode = id === 'ask' ? 'ask' : id === 'full' ? 'full' : 'auto'
    if (mode === effectiveApproval) return
    if (mode === 'full') {
      setConfirmingFullAccess(true)
      return
    }
    applyApprovalMode(mode)
  }

  const handleSelectModel = (choiceId: string): void => {
    if (choiceId === effectiveModelId) return
    const prior = localModelOverride
    setLocalModelOverride(choiceId)
    void bridge.selectSessionModel(sessionId, choiceId).then((ok) => {
      if (!ok) {
        setLocalModelOverride(prior)
        setNotice({ text: customizeT('reason.generic'), tone: 'danger' })
      }
    })
  }

  const handleSaveForEverySession = (): void => {
    if (!agent.isResident || agent.agentId === undefined || savingEvery) return
    const allIds = apps.data?.connections.map(conn => conn.id)
    const appIdsToPersist = selectedAppIds ?? allIds
    setSavingEvery(true)
    void bridge.saveForEverySession({
      agentId: agent.agentId,
      appIds: appIdsToPersist,
      approvalMode: effectiveApproval,
      modelRoute: effectiveModelId ?? undefined,
    }).then((ok) => {
      if (ok) {
        setNotice({ text: t('cu.savedEvery', { agent: agent.agentName }), tone: 'success' })
      } else {
        setNotice({ text: customizeT('reason.generic'), tone: 'danger' })
      }
    }).finally(() => {
      setSavingEvery(false)
    })
  }

  const overlays = confirmingFullAccess && (
    <FullAccessDialog
      agentName={agent.agentName}
      t={t}
      onConfirm={() => {
        setConfirmingFullAccess(false)
        applyApprovalMode('full')
      }}
      onClose={() => { setConfirmingFullAccess(false) }}
    />
  )

  return (
    <AgentWindowTabFrame
      tabId="customize"
      online={model.online}
      viewer={model.viewer === true}
      t={t}
      notice={notice}
      onClearNotice={() => { setNotice(null) }}
      overlays={overlays}
    >
      {initialLoading ? (
        <div className={css.skeletonGroup} role="status" aria-busy="true" aria-label={t('loading.customize')}>
          {[0, 1, 2, 3].map(index => (
            <div key={index} className={css.itemSkeleton}>
              <Skeleton width={20} height={20} radius={6} delayMs={0} />
              <div className={css.itemSkeletonText}>
                <Skeleton width="58%" height={12} delayMs={0} />
                <Skeleton width="38%" height={10} delayMs={0} />
              </div>
            </div>
          ))}
        </div>
      ) : fatalError ? (
        <ErrorState
          compact
          illustration="offline"
          title={t('error.customize.title')}
          desc={t('error.customize.desc')}
          retryLabel={t('retry')}
          onRetry={handleRefresh}
        />
      ) : (
        <>
          {/* Apps section */}
          <section className={css.section} aria-label={t('cu.apps')}>
            <div className={css.sectionHead}>
              <h3 className={css.sectionTitle}>{t('cu.apps')}</h3>
              <IconButton
                icon={Plus}
                size="xs"
                label={t('cu.apps.connect')}
                disabled={model.viewer === true}
                onClick={() => { bridge.openCustomizeTab('apps') }}
              />
            </div>
            {apps.status === 'loading' || appSelection.phase === 'loading' ? (
              <div className={css.skeletonGroup}>
                {[0, 1].map(index => (
                  <div key={index} className={css.itemSkeleton}>
                    <Skeleton width={20} height={20} radius={6} delayMs={0} />
                    <div className={css.itemSkeletonText}>
                      <Skeleton width="54%" height={12} delayMs={0} />
                      <Skeleton width="40%" height={10} delayMs={0} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (apps.status === 'error' && apps.data === undefined) || appSelection.phase === 'error' ? (
              <div className={`${css.banner} ${css.bannerDanger}`} role="alert">
                <span>{t('error.apps.desc')}</span>
                <Button size="xs" variant="secondary" onClick={handleRefresh}>{t('retry')}</Button>
              </div>
            ) : appRows.length === 0 ? (
              <p className={css.quietHint}>
                <span>{t('cu.apps.empty')}</span>
                <button
                  type="button"
                  className={css.linkBtn}
                  disabled={model.viewer === true}
                  onClick={() => { bridge.openCustomizeTab('apps') }}
                >
                  {t('cu.apps.connect')}
                </button>
              </p>
            ) : (
              <ul className={css.list}>
                {appRows.map(row => (
                  <li
                    key={row.id}
                    className={css.itemRow}
                    data-off={!row.enabled ? 'true' : undefined}
                    data-connection-id={row.id}
                  >
                    <BrandAppMark name={row.name} mark={row.mark} size={20} />
                    <span className={css.itemBody}>
                      <span className={css.itemName} title={row.name}>{row.name}</span>
                      <span className={css.itemSub} title={row.subtitle}>{row.subtitle}</span>
                    </span>
                    <Switch
                      size="sm"
                      checked={row.enabled}
                      label={row.name}
                      disabled={readOnly || appBusyId === row.id}
                      onChange={(next) => { handleToggleApp(row.id, next) }}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Skills section */}
          <section className={css.section} aria-label={t('cu.skills')}>
            <div className={css.sectionHead}>
              <h3 className={css.sectionTitle}>{t('cu.skills')}</h3>
              <IconButton
                icon={Plus}
                size="xs"
                label={t('cu.skills.add')}
                disabled={model.viewer === true}
                onClick={() => { bridge.openCustomizeTab('skills') }}
              />
            </div>
            {sessionSkills.phase === 'error' && (
              <ErrorBar>
                <span>{t('error.skills.desc')}</span>
                <Button size="xs" variant="secondary" onClick={handleRefresh}>{t('retry')}</Button>
              </ErrorBar>
            )}
            {sessionSkills.phase !== 'error' && model.skills.length === 0 ? (
              <p className={css.quietHint}>{t('cu.skills.empty')}</p>
            ) : model.skills.length > 0 ? (
              <ul className={css.list}>
                {model.skills.map((skill) => {
                  const label = localizedSkillName(skill, isZh)
                  const active = isSkillEnabledForWindow(
                    skill,
                    residentAgentId,
                    sessionSkills.phase === 'ready' ? sessionSkills.names : undefined,
                  )
                  return (
                    <li key={skill.id} className={css.itemRow} data-off={!active ? 'true' : undefined}>
                      <span className={css.itemIcon} aria-hidden="true"><FileText size={16} /></span>
                      <span className={css.itemBody}>
                        <span className={css.itemName} title={label}>{label}</span>
                      </span>
                      <Switch
                        size="sm"
                        checked={active}
                        label={label}
                        disabled={readOnly || (residentAgentId === undefined && skill.scope === 'plugin') || skillBusyId === skill.id}
                        onChange={(next) => { handleToggleSkill(skill, next) }}
                      />
                    </li>
                  )
                })}
              </ul>
            ) : null}
            <p className={css.quietHint}>
              <span>
                {agent.isResident
                  ? t('cu.skills.agentNote', { agent: agent.agentName })
                  : t('cu.skills.spaceNote')}
              </span>
              <button
                type="button"
                className={css.linkBtn}
                onClick={() => { bridge.openAgentSettings(agent.agentId) }}
              >
                {agent.isResident
                  ? t('cu.skills.openAgent', { agent: agent.agentName })
                  : t('cu.skills.openSkills')}
              </button>
            </p>
          </section>

          {/* How <agent> works here */}
          <section className={css.section} aria-label={t('cu.howWorks', { agent: agent.agentName })}>
            <div className={css.sectionHead}>
              <h3 className={css.sectionTitle}>{t('cu.howWorks', { agent: agent.agentName })}</h3>
            </div>
            <div className={css.controlList}>
              <div className={css.controlRow}>
                <span className={css.controlLabel}>{t('cu.changes')}</span>
                <div className={css.controlSelect}>
                  <kit.SelectMenu<WindowApprovalMode>
                    size="sm"
                    triggerWidth="full"
                    ariaLabel={t('cu.changes')}
                    placeholder={t('cu.mode.auto')}
                    value={effectiveApproval}
                    disabled={readOnly}
                    onChange={handleSelectApproval}
                    options={approvalOptions}
                  />
                </div>
              </div>

              <div className={css.controlRow}>
                <span className={css.controlLabel}>{t('cu.model')}</span>
                <div className={css.controlSelect}>
                  <kit.SelectMenu
                    size="sm"
                    triggerWidth="full"
                    ariaLabel={t('cu.model')}
                    placeholder={modelSelectOptions.length === 0 ? t('cu.model.default') : t('cu.model.placeholder')}
                    value={effectiveModelId ?? undefined}
                    disabled={readOnly || modelSelectOptions.length === 0 || modelSnap.status === 'selecting'}
                    onChange={handleSelectModel}
                    options={modelSelectOptions}
                  />
                </div>
              </div>
            </div>
          </section>

          {/* Session vs resident persistence footer */}
          <footer className={css.scopeFooter}>
            <span>{!agent.isResident && model.skills.length > 0 ? t('cu.sessionOnlyWithSpaceSkills') : t('cu.sessionOnly')}</span>
            {agent.isResident && agent.agentId !== undefined && model.viewer !== true && (
              <button
                type="button"
                className={css.linkBtn}
                disabled={!model.online || savingEvery}
                onClick={handleSaveForEverySession}
              >
                {savingEvery ? t('cu.savingEvery') : t('cu.useForEvery', { agent: agent.agentName })}
              </button>
            )}
          </footer>
        </>
      )}
    </AgentWindowTabFrame>
  )
}

/**
 * Render the Customize tab chip title.
 * @param props - localized tab title text.
 * @returns the tab title span.
 */
export function CustomizeTabTitle({ label }: { readonly label: string }): ReactNode {
  return <span className={css.tabChipTitle}>{label}</span>
}

/**
 * Render the Customize guide entry capsule inside the right-sidebar blank guide.
 * @param props - guide entry copy and enclosing tab info hook.
 * @returns the guide launch button.
 */
export function CustomizeGuideEntry(
  props: SidebarRightGuideEntryOwnerProps & { readonly useTabInfo: UseSidebarRightTabInfo },
): ReactNode {
  return <AgentWindowGuideEntry icon={<SlidersHorizontal size={16} />} {...props} />
}
