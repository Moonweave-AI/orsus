/**
 * Four-tab Memory Settings Dialog:
 * 1. Engine & models (Orsus configured LLM binding with zero separate API keys and actionable
 *    `LLM_NOT_CONFIGURED` guidance, live `model_runs` token usage, Local Embedded vs PostgreSQL
 *    storage selector + connection test, 3-tier local Embedding + Fast Reranker manager, and
 *    self-healing Doctor health check)
 * 2. Sync & maintenance (workspace backfill, consolidation, JSON/Markdown export, Backup & tombstone-safe restore)
 * 3. Graph & physics (color mode, node sizing, relation labels, opacity, repulsion/link/collision sliders)
 * 4. Client access (OpenMemory per-client ACL read/write/pause controls)
 */

import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerBackupResult,
  MemoryExplorerClientAcl,
  MemoryExplorerClientAnalytics,
  MemoryExplorerDoctorRemediationAction,
  MemoryExplorerDoctorReport,
  MemoryExplorerEngineStatus,
  MemoryExplorerLlmRoleOverrides,
  MemoryExplorerLocalModelActionRequest,
  MemoryExplorerRestoreResult,
  MemoryExplorerTestPostgresResult,
  MemoryExplorerUpdateEngineSettingsRequest,
} from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import {
  DEFAULT_GRAPH_PHYSICS,
  type GraphAppearancePrefs,
  type GraphColorMode,
  type GraphNodeScale,
  type GraphPhysicsPrefs,
} from '../state/model.ts'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemorySettingsDialog}. */
export interface MemorySettingsDialogProps {
  readonly t: KnowledgeTranslate
  readonly open: boolean
  readonly appearance: GraphAppearancePrefs
  readonly physics: GraphPhysicsPrefs
  readonly clientAcls: readonly MemoryExplorerClientAcl[]
  readonly clientAnalytics: readonly MemoryExplorerClientAnalytics[]
  readonly engineStatus?: MemoryExplorerEngineStatus | null | undefined
  readonly onClose: () => void
  readonly onUpdateAppearance: (patch: Partial<GraphAppearancePrefs>) => void
  readonly onUpdatePhysics: (patch: Partial<GraphPhysicsPrefs>) => void
  readonly onReheatGraph: () => void
  readonly onSyncWorkspace: (force: boolean) => void
  readonly onConsolidate: () => void
  readonly onExport: (format: 'json' | 'markdown') => void
  readonly onSetClientAcl: (clientId: string, patch: { paused?: boolean; canRead?: boolean; canWrite?: boolean }) => void
  readonly onUpdateEngineSettings?: ((patch: MemoryExplorerUpdateEngineSettingsRequest) => Promise<void>) | undefined
  readonly onTestPostgresConnection?: ((connectionString: string) => Promise<MemoryExplorerTestPostgresResult | null>) | undefined
  readonly onManageLocalModel?: ((action: MemoryExplorerLocalModelActionRequest) => Promise<void>) | undefined
  readonly onRunEngineDoctor?: (() => Promise<MemoryExplorerDoctorReport | null>) | undefined
  readonly onRepairEngine?: ((action: MemoryExplorerDoctorRemediationAction) => Promise<void>) | undefined
  readonly onCreateBackup?: (() => Promise<MemoryExplorerBackupResult | null>) | undefined
  readonly onRestoreBackup?: ((backupPath: string) => Promise<MemoryExplorerRestoreResult | null>) | undefined
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
}

const DEFAULT_STATUS: MemoryExplorerEngineStatus = {
  storageMode: 'embedded',
  postgresConfigured: false,
  llm: {
    configured: false,
    availableModels: [],
    roleOverrides: {},
    offlineFallbackActive: false,
  },
  localModel: {
    tier: 'tier0_bm25',
    diskMb: 0,
    ramMb: 0,
    maxRecommendedDiskMb: 600,
    maxRecommendedRamMb: 1024,
    lowRamProtected: false,
    state: 'ready',
  },
  doctor: {
    status: 'degraded',
    checkedAt: '',
    database: { ready: true, detail: '' },
    models: { ready: false, degraded: true, detail: '' },
    indexes: { ready: true, detail: '' },
  },
}

const LLM_ROLE_ITEMS: readonly { readonly key: keyof MemoryExplorerLlmRoleOverrides; readonly labelKey: KnowledgeKey }[] = [
  { key: 'router', labelKey: 'memory.settings.llmRoleRouter' },
  { key: 'writer', labelKey: 'memory.settings.llmRoleWriter' },
  { key: 'resolver', labelKey: 'memory.settings.llmRoleResolver' },
  { key: 'judge', labelKey: 'memory.settings.llmRoleJudge' },
  { key: 'answer', labelKey: 'memory.settings.llmRoleAnswer' },
]

const DOCTOR_STATUS_KEYS: Readonly<Record<MemoryExplorerDoctorReport['status'], KnowledgeKey>> = {
  ready: 'memory.settings.doctorStatus.ready',
  degraded: 'memory.settings.doctorStatus.degraded',
  not_ready: 'memory.settings.doctorStatus.not_ready',
}

