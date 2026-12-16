/**
 * Shared Orsus Memory Engine settings panels consumed by both the in-workspace
 * {@link MemorySettingsDialog} and the global Settings -> Memory section ({@link MemorySettingsSection}).
 *
 * Covers Orsus LLM binding (zero separate API keys) + token usage, Embedded SQLite vs External
 * PostgreSQL (`pgvector` + BM25) with SSL/pool options and credential-redacted connection test,
 * `Off` / `Eco` / `Balanced` local model packs with SHA-256 verification and non-blocking
 * background reindex status, `doctor` diagnostics (including `retainFlush`) + one-click repair,
 * and optional Backup / Tombstone-safe Restore / Export cards.
 */

import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  MemoryExplorerBackupResult,
  MemoryExplorerDoctorRemediationAction,
  MemoryExplorerDoctorReport,
  MemoryExplorerEngineStatus,
  MemoryExplorerLlmRoleOverrides,
  MemoryExplorerLocalModelActionRequest,
  MemoryExplorerPostgresSslMode,
  MemoryExplorerRestoreResult,
  MemoryExplorerTestPostgresRequest,
  MemoryExplorerTestPostgresResult,
  MemoryExplorerUpdateEngineSettingsRequest,
} from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryEnginePanels}. */
export interface MemoryEnginePanelsProps {
  readonly t: KnowledgeTranslate
  readonly status: MemoryExplorerEngineStatus
  /** Unique HTML id prefix so modal and Settings page inputs never collide. */
  readonly idPrefix?: string | undefined
  /** When true, also renders Backup/Restore and Export cards inline (used by Settings -> Memory). */
  readonly includeMaintenanceCards?: boolean | undefined
  readonly onUpdateEngineSettings?: ((patch: MemoryExplorerUpdateEngineSettingsRequest) => Promise<void>) | undefined
  readonly onTestPostgresConnection?: (
    (request: MemoryExplorerTestPostgresRequest) => Promise<MemoryExplorerTestPostgresResult | null>
  ) | undefined
  readonly onManageLocalModel?: ((action: MemoryExplorerLocalModelActionRequest) => Promise<void>) | undefined
  readonly onRunEngineDoctor?: (() => Promise<MemoryExplorerDoctorReport | null>) | undefined
  readonly onRepairEngine?: ((action: MemoryExplorerDoctorRemediationAction) => Promise<void>) | undefined
  readonly onCreateBackup?: (() => Promise<MemoryExplorerBackupResult | null>) | undefined
  readonly onRestoreBackup?: ((backupPath: string) => Promise<MemoryExplorerRestoreResult | null>) | undefined
  readonly onExport?: ((format: 'json' | 'markdown') => void) | undefined
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
}