const RUNTIME_SOURCE_KEYS: Readonly<
  Record<NonNullable<MemoryExplorerEngineStatus['localModel']['runtimeSource']>, KnowledgeKey>
> = {
  provisioned: 'memory.settings.runtimeSource.provisioned',
  prebundled: 'memory.settings.runtimeSource.prebundled',
  explicit: 'memory.settings.runtimeSource.explicit',
  env: 'memory.settings.runtimeSource.env',
  path: 'memory.settings.runtimeSource.path',
  missing: 'memory.settings.runtimeSource.missing',
}

const ACTIONABLE_REMEDIATION_KEYS: Readonly<Partial<Record<MemoryExplorerDoctorRemediationAction, KnowledgeKey>>> = {
  provision_runtime: 'memory.settings.remediation.provision_runtime',
  install_tier1_eco: 'memory.settings.remediation.install_tier1_eco',
  install_tier1_balanced: 'memory.settings.remediation.install_tier1_balanced',
  start_runtime: 'memory.settings.remediation.start_runtime',
  restart_runtime: 'memory.settings.remediation.restart_runtime',
  reindex_storage: 'memory.settings.remediation.reindex_storage',
}

function parseGraphColorMode(value: string): GraphColorMode | undefined {
  if (value === 'community' || value === 'neutral') return value
  return undefined
}

function parseGraphNodeScale(value: string): GraphNodeScale | undefined {
  if (value === 'degree' || value === 'uniform') return value
  return undefined
}

/**
 * Render the Memory Settings modal housing engine/model configuration (bound to Orsus Settings with zero
 * separate API keys), maintenance tools, graph physics, and per-client ACLs.
 * @param props - current preferences, engine status, client ACL records, and mutation handlers.
 * @returns modal dialog element.
 */
export function MemorySettingsDialog({
  t,
  open,
  appearance,
  physics,
  clientAcls,
  clientAnalytics,
  engineStatus,
  onClose,
  onUpdateAppearance,
  onUpdatePhysics,
  onReheatGraph,
  onSyncWorkspace,
  onConsolidate,
  onExport,
  onSetClientAcl,
  onUpdateEngineSettings,
  onTestPostgresConnection,
  onManageLocalModel,
  onRunEngineDoctor,
  onRepairEngine,
  onCreateBackup,
  onRestoreBackup,
  onOpenOrsusModelSettings,
}: MemorySettingsDialogProps): ReactElement {
  const [tab, setTab] = useState<'runtime' | 'engine' | 'graph' | 'clients'>('runtime')
  const status = engineStatus ?? DEFAULT_STATUS

  const [storageDraft, setStorageDraft] = useState<'embedded' | 'postgres'>(status.storageMode)
  const [pgUrlDraft, setPgUrlDraft] = useState('')
  const [testingPg, setTestingPg] = useState(false)
  const [pgTestResult, setPgTestResult] = useState<MemoryExplorerTestPostgresResult | null>(null)
  const [savingEngine, setSavingEngine] = useState(false)
  const [runningDoctor, setRunningDoctor] = useState(false)
  const [repairingEngine, setRepairingEngine] = useState(false)
  const [busyLocalModel, setBusyLocalModel] = useState(false)
  const [creatingBackup, setCreatingBackup] = useState(false)
  const [lastBackup, setLastBackup] = useState<MemoryExplorerBackupResult | null>(null)
  const [restorePathDraft, setRestorePathDraft] = useState('')
  const [restoringBackup, setRestoringBackup] = useState(false)
  const [lastRestore, setLastRestore] = useState<MemoryExplorerRestoreResult | null>(null)

  useEffect(() => {
    setStorageDraft(status.storageMode)
  }, [status.storageMode, open])

  const clientIds = [...new Set([
    ...clientAcls.map(c => c.clientId),
    ...clientAnalytics.map(c => c.clientId),
  ])]
  const aclById = new Map(clientAcls.map(c => [c.clientId, c]))

  const handleSaveStorage = async (): Promise<void> => {
    if (onUpdateEngineSettings === undefined || savingEngine) return
    setSavingEngine(true)
    try {
      await onUpdateEngineSettings({
        storageMode: storageDraft,
        ...(storageDraft === 'postgres' && pgUrlDraft.trim().length > 0
          ? { postgresUrl: pgUrlDraft.trim() }
          : {}),
      })
    } finally {
      setSavingEngine(false)
    }
  }

  const handleTestPg = async (): Promise<void> => {
    if (onTestPostgresConnection === undefined || testingPg || pgUrlDraft.trim().length === 0) return
    setTestingPg(true)
    setPgTestResult(null)
    try {
      const res = await onTestPostgresConnection(pgUrlDraft.trim())
      setPgTestResult(res)
    } finally {
      setTestingPg(false)
    }
  }

  const handleRoleOverrideChange = async (role: keyof MemoryExplorerLlmRoleOverrides, value: string): Promise<void> => {
    if (onUpdateEngineSettings === undefined || savingEngine) return
    setSavingEngine(true)
    try {
      const nextEntries = Object.entries(status.llm.roleOverrides).filter(([key]) => key !== role)
      if (value.length > 0) nextEntries.push([role, value])
      const nextOverrides: MemoryExplorerLlmRoleOverrides = Object.fromEntries(nextEntries)
      await onUpdateEngineSettings({ llmRoleOverrides: nextOverrides })
    } finally {
      setSavingEngine(false)
    }
  }

  const handleLocalModelAction = async (
    action: MemoryExplorerLocalModelActionRequest['action'],
    tier?: 'tier1_eco' | 'tier1_balanced',
  ): Promise<void> => {
    if (onManageLocalModel === undefined || busyLocalModel) return
    setBusyLocalModel(true)
    try {
      await onManageLocalModel({
        action,
        ...(tier === undefined ? {} : { tier, provisionRuntimeIfMissing: true }),
      })
    } finally {
      setBusyLocalModel(false)
    }
  }

  const handleDoctor = async (): Promise<void> => {
    if (onRunEngineDoctor === undefined || runningDoctor) return
    setRunningDoctor(true)
    try {
      await onRunEngineDoctor()
    } finally {
      setRunningDoctor(false)
    }
  }

  const handleRepair = async (action: MemoryExplorerDoctorRemediationAction): Promise<void> => {
    if (onRepairEngine === undefined || repairingEngine) return
    setRepairingEngine(true)
    try {
      await onRepairEngine(action)
    } finally {
      setRepairingEngine(false)
    }
  }

  const handleBackup = async (): Promise<void> => {
    if (onCreateBackup === undefined || creatingBackup) return
    setCreatingBackup(true)
    try {
      const res = await onCreateBackup()
      if (res !== null) {
        setLastBackup(res)
        setRestorePathDraft(res.backupPath)
      }
    } finally {
      setCreatingBackup(false)
    }
  }

  const handleRestore = async (): Promise<void> => {
    const trimmed = restorePathDraft.trim()
    if (onRestoreBackup === undefined || restoringBackup || trimmed.length === 0) return
    setRestoringBackup(true)
    try {
      const res = await onRestoreBackup(trimmed)
      if (res !== null) setLastRestore(res)
    } finally {
      setRestoringBackup(false)
    }
  }

  const localStateText = status.localModel.state === 'downloading'
    ? t('memory.settings.localState.downloading', { pct: Math.round(status.localModel.progressPercent ?? 0) })
    : status.localModel.state === 'loading'
      ? t('memory.settings.localState.loading')
      : status.localModel.state === 'not_downloaded'
        ? t('memory.settings.localState.not_downloaded')
        : status.localModel.state === 'error'
          ? t('memory.settings.localState.error')
          : t('memory.settings.localState.ready')

  const defaultModelDisplay = status.llm.configured && status.llm.defaultModel !== undefined
    ? `${status.llm.defaultProvider !== undefined ? `${status.llm.defaultProvider} / ` : ''}${status.llm.defaultModel}`
    : t('memory.settings.llmOfflineLabel')

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('memory.settings.title')}
      closeLabel={t('memory.detail.close')}
      style={{ maxWidth: 580, width: '100%' }}
    >
      <div className={css.settingsTabs} role="tablist" aria-label={t('memory.settings.title')}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'runtime'}
          data-active={tab === 'runtime' || undefined}
          className={css.settingsTab}
          onClick={() => { setTab('runtime') }}
        >
          {t('memory.settings.tabRuntime')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'engine'}
          data-active={tab === 'engine' || undefined}
          className={css.settingsTab}
          onClick={() => { setTab('engine') }}
        >
          {t('memory.settings.tabEngine')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'graph'}
          data-active={tab === 'graph' || undefined}
          className={css.settingsTab}
          onClick={() => { setTab('graph') }}
        >
          {t('memory.settings.tabGraph')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'clients'}
          data-active={tab === 'clients' || undefined}
          className={css.settingsTab}
          onClick={() => { setTab('clients') }}
        >
          {t('memory.settings.tabClients')}
        </button>
      </div>

      {tab === 'runtime' && (
        <div className={css.settingsScroll} data-memory-engine-settings="">
          {/* 1. Orsus Configured LLM Binding (Zero Separate API Keys) */}
          <section className={css.settingsCard} data-settings-section="llm">
            <div className={css.settingsCardHead}>
              <h3 className={css.settingsCardTitle}>{t('memory.settings.llmHeading')}</h3>
              <span className={css.statusBadge} data-tone={status.llm.configured ? 'ready' : undefined}>
                {defaultModelDisplay}
              </span>
            </div>
            {!status.llm.configured && (
              <div className={css.llmNoticeBanner} role="alert" data-llm-not-configured="">
                <span className={css.storageOptionTitle}>{t('memory.settings.llmNotConfiguredBanner')}</span>
                <p className={css.inspSub}>{t('memory.settings.llmNotConfiguredDesc')}</p>
                {onOpenOrsusModelSettings !== undefined && (
                  <div className={css.actionRow}>
                    <button
                      type="button"
                      className={`${css.actionBtn} ${css.actionBtnAccent}`}
                      onClick={() => {
                        onClose()
                        onOpenOrsusModelSettings()
                      }}
                    >
                      {t('memory.settings.openOrsusModels')}
                    </button>
                  </div>
                )}
              </div>
            )}
            <p className={css.inspSub}>{t('memory.settings.llmNoKeysNote')}</p>
            <dl className={css.propList}>
              <div className={css.propRow}>
                <dt className={css.propKey}>{t('memory.settings.llmDefaultLabel')}</dt>
                <dd className={`${css.propVal} ${css.propMono}`}>{defaultModelDisplay}</dd>
              </div>
            </dl>
            {status.llm.configured && onOpenOrsusModelSettings !== undefined && (
              <div className={css.actionRow}>
                <button
                  type="button"
                  className={css.actionBtn}
                  onClick={() => {
                    onClose()
                    onOpenOrsusModelSettings()
                  }}
                >
                  {t('memory.settings.openOrsusModels')}
                </button>
              </div>
            )}
            {status.llm.availableModels.length > 0 && (
              <div className={css.formRow2}>
                {LLM_ROLE_ITEMS.map(({ key, labelKey }) => {
                  const currentValue = status.llm.roleOverrides[key] ?? ''
                  return (
                    <div key={key} className={css.formField}>
                      <label className={css.filterLabel} htmlFor={`mem-llm-role-${key}`}>
                        {t(labelKey)}
                      </label>
                      <select
                        id={`mem-llm-role-${key}`}
                        className={css.nativeSelect}
                        disabled={savingEngine}
                        value={currentValue}
                        onChange={(e) => { void handleRoleOverrideChange(key, e.target.value) }}
                      >
                        <option value="">{t('memory.settings.llmUseDefault')}</option>
                        {status.llm.availableModels.map((option) => {
                          const route = `${option.provider}/${option.model}`
                          return (
                            <option key={route} value={route}>
                              {option.label ?? route}
                            </option>
                          )
                        })}
                      </select>
                    </div>
                  )
                })}
              </div>
            )}
            {status.tokenUsage !== undefined && (
              <div className={css.inspSection} data-settings-section="token-usage">
                <span className={css.filterLabel}>{t('memory.settings.usageHeading')}</span>
                <dl className={css.propList}>
                  <div className={css.propRow}>
                    <dt className={css.propKey}>{t('memory.settings.usageCalls')}</dt>
                    <dd className={`${css.propVal} ${css.propMono}`}>{status.tokenUsage.totalCalls}</dd>
                  </div>
                  <div className={css.propRow}>
                    <dt className={css.propKey}>{t('memory.settings.usageTokens')}</dt>
                    <dd className={`${css.propVal} ${css.propMono}`}>
                      {(status.tokenUsage.totalPromptTokens + status.tokenUsage.totalCompletionTokens).toLocaleString()}
                    </dd>
                  </div>
                  <div className={css.propRow}>
                    <dt className={css.propKey}>{t('memory.settings.usageCost')}</dt>
                    <dd className={`${css.propVal} ${css.propMono}`}>
                      {`$${status.tokenUsage.estimatedCostUsd.toFixed(4)}`}
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </section>

          {/* 2. Storage Engine Selector (Local Embedded Default vs PostgreSQL + ParadeDB) */}
          <section className={css.settingsCard} data-settings-section="storage">
            <div className={css.settingsCardHead}>
              <h3 className={css.settingsCardTitle}>{t('memory.settings.storageHeading')}</h3>
            </div>

            <label
              className={css.storageOption}
              data-selected={storageDraft === 'embedded' || undefined}
            >
              <input
                type="radio"
                name="memory-storage-mode"
                value="embedded"
                checked={storageDraft === 'embedded'}
                onChange={() => { setStorageDraft('embedded'); setPgTestResult(null) }}
              />
              <span className={css.storageOptionBody}>
                <span className={css.storageOptionTitle}>{t('memory.settings.storageEmbedded')}</span>
                <span className={css.inspSub}>{t('memory.settings.storageEmbeddedDesc')}</span>
              </span>
            </label>

            <label
              className={css.storageOption}
              data-selected={storageDraft === 'postgres' || undefined}
            >
              <input
                type="radio"
                name="memory-storage-mode"
                value="postgres"
                checked={storageDraft === 'postgres'}
                onChange={() => { setStorageDraft('postgres') }}
              />
              <span className={css.storageOptionBody}>
                <span className={css.storageOptionTitle}>{t('memory.settings.storagePostgres')}</span>
                {status.postgresHostDisplay !== undefined && (
                  <span className={`${css.inspSub} ${css.propMono}`}>{status.postgresHostDisplay}</span>
                )}
              </span>
            </label>

            {storageDraft === 'postgres' && (
              <div className={css.inlineForm}>
                <label className={css.filterLabel} htmlFor="mem-pg-url">
                  {t('memory.settings.storagePostgresUrl')}
                </label>
                <input
                  id="mem-pg-url"
                  type="text"
                  className={css.inspEditInput}
                  value={pgUrlDraft}
                  placeholder={t('memory.settings.storagePostgresPlaceholder')}
                  onChange={(e) => { setPgUrlDraft(e.target.value) }}
                />
                {pgTestResult !== null && (
                  <p className={css.inspSub} role="status">
                    {pgTestResult.ok
                      ? t('memory.toast.pgTestOk', { ms: Math.round(pgTestResult.latencyMs ?? 0) })
                      : t('memory.toast.pgTestFailed', { detail: pgTestResult.detail })}
                  </p>
                )}
                <div className={css.actionRow}>
                  <button
                    type="button"
                    className={css.actionBtn}
                    disabled={testingPg || pgUrlDraft.trim().length === 0}
                    onClick={() => { void handleTestPg() }}
                  >
                    {testingPg ? t('memory.settings.testingConnection') : t('memory.settings.testConnection')}
                  </button>
                  <button
                    type="button"
                    className={`${css.actionBtn} ${css.actionBtnAccent}`}
                    disabled={savingEngine || (pgUrlDraft.trim().length === 0 && !status.postgresConfigured)}
                    onClick={() => { void handleSaveStorage() }}
                  >
                    {t('memory.settings.saveStorage')}
                  </button>
                </div>
              </div>
            )}

            {storageDraft === 'embedded' && status.storageMode !== 'embedded' && (
              <div className={css.actionRow}>
                <button
                  type="button"
                  className={`${css.actionBtn} ${css.actionBtnAccent}`}
                  disabled={savingEngine}
                  onClick={() => { void handleSaveStorage() }}
                >
                  {t('memory.settings.saveStorage')}
                </button>
              </div>
            )}

            {status.migration?.migratedFromLegacy === true && (
              <p className={css.inspSub}>
                {t('memory.settings.migratedNotice', { count: status.migration.migratedFactsCount ?? 0 })}
              </p>
            )}
          </section>

          {/* 3. Compact Local Retrieval Model Card (Tier 0 BM25 + Optional Tier 1 Compact Pack) */}
          <section className={css.settingsCard} data-settings-section="local-model">
            <div className={css.settingsCardHead}>
              <h3 className={css.settingsCardTitle}>{t('memory.settings.localModelHeading')}</h3>
              <span
                className={css.statusBadge}
                data-tone={status.localModel.state === 'error' ? 'error' : status.localModel.state === 'ready' ? 'ready' : undefined}
              >
                {localStateText}
              </span>
            </div>

            <div className={css.storageOptionBody}>
              <span className={css.storageOptionTitle}>{t('memory.settings.tier0Title')}</span>
              <span className={css.inspSub}>{t('memory.settings.tier0Desc')}</span>
            </div>

            <div className={css.storageOptionBody}>
              <span className={css.storageOptionTitle}>
                {status.localModel.packName ?? t('memory.settings.tier1Title')}
              </span>
              <span className={css.inspSub}>
                {t('memory.settings.tier1Budget', {
                  disk: status.localModel.maxRecommendedDiskMb,
                  ram: status.localModel.maxRecommendedRamMb,
                })}
              </span>
            </div>

            {status.localModel.runtimeSource !== undefined && (
              <dl className={css.propList}>
                <div className={css.propRow}>
                  <dt className={css.propKey}>{t('memory.settings.runtimeStatus')}</dt>
                  <dd className={`${css.propVal} ${css.propMono}`}>
                    {t(RUNTIME_SOURCE_KEYS[status.localModel.runtimeSource], {
                      tag: status.localModel.runtimeReleaseTag ?? '',
                    })}
                  </dd>
                </div>
              </dl>
            )}

            {status.localModel.tiers !== undefined && status.localModel.tiers.length > 0 && (
              <div className={css.formField} data-local-tier-list="">
                {status.localModel.tiers
                  .filter(entry => entry.tier !== 'tier0_zero_download')
                  .map((entry) => {
                    const isEco = entry.tier === 'tier1_eco'
                    return (
                      <div key={entry.tier} className={css.storageOption} data-selected={entry.installed || undefined}>
                        <span className={css.storageOptionBody}>
                          <span className={css.storageOptionTitle}>
                            {isEco ? t('memory.settings.tierEcoTitle') : t('memory.settings.tierBalancedTitle')}
                            {entry.recommended ? ` · ${t('memory.settings.tierRecommended')}` : ''}
                            {entry.installed ? ` · ${t('memory.settings.tierInstalled')}` : ''}
                          </span>
                          <span className={css.inspSub}>
                            {isEco ? t('memory.settings.tierEcoDesc') : t('memory.settings.tierBalancedDesc')}
                          </span>
                          {entry.ineligibleReason !== undefined && (
                            <span className={css.inspSub}>{entry.ineligibleReason}</span>
                          )}
                        </span>
                        {!entry.installed && status.localModel.state !== 'downloading' && (
                          <button
                            type="button"
                            className={css.actionBtn}
                            disabled={busyLocalModel || !entry.eligible}
                            onClick={() => { void handleLocalModelAction('download', isEco ? 'tier1_eco' : 'tier1_balanced') }}
                          >
                            {isEco ? t('memory.settings.downloadTierEco') : t('memory.settings.downloadTierBalanced')}
                          </button>
                        )}
                      </div>
                    )
                  })}
              </div>
            )}

            {status.localModel.lowRamProtected && status.localModel.hostRamGb !== undefined && (
              <p className={css.inspSub} role="status">
                {t('memory.settings.lowRamWarning', { ram: Math.round(status.localModel.hostRamGb) })}
              </p>
            )}

            {status.localModel.lowDiskProtected === true && (
              <p className={css.inspSub} role="status">
                {t('memory.settings.lowDiskWarning')}
              </p>
            )}

            {status.localModel.platformSupported === false && (
              <p className={css.inspSub} role="status">
                {status.localModel.unsupportedReason ?? t('memory.settings.platformUnsupported')}
              </p>
            )}

            {status.localModel.state === 'downloading' && (
              <div className={css.formField}>
                <progress
                  className={css.progressTrack}
                  aria-label={t('memory.settings.downloadProgress')}
                  value={status.localModel.progressPercent ?? 0}
                  max={100}
                />
                {status.localModel.downloadedMb !== undefined && status.localModel.totalMb !== undefined && (
                  <span className={css.inspSub}>
                    {t('memory.settings.downloadBytes', {
                      downloaded: Math.round(status.localModel.downloadedMb),
                      total: Math.round(status.localModel.totalMb),
                    })}
                  </span>
                )}
              </div>
            )}

            {status.localModel.errorMessage !== undefined && (
              <p className={css.inspSub} role="alert">{status.localModel.errorMessage}</p>
            )}

            <div className={css.actionRow}>
              {status.localModel.state === 'downloading' ? (
                <button
                  type="button"
                  className={css.actionBtn}
                  disabled={busyLocalModel}
                  onClick={() => { void handleLocalModelAction('cancel') }}
                >
                  {t('memory.settings.cancelDownload')}
                </button>
              ) : (
                <>
                  {!(status.localModel.tiers !== undefined && status.localModel.tiers.some(entry => entry.tier !== 'tier0_zero_download'))
                    && (status.localModel.tier === 'tier0_bm25' || status.localModel.state === 'not_downloaded' || status.localModel.state === 'error') && (
                    <button
                      type="button"
                      className={css.actionBtn}
                      disabled={busyLocalModel}
                      onClick={() => { void handleLocalModelAction('download') }}
                    >
                      {t('memory.settings.downloadPack')}
                    </button>
                  )}
                  {status.localModel.tier === 'tier1_local_pack' && status.localModel.state === 'ready' && (
                    <>
                      <button
                        type="button"
                        className={css.actionBtn}
                        disabled={busyLocalModel}
                        onClick={() => { void handleLocalModelAction('unload') }}
                      >
                        {t('memory.settings.unloadPack')}
                      </button>
                      <button
                        type="button"
                        className={`${css.actionBtn} ${css.actionBtnDanger}`}
                        disabled={busyLocalModel}
                        onClick={() => { void handleLocalModelAction('clear-cache') }}
                      >
                        {t('memory.settings.clearPackCache')}
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </section>

          {/* 4. Health Check (Doctor) */}
          <section className={css.settingsCard} data-settings-section="doctor">
            <div className={css.settingsCardHead}>
              <h3 className={css.settingsCardTitle}>{t('memory.settings.doctorHeading')}</h3>
              <div className={css.actionRow}>
                <span
                  className={css.statusBadge}
                  data-tone={status.doctor.status === 'ready' ? 'ready' : status.doctor.status === 'not_ready' ? 'error' : undefined}
                >
                  {t(DOCTOR_STATUS_KEYS[status.doctor.status])}
                </span>
                <button
                  type="button"
                  className={css.actionBtn}
                  disabled={runningDoctor}
                  onClick={() => { void handleDoctor() }}
                >
                  {runningDoctor ? t('memory.settings.doctorRunning') : t('memory.settings.doctorRun')}
                </button>
              </div>
            </div>
            <div className={css.doctorGrid}>
              <div className={css.doctorCell}>
                <span className={css.filterLabel}>{t('memory.settings.doctorDb')}</span>
                <span className={css.inspSub}>
                  {status.doctor.database.ready
                    ? t('memory.settings.doctorStatus.ready')
                    : t('memory.settings.doctorStatus.not_ready')}
                </span>
              </div>
              <div className={css.doctorCell}>
                <span className={css.filterLabel}>{t('memory.settings.doctorModels')}</span>
                <span className={css.inspSub}>
                  {status.doctor.models.ready
                    ? (status.doctor.models.degraded === true
                      ? t('memory.settings.doctorStatus.degraded')
                      : t('memory.settings.doctorStatus.ready'))
                    : t('memory.settings.doctorStatus.not_ready')}
                </span>
              </div>
              <div className={css.doctorCell}>
                <span className={css.filterLabel}>{t('memory.settings.doctorIndexes')}</span>
                <span className={css.inspSub}>
                  {status.doctor.indexes.ready
                    ? t('memory.settings.doctorStatus.ready')
                    : t('memory.settings.doctorStatus.not_ready')}
                </span>
              </div>
            </div>
            {(() => {
              const remediation = status.doctor.remediationAction ?? status.localModel.remediationAction
              const remediationKey = remediation === undefined ? undefined : ACTIONABLE_REMEDIATION_KEYS[remediation]
              if (remediation === undefined || remediationKey === undefined) return null
              return (
                <div className={css.actionRow} data-doctor-remediation={remediation}>
                  <span className={css.inspSub}>{t(remediationKey)}</span>
                  <button
                    type="button"
                    className={`${css.actionBtn} ${css.actionBtnAccent}`}
                    disabled={repairingEngine || onRepairEngine === undefined}
                    onClick={() => { void handleRepair(remediation) }}
                  >
                    {repairingEngine ? t('memory.settings.doctorRepairing') : t('memory.settings.doctorRepair')}
                  </button>
                </div>
              )
            })()}
          </section>
        </div>
      )}

      {tab === 'graph' && (
        <div className={css.dialogForm}>
          <div className={css.settingRow}>
            <label className={css.formLabel} htmlFor="mem-set-color">{t('memory.settings.colorMode')}</label>
            <select
              id="mem-set-color"
              className={css.nativeSelect}
              style={{ width: 160 }}
              value={appearance.colorMode}
              onChange={(e) => {
                const next = parseGraphColorMode(e.target.value)
                if (next !== undefined) onUpdateAppearance({ colorMode: next })
              }}
            >
              <option value="community">{t('memory.settings.colorMode.community')}</option>
              <option value="neutral">{t('memory.settings.colorMode.neutral')}</option>
            </select>
          </div>

          <div className={css.settingRow}>
            <label className={css.formLabel} htmlFor="mem-set-scale">{t('memory.settings.nodeScale')}</label>
            <select
              id="mem-set-scale"
              className={css.nativeSelect}
              style={{ width: 160 }}
              value={appearance.nodeScale}
              onChange={(e) => {
                const next = parseGraphNodeScale(e.target.value)
                if (next !== undefined) onUpdateAppearance({ nodeScale: next })
              }}
            >
              <option value="degree">{t('memory.settings.nodeScale.degree')}</option>
              <option value="uniform">{t('memory.settings.nodeScale.uniform')}</option>
            </select>
          </div>

          <div className={css.settingRow}>
            <label className={css.formLabel} htmlFor="mem-set-rel-labels">{t('memory.graph.relations')}</label>
            <input
              id="mem-set-rel-labels"
              type="checkbox"
              checked={appearance.showRelationLabels}
              onChange={(e) => { onUpdateAppearance({ showRelationLabels: e.target.checked }) }}
            />
          </div>

          <div className={css.settingRow}>
            <label className={css.formLabel} htmlFor="mem-set-edge-op">{t('memory.settings.edgeOpacity')}</label>
            <input
              id="mem-set-edge-op"
              type="range"
              min={0.2}
              max={1}
              step={0.05}
              className={css.settingRange}
              value={appearance.edgeOpacity}
              onChange={(e) => { onUpdateAppearance({ edgeOpacity: Number(e.target.value) }) }}
            />
          </div>

          <div className={css.settingRow}>
            <label className={css.formLabel} htmlFor="mem-set-repel">{t('memory.settings.repulsion')}</label>
            <input
              id="mem-set-repel"
              type="range"
              min={0.4}
              max={2.2}
              step={0.1}
              className={css.settingRange}
              value={physics.repulsion}
              onChange={(e) => { onUpdatePhysics({ repulsion: Number(e.target.value) }) }}
            />
          </div>

          <div className={css.settingRow}>
            <label className={css.formLabel} htmlFor="mem-set-link">{t('memory.settings.linkDistance')}</label>
            <input
              id="mem-set-link"
              type="range"
              min={0.5}
              max={2.0}
              step={0.1}
              className={css.settingRange}
              value={physics.linkDistance}
              onChange={(e) => { onUpdatePhysics({ linkDistance: Number(e.target.value) }) }}
            />
          </div>

          <div className={css.settingRow}>
            <label className={css.formLabel} htmlFor="mem-set-gap">{t('memory.settings.collisionGap')}</label>
            <input
              id="mem-set-gap"
              type="range"
              min={0.5}
              max={2.0}
              step={0.1}
              className={css.settingRange}
              value={physics.collisionGap}
              onChange={(e) => { onUpdatePhysics({ collisionGap: Number(e.target.value) }) }}
            />
          </div>

          <div className={css.actionRow}>
            <button type="button" className={css.actionBtn} onClick={() => { onUpdatePhysics(DEFAULT_GRAPH_PHYSICS) }}>
              {t('memory.settings.resetPhysics')}
            </button>
            <button type="button" className={css.actionBtn} onClick={onReheatGraph}>
              {t('memory.settings.reheat')}
            </button>
          </div>
        </div>
      )}

      {tab === 'engine' && (
        <div className={css.dialogForm}>
          <section className={css.formField}>
            <span className={css.formLabel}>{t('memory.toolbar.syncNow')}</span>
            <p className={css.inspSub}>{t('memory.settings.syncDesc')}</p>
            <div className={css.actionRow}>
              <button type="button" className={css.actionBtn} onClick={() => { onSyncWorkspace(false) }}>
                {t('memory.settings.syncIncremental')}
              </button>
              <button type="button" className={css.actionBtn} onClick={() => { onSyncWorkspace(true) }}>
                {t('memory.settings.syncForce')}
              </button>
            </div>
          </section>

          <section className={css.inspSection}>
            <span className={css.formLabel}>{t('memory.toolbar.consolidate')}</span>
            <p className={css.inspSub}>{t('memory.settings.consolidateDesc')}</p>
            <div className={css.actionRow}>
              <button type="button" className={css.actionBtn} onClick={onConsolidate}>
                {t('memory.toolbar.consolidate')}
              </button>
            </div>
          </section>

          <section className={css.inspSection}>
            <span className={css.formLabel}>{t('memory.toolbar.exportJson')}</span>
            <p className={css.inspSub}>{t('memory.settings.exportDesc')}</p>
            <div className={css.actionRow}>
              <button type="button" className={css.actionBtn} onClick={() => { onExport('json') }}>
                {t('memory.toolbar.exportJson')}
              </button>
              <button type="button" className={css.actionBtn} onClick={() => { onExport('markdown') }}>
                {t('memory.toolbar.exportMarkdown')}
              </button>
            </div>
          </section>

          <section className={css.inspSection} data-settings-section="backup-restore">
            <span className={css.formLabel}>{t('memory.settings.backupHeading')}</span>
            <p className={css.inspSub}>{t('memory.settings.backupDesc')}</p>
            <div className={css.actionRow}>
              <button
                type="button"
                className={css.actionBtn}
                disabled={creatingBackup || onCreateBackup === undefined}
                onClick={() => { void handleBackup() }}
              >
                {creatingBackup ? t('memory.settings.creatingBackup') : t('memory.settings.createBackup')}
              </button>
            </div>
            {lastBackup !== null && (
              <p className={`${css.inspSub} ${css.propMono}`} role="status">{lastBackup.backupPath}</p>
            )}
            <div className={css.inlineForm}>
              <label className={css.filterLabel} htmlFor="mem-restore-path">
                {t('memory.settings.restorePathLabel')}
              </label>
              <input
                id="mem-restore-path"
                type="text"
                className={css.inspEditInput}
                value={restorePathDraft}
                placeholder={t('memory.settings.restorePathPlaceholder')}
                onChange={(e) => { setRestorePathDraft(e.target.value) }}
              />
              <div className={css.actionRow}>
                <button
                  type="button"
                  className={`${css.actionBtn} ${css.actionBtnAccent}`}
                  disabled={restoringBackup || restorePathDraft.trim().length === 0 || onRestoreBackup === undefined}
                  onClick={() => { void handleRestore() }}
                >
                  {restoringBackup ? t('memory.settings.restoringAction') : t('memory.settings.restoreAction')}
                </button>
              </div>
              {lastRestore !== null && (
                <p className={css.inspSub} role="status">{lastRestore.detail}</p>
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'clients' && (
        <div className={css.dialogForm}>
          <p className={css.inspSub}>{t('memory.settings.clientsDesc')}</p>
          {clientIds.length === 0 ? (
            <p className={css.inspSub}>{t('memory.settings.clientsEmpty')}</p>
          ) : (
            clientIds.map((clientId) => {
              const acl = aclById.get(clientId) ?? {
                clientId,
                paused: false,
                canRead: true,
                canWrite: true,
                updatedAt: '',
              }
              return (
                <div key={clientId} className={css.aclRow}>
                  <span className={css.propMono}>{clientId}</span>
                  <div className={css.aclToggles}>
                    <label className={css.inspSub}>
                      <input
                        type="checkbox"
                        checked={acl.canRead}
                        onChange={(e) => { onSetClientAcl(clientId, { canRead: e.target.checked }) }}
                      />{' '}
                      {t('memory.settings.clientCanRead')}
                    </label>
                    <label className={css.inspSub}>
                      <input
                        type="checkbox"
                        checked={acl.canWrite}
                        onChange={(e) => { onSetClientAcl(clientId, { canWrite: e.target.checked }) }}
                      />{' '}
                      {t('memory.settings.clientCanWrite')}
                    </label>
                    <label className={css.inspSub}>
                      <input
                        type="checkbox"
                        checked={acl.paused}
                        onChange={(e) => { onSetClientAcl(clientId, { paused: e.target.checked }) }}
                      />{' '}
                      {t('memory.settings.clientPaused')}
                    </label>
                  </div>
                </div>
              )
            })
          )}
        </div>
      )}
    </Modal>
  )
}