/** Fallback offline status used before the first `getEngineStatus` reply arrives. */
export const DEFAULT_ENGINE_STATUS: MemoryExplorerEngineStatus = {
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

const SSL_MODE_OPTIONS: readonly { readonly value: MemoryExplorerPostgresSslMode; readonly key: KnowledgeKey }[] = [
  { value: 'prefer', key: 'memory.settings.sslMode.prefer' },
  { value: 'require', key: 'memory.settings.sslMode.require' },
  { value: 'verify-full', key: 'memory.settings.sslMode.verify-full' },
  { value: 'disable', key: 'memory.settings.sslMode.disable' },
]

function parseSslMode(value: string): MemoryExplorerPostgresSslMode | '' {
  if (value === 'disable' || value === 'prefer' || value === 'require' || value === 'verify-full') {
    return value
  }
  return ''
}

/**
 * Render the shared Orsus Memory Engine configuration cards (LLM binding, storage backend,
 * local model quality packs + background reindex, doctor health & repair, and optional backups/export).
 * @param props - live engine status, translator, and async mutation callbacks.
 * @returns fragment of settings cards.
 */
export function MemoryEnginePanels({
  t,
  status,
  idPrefix = 'mem',
  includeMaintenanceCards = false,
  onUpdateEngineSettings,
  onTestPostgresConnection,
  onManageLocalModel,
  onRunEngineDoctor,
  onRepairEngine,
  onCreateBackup,
  onRestoreBackup,
  onExport,
  onOpenOrsusModelSettings,
}: MemoryEnginePanelsProps): ReactElement {
  const [storageDraft, setStorageDraft] = useState<'embedded' | 'postgres'>(status.storageMode)
  const [pgUrlDraft, setPgUrlDraft] = useState('')
  const [pgSslDraft, setPgSslDraft] = useState<MemoryExplorerPostgresSslMode | ''>(status.postgresSslMode ?? '')
  const [pgPoolDraft, setPgPoolDraft] = useState<string>(
    status.postgresMaxPoolSize !== undefined ? String(status.postgresMaxPoolSize) : '',
  )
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
  }, [status.storageMode])

  useEffect(() => {
    if (status.postgresSslMode !== undefined) setPgSslDraft(status.postgresSslMode)
  }, [status.postgresSslMode])

  useEffect(() => {
    if (status.postgresMaxPoolSize !== undefined) setPgPoolDraft(String(status.postgresMaxPoolSize))
  }, [status.postgresMaxPoolSize])

  const parsedPoolSize = (): number | undefined => {
    const n = Number.parseInt(pgPoolDraft.trim(), 10)
    return Number.isInteger(n) && n >= 1 && n <= 128 ? n : undefined
  }

  const handleSaveStorage = async (): Promise<void> => {
    if (onUpdateEngineSettings === undefined || savingEngine) return
    setSavingEngine(true)
    try {
      const pool = parsedPoolSize()
      await onUpdateEngineSettings({
        storageMode: storageDraft,
        ...(storageDraft === 'postgres' && pgUrlDraft.trim().length > 0
          ? { postgresUrl: pgUrlDraft.trim() }
          : {}),
        ...(storageDraft === 'postgres' && pgSslDraft !== '' ? { sslMode: pgSslDraft } : {}),
        ...(storageDraft === 'postgres' && pool !== undefined ? { maxPoolSize: pool } : {}),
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
      const pool = parsedPoolSize()
      const res = await onTestPostgresConnection({
        connectionString: pgUrlDraft.trim(),
        ...(pgSslDraft !== '' ? { sslMode: pgSslDraft } : {}),
        ...(pool === undefined ? {} : { maxPoolSize: pool }),
      })
      setPgTestResult(res ?? null)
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
        ...(tier === undefined ? {} : { tier }),
        ...(action === 'download' && tier !== undefined ? { provisionRuntimeIfMissing: true } : {}),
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

  const reindex = status.localModel.reindex

  return (
    <>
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
                  onClick={onOpenOrsusModelSettings}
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
              onClick={onOpenOrsusModelSettings}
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
                  <label className={css.filterLabel} htmlFor={`${idPrefix}-llm-role-${key}`}>
                    {t(labelKey)}
                  </label>
                  <select
                    id={`${idPrefix}-llm-role-${key}`}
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

      {/* 2. Storage Engine Selector (Embedded SQLite Default vs External PostgreSQL pgvector + BM25) */}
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
            name={`${idPrefix}-storage-mode`}
            value="embedded"
            checked={storageDraft === 'embedded'}
            onChange={() => { setStorageDraft('embedded'); setPgTestResult(null) }}
          />
          <span className={css.storageOptionBody}>
            <span className={css.storageOptionTitle}>{t('memory.settings.storageEmbedded')}</span>
            <span className={css.inspSub}>{t('memory.settings.storageEmbeddedDesc')}</span>
            {status.embeddedPath !== undefined && (
              <span className={`${css.inspSub} ${css.propMono}`}>{status.embeddedPath}</span>
            )}
          </span>
        </label>

        <label
          className={css.storageOption}
          data-selected={storageDraft === 'postgres' || undefined}
        >
          <input
            type="radio"
            name={`${idPrefix}-storage-mode`}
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
          <div className={css.inlineForm} data-postgres-config="">
            <label className={css.filterLabel} htmlFor={`${idPrefix}-pg-url`}>
              {t('memory.settings.storagePostgresUrl')}
            </label>
            <input
              id={`${idPrefix}-pg-url`}
              type="password"
              autoComplete="off"
              className={css.inspEditInput}
              value={pgUrlDraft}
              placeholder={t('memory.settings.storagePostgresPlaceholder')}
              onChange={(e) => { setPgUrlDraft(e.target.value) }}
            />
            <div className={css.formRow2}>
              <div className={css.formField}>
                <label className={css.filterLabel} htmlFor={`${idPrefix}-pg-ssl`}>
                  {t('memory.settings.storagePostgresSsl')}
                </label>
                <select
                  id={`${idPrefix}-pg-ssl`}
                  className={css.nativeSelect}
                  value={pgSslDraft}
                  onChange={(e) => { setPgSslDraft(parseSslMode(e.target.value)) }}
                >
                  <option value="">{t('memory.settings.sslMode.fromUrl')}</option>
                  {SSL_MODE_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>{t(opt.key)}</option>
                  ))}
                </select>
              </div>
              <div className={css.formField}>
                <label className={css.filterLabel} htmlFor={`${idPrefix}-pg-pool`}>
                  {t('memory.settings.storagePostgresPool')}
                </label>
                <input
                  id={`${idPrefix}-pg-pool`}
                  type="number"
                  min={1}
                  max={128}
                  placeholder="10"
                  className={css.inspEditInput}
                  value={pgPoolDraft}
                  onChange={(e) => { setPgPoolDraft(e.target.value) }}
                />
              </div>
            </div>
            <p className={css.inspSub}>{t('memory.settings.postgresSafeNotice')}</p>
            {pgTestResult !== null && (
              <div role="status" data-postgres-test-result="">
                <p className={css.inspSub}>
                  {pgTestResult.ok
                    ? t('memory.toast.pgTestOk', { ms: Math.round(pgTestResult.latencyMs ?? 0) })
                    : t('memory.toast.pgTestFailed', { detail: pgTestResult.detail })}
                </p>
                {pgTestResult.sanitizedHostDisplay !== undefined && (
                  <p className={`${css.inspSub} ${css.propMono}`}>
                    {t('memory.settings.postgresTestedHost', { host: pgTestResult.sanitizedHostDisplay })}
                  </p>
                )}
              </div>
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

      {/* 3. Local Retrieval Model Packs (Off / Eco / Balanced + SHA-256 Verify + Background Reindex) */}
      <section className={css.settingsCard} data-settings-section="local-model">
        <div className={css.settingsCardHead}>
          <h3 className={css.settingsCardTitle}>{t('memory.settings.localModelHeading')}</h3>
          <div className={css.actionRow}>
            {status.localModel.verified === true && (
              <span className={css.statusBadge} data-tone="ready">{t('memory.settings.packVerified')}</span>
            )}
            <span
              className={css.statusBadge}
              data-tone={status.localModel.state === 'error' ? 'error' : status.localModel.state === 'ready' ? 'ready' : undefined}
            >
              {localStateText}
            </span>
          </div>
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
                const tierId = isEco ? 'tier1_eco' : 'tier1_balanced'
                return (
                  <div
                    key={entry.tier}
                    className={css.storageOption}
                    data-selected={entry.installed || undefined}
                    data-local-tier={entry.tier}
                  >
                    <span className={css.storageOptionBody}>
                      <span className={css.storageOptionTitle}>
                        {isEco ? t('memory.settings.tierEcoTitle') : t('memory.settings.tierBalancedTitle')}
                        {entry.recommended ? ` · ${t('memory.settings.tierRecommended')}` : ''}
                        {entry.installed ? ` · ${t('memory.settings.tierInstalled')}` : ''}
                      </span>
                      <span className={css.inspSub}>
                        {isEco ? t('memory.settings.tierEcoDesc') : t('memory.settings.tierBalancedDesc')}
                      </span>
                      <div className={css.chipRow}>
                        {entry.verified === true && (
                          <span className={css.statusBadge} data-tone="ready">{t('memory.settings.packVerified')}</span>
                        )}
                        {entry.offlineReady === true && (
                          <span className={css.statusBadge}>{t('memory.settings.offlineReady')}</span>
                        )}
                      </div>
                      {entry.ineligibleReason !== undefined && (
                        <span className={css.inspSub}>{entry.ineligibleReason}</span>
                      )}
                    </span>
                    <div className={css.actionRow}>
                      {!entry.installed && status.localModel.state !== 'downloading' && (
                        <button
                          type="button"
                          className={css.actionBtn}
                          disabled={busyLocalModel || !entry.eligible}
                          onClick={() => { void handleLocalModelAction('download', tierId) }}
                        >
                          {isEco ? t('memory.settings.downloadTierEco') : t('memory.settings.downloadTierBalanced')}
                        </button>
                      )}
                      {entry.installed && status.localModel.state !== 'downloading' && (
                        <>
                          <button
                            type="button"
                            className={css.actionBtn}
                            disabled={busyLocalModel}
                            onClick={() => { void handleLocalModelAction('verify', tierId) }}
                          >
                            {t('memory.settings.verifyPack')}
                          </button>
                          <button
                            type="button"
                            className={`${css.actionBtn} ${css.actionBtnDanger}`}
                            disabled={busyLocalModel}
                            onClick={() => { void handleLocalModelAction('remove-pack', tierId) }}
                          >
                            {t('memory.settings.removePack')}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
          </div>
        )}

        {reindex !== undefined && reindex.phase !== 'idle' && (
          <div className={css.formField} role="status" data-local-reindex-status={reindex.phase}>
            <div className={css.settingsCardHead}>
              <span className={css.filterLabel}>{t('memory.settings.reindexHeading')}</span>
              {reindex.phase === 'running' && (
                <button
                  type="button"
                  className={css.actionBtn}
                  disabled={busyLocalModel}
                  onClick={() => { void handleLocalModelAction('cancel-reindex') }}
                >
                  {t('memory.settings.cancelReindex')}
                </button>
              )}
            </div>
            {reindex.phase === 'running' && (
              <>
                <progress
                  className={css.progressTrack}
                  aria-label={t('memory.settings.reindexHeading')}
                  value={reindex.percent}
                  max={100}
                />
                <span className={css.inspSub}>
                  {t('memory.settings.reindexRunning', {
                    pct: Math.round(reindex.percent),
                    processed: reindex.processedItems,
                    total: reindex.totalItems,
                  })}
                </span>
              </>
            )}
            {reindex.phase === 'completed' && (
              <span className={css.inspSub}>{t('memory.settings.reindexCompleted')}</span>
            )}
            {reindex.phase === 'cancelled' && (
              <span className={css.inspSub}>{t('memory.settings.reindexCancelled')}</span>
            )}
            {reindex.phase === 'error' && (
              <span className={css.inspSub} role="alert">
                {t('memory.settings.reindexError', { detail: reindex.error ?? '' })}
              </span>
            )}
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

      {/* 4. Health Check (Doctor: Storage, Models, Indexes, Retain Flush + Auto-fix) */}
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
          {status.doctor.retainFlush !== undefined && (
            <div className={css.doctorCell} data-doctor-retain-flush="">
              <span className={css.filterLabel}>{t('memory.settings.doctorRetainFlush')}</span>
              <span className={css.inspSub}>
                {status.doctor.retainFlush.ready
                  ? (status.doctor.retainFlush.degraded === true
                    ? t('memory.settings.doctorStatus.degraded')
                    : t('memory.settings.doctorStatus.ready'))
                  : t('memory.settings.doctorStatus.not_ready')}
              </span>
            </div>
          )}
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

      {/* 5. Backups, Tombstone-safe Restore & Export (rendered inline in Settings -> Memory) */}
      {includeMaintenanceCards && (
        <>
          <section className={css.settingsCard} data-settings-section="backup">
            <div className={css.settingsCardHead}>
              <h3 className={css.settingsCardTitle}>{t('memory.settings.backupHeading')}</h3>
            </div>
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
              <p className={`${css.inspSub} ${css.propMono}`} role="status">
                {lastBackup.backupPath}
              </p>
            )}
            <div className={css.inlineForm}>
              <label className={css.filterLabel} htmlFor={`${idPrefix}-restore-path`}>
                {t('memory.settings.restorePathLabel')}
              </label>
              <input
                id={`${idPrefix}-restore-path`}
                type="text"
                className={css.inspEditInput}
                value={restorePathDraft}
                placeholder={t('memory.settings.restorePathPlaceholder')}
                onChange={(e) => { setRestorePathDraft(e.target.value) }}
              />
              <div className={css.actionRow}>
                <button
                  type="button"
                  className={css.actionBtn}
                  disabled={restoringBackup || onRestoreBackup === undefined || restorePathDraft.trim().length === 0}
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

          {onExport !== undefined && (
            <section className={css.settingsCard} data-settings-section="export">
              <div className={css.settingsCardHead}>
                <h3 className={css.settingsCardTitle}>{t('memory.settings.exportHeading')}</h3>
              </div>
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
          )}
        </>
      )}
    </>
  )
}
