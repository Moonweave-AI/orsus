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

import { useMemo, useRef, useState } from 'react'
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
  MemoryExplorerTestPostgresResult,
} from '../../../types.ts'
import type { MemoryEngineSettings } from '../state/engine-settings.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryEnginePanels}. */
export interface MemoryEnginePanelsProps {
  readonly t: KnowledgeTranslate
  readonly engine: MemoryEngineSettings
  readonly idPrefix: string
  readonly onExport?: ((format: 'json' | 'markdown') => void) | undefined
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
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

const DOCTOR_COMPONENTS = [
  ['database', 'memory.settings.doctorDb'],
  ['models', 'memory.settings.doctorModels'],
  ['indexes', 'memory.settings.doctorIndexes'],
  ['retainFlush', 'memory.settings.doctorRetainFlush'],
] as const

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

function EngineNotices({ t, engine }: Pick<MemoryEnginePanelsProps, 't' | 'engine'>): ReactElement {
  return (
    <>
      {engine.loadError !== null ? (
        <div className={css.inlineNotice} role="alert">
          <span>{engine.loadError}</span>
          <button type="button" className={css.actionBtn} onClick={engine.refresh}>{t('retry')}</button>
        </div>
      ) : engine.status === null ? <p role="status">{t('memory.loading')}</p> : null}
    </>
  )
}

/**
 * Render actions only after the authorized engine reports its active configuration.
 * @param props - Settings handlers, current status and optional standalone export action.
 * @returns Engine panels and inline status notices.
 */
export function MemoryEnginePanels(props: MemoryEnginePanelsProps): ReactElement {
  const { engine, t } = props
  return (
    <>
      <EngineNotices t={t} engine={engine} />
      {engine.status !== null && <EngineControls {...props} status={engine.status} />}
    </>
  )
}

function EngineControls({
  t, engine, status, idPrefix, onExport, onOpenOrsusModelSettings,
}: MemoryEnginePanelsProps & { readonly status: MemoryExplorerEngineStatus }): ReactElement {
  const { pending, downloading, actionError, onManageLocalModel, onUpdateEngineSettings } = engine
  const busy = pending !== null || downloading
  const testingPg = pending === 'probe'
  const [mode, setMode] = useState<'embedded' | 'postgres'>()
  const storageDraft = mode ?? status.storageMode
  const [pgUrlDraft, setPgUrlDraft] = useState('')
  const [sslOverride, setSslOverride] = useState<MemoryExplorerPostgresSslMode | ''>()
  const [poolOverride, setPoolOverride] = useState<string>()
  const url = pgUrlDraft.trim()
  const pgSslDraft = sslOverride ?? (url ? '' : status.postgresSslMode ?? '')
  const pgPoolDraft = poolOverride ?? (url ? '' : status.postgresMaxPoolSize?.toString() ?? '')
  const [pgTestResult, setPgTestResult] = useState<MemoryExplorerTestPostgresResult | null>(null)
  const probeRevision = useRef(0)

  const clearProbe = (): void => {
    probeRevision.current++
    setPgTestResult(null)
  }

  const resetPostgresDraft = (): void => {
    clearProbe()
    setPgUrlDraft('')
    setSslOverride(undefined)
    setPoolOverride(undefined)
  }

  const pool = pgPoolDraft.trim() === '' ? undefined : Number(pgPoolDraft)
  const invalidPool = pool !== undefined && (!Number.isInteger(pool) || pool < 1 || pool > 128)
  const needsUrl = !url && (sslOverride !== undefined || poolOverride !== undefined || !status.postgresConfigured)
  const options = {
    ...(pgSslDraft === '' ? {} : { sslMode: pgSslDraft }),
    ...(pool === undefined ? {} : { maxPoolSize: pool }),
  }

  const handleSaveStorage = async (): Promise<void> => {
    if (busy || (storageDraft === 'postgres' && (invalidPool || needsUrl))) return
    const result = await onUpdateEngineSettings({
      storageMode: storageDraft,
      ...(storageDraft === 'postgres' && url ? { postgresUrl: url, ...options } : {}),
    })
    if (result !== null) {
      resetPostgresDraft()
      setMode(undefined)
    }
  }

  const handleTestPg = async (): Promise<void> => {
    if (busy || !url || invalidPool) return
    clearProbe()
    const revision = probeRevision.current
    const result = await engine.onTestPostgresConnection({ connectionString: url, ...options })
    if (probeRevision.current === revision) setPgTestResult(result)
  }

  const handleRoleOverrideChange = async (role: keyof MemoryExplorerLlmRoleOverrides, value: string): Promise<void> => {
    const nextEntries = Object.entries(status.llm.roleOverrides).filter(([key]) => key !== role)
    if (value.length > 0) nextEntries.push([role, value])
    await onUpdateEngineSettings({ llmRoleOverrides: Object.fromEntries(nextEntries) })
  }

  const handleLocalModelAction = (
    action: MemoryExplorerLocalModelActionRequest['action'],
    tier?: 'tier1_eco' | 'tier1_balanced',
  ): void => {
    void onManageLocalModel({
      action,
      ...(tier === undefined ? {} : { tier }),
      ...(action === 'download' && tier !== undefined ? { provisionRuntimeIfMissing: true } : {}),
    })
  }

  const localStateText = downloading
    ? t('memory.settings.localState.downloading', {
      pct: status.localModel.state === 'downloading' ? Math.round(status.localModel.progressPercent ?? 0) : 0,
    })
    : status.localModel.state === 'loading'
      ? t('memory.settings.localState.loading')
      : status.localModel.state === 'not_downloaded'
        ? t('memory.settings.localState.not_downloaded')
        : status.localModel.state === 'error'
          ? t('memory.settings.localState.error')
          : t('memory.settings.localState.ready')

  const { llm } = status
  const modelOptions = useMemo(() => {
    const routes = new Map<string, string>()
    for (const option of llm.availableModels) {
      routes.set(`${option.provider}/${option.model}`, `${option.provider} / ${option.label ?? option.model}`)
    }
    return {
      routes,
      options: Array.from(routes, ([route, label]) => <option key={route} value={route}>{label}</option>),
    }
  }, [llm.availableModels])
  const first = llm.availableModels[0]
  const useFirst = llm.configured && (llm.defaultProvider === undefined || llm.defaultModel === undefined) && first !== undefined
  const defaultModelDisplay = useFirst
    ? `${first.provider} / ${first.model}`
    : llm.configured && llm.defaultModel !== undefined
      ? `${llm.defaultProvider !== undefined ? `${llm.defaultProvider} / ` : ''}${llm.defaultModel}`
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
        {actionError?.action === 'settings' && <p className={css.inlineNotice} role="alert">{actionError.message}</p>}
        <p className={css.inspSub}>{t('memory.settings.llmNoKeysNote')}</p>
        <p className={css.inspSub}>{t('memory.settings.runtimeScope')}</p>
        <dl className={css.propList}>
          <div className={css.propRow}>
            <dt className={css.propKey}>{t(useFirst ? 'memory.settings.llmCatalogFallback' : 'memory.settings.llmDefaultLabel')}</dt>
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
        {(modelOptions.routes.size > 0 || Object.keys(llm.roleOverrides).length > 0) && (
          <div className={css.formRow2}>
            {LLM_ROLE_ITEMS.map(({ key, labelKey }) => {
              const currentValue = llm.roleOverrides[key] ?? ''
              return (
                <div key={key} className={css.formField}>
                  <label className={css.filterLabel} htmlFor={`${idPrefix}-llm-role-${key}`}>
                    {t(labelKey)}
                  </label>
                  <select
                    id={`${idPrefix}-llm-role-${key}`}
                    className={css.nativeSelect}
                    disabled={busy}
                    value={currentValue}
                    onChange={(e) => { void handleRoleOverrideChange(key, e.target.value) }}
                  >
                    <option value="">
                      {key === 'judge' && llm.roleOverrides.resolver !== undefined
                        ? t('memory.settings.llmUseResolver', { model: llm.roleOverrides.resolver })
                        : t(useFirst ? 'memory.settings.llmCatalogFallback' : 'memory.settings.llmUseDefault')}
                    </option>
                    {currentValue && !modelOptions.routes.has(currentValue) && (
                      <option value={currentValue}>{t('memory.settings.llmOutsideCatalog', { model: currentValue })}</option>
                    )}
                    {modelOptions.options}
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
                  {status.tokenUsage.estimatedCostUsd > 0
                    ? `$${status.tokenUsage.estimatedCostUsd.toFixed(4)}`
                    : t('memory.settings.usageCostUnavailable')}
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
            disabled={pending === 'storage'}
            onChange={() => { setMode('embedded'); resetPostgresDraft() }}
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
            disabled={pending === 'storage'}
            onChange={() => { setMode('postgres') }}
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
              disabled={pending === 'storage'}
              onChange={(e) => { clearProbe(); setPgUrlDraft(e.target.value) }}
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
                  disabled={pending === 'storage'}
                  onChange={(e) => { clearProbe(); setSslOverride(parseSslMode(e.target.value)) }}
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
                  placeholder="20"
                  className={css.inspEditInput}
                  value={pgPoolDraft}
                  aria-invalid={invalidPool}
                  disabled={pending === 'storage'}
                  onChange={(e) => { clearProbe(); setPoolOverride(e.target.value) }}
                />
              </div>
            </div>
            {invalidPool && <p className={css.inspSub} role="alert">{t('memory.settings.poolError')}</p>}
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
                disabled={busy || !url || invalidPool}
                onClick={() => { void handleTestPg() }}
              >
                {testingPg ? t('memory.settings.testingConnection') : t('memory.settings.testConnection')}
              </button>
              <button
                type="button"
                className={`${css.actionBtn} ${css.actionBtnAccent}`}
                disabled={busy || invalidPool || needsUrl}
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
              disabled={busy}
              onClick={() => { void handleSaveStorage() }}
            >
              {t('memory.settings.saveStorage')}
            </button>
          </div>
        )}

        {(actionError?.action === 'storage' || actionError?.action === 'probe') && (
          <p className={css.inlineNotice} role="alert">{actionError.message}</p>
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
            {status.localModel.tier === 'tier1_local_pack' && status.localModel.verified === true && (
              <span className={css.statusBadge} data-tone="ready">{t('memory.settings.packVerified')}</span>
            )}
            <span
              className={css.statusBadge}
              data-tone={downloading ? undefined : status.localModel.state === 'error' ? 'error' : status.localModel.state === 'ready' ? 'ready' : undefined}
            >
              {localStateText}
            </span>
          </div>
        </div>

        <div className={css.storageOptionBody}>
          <span className={css.storageOptionTitle}>
            {t('memory.settings.tier0Title')}
            {status.localModel.tier === 'tier0_bm25' && ` · ${t('memory.settings.tierActive')}`}
          </span>
          <span className={css.inspSub}>{t('memory.settings.tier0Desc')}</span>
        </div>

        <div className={css.storageOptionBody}>
          <span className={css.storageOptionTitle}>
            {status.localModel.tier === 'tier1_local_pack' && status.localModel.packName !== undefined
              ? status.localModel.packName : t('memory.settings.tier1Title')}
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
                const active = status.localModel.tier === 'tier1_local_pack' && status.localModel.resolvedHardwareTier === tierId
                return (
                  <div
                    key={entry.tier}
                    className={css.storageOption}
                    data-selected={active || undefined}
                    data-local-tier={entry.tier}
                  >
                    <span className={css.storageOptionBody}>
                      <span className={css.storageOptionTitle}>
                        {isEco ? t('memory.settings.tierEcoTitle') : t('memory.settings.tierBalancedTitle')}
                        {entry.recommended ? ` · ${t('memory.settings.tierRecommended')}` : ''}
                        {active ? ` · ${t('memory.settings.tierActive')}`
                          : entry.installed ? ` · ${t('memory.settings.tierInstalled')}` : ''}
                      </span>
                      <span className={css.inspSub}>
                        {t('memory.settings.tierEstimate', { disk: entry.diskMb, ram: entry.ramMb })}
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
                      {!entry.installed && !downloading && (
                        <button
                          type="button"
                          className={css.actionBtn}
                          disabled={busy || !entry.eligible}
                          onClick={() => { handleLocalModelAction('download', tierId) }}
                        >
                          {isEco ? t('memory.settings.downloadTierEco') : t('memory.settings.downloadTierBalanced')}
                        </button>
                      )}
                      {entry.installed && !downloading && (
                        <>
                          {!active && (
                            <button
                              type="button"
                              className={css.actionBtn}
                              disabled={busy || !entry.eligible}
                              onClick={() => { handleLocalModelAction('download', tierId) }}
                            >
                              {t('memory.settings.activateTier')}
                            </button>
                          )}
                          <button
                            type="button"
                            className={css.actionBtn}
                            disabled={busy}
                            onClick={() => { handleLocalModelAction('verify', tierId) }}
                          >
                            {t('memory.settings.verifyPack')}
                          </button>
                          <button
                            type="button"
                            className={`${css.actionBtn} ${css.actionBtnDanger}`}
                            disabled={busy}
                            onClick={() => { handleLocalModelAction('remove-pack', tierId) }}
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
                  disabled={busy}
                  onClick={() => { handleLocalModelAction('cancel-reindex') }}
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

        {downloading && (
          <div className={css.formField}>
            <progress
              className={css.progressTrack}
              aria-label={t('memory.settings.downloadProgress')}
              value={status.localModel.state === 'downloading' ? status.localModel.progressPercent : undefined}
              max={100}
            />
            {status.localModel.state === 'downloading' && status.localModel.downloadedMb !== undefined && status.localModel.totalMb !== undefined && (
              <span className={css.inspSub}>
                {t('memory.settings.downloadBytes', {
                  downloaded: Math.round(status.localModel.downloadedMb),
                  total: Math.round(status.localModel.totalMb),
                })}
              </span>
            )}
          </div>
        )}

        {actionError !== null && ['download', 'verify', 'remove-pack', 'cancel', 'cancel-reindex', 'unload', 'clear-cache'].includes(actionError.action) && (
          <p className={css.inlineNotice} role="alert">{actionError.message}</p>
        )}
        {!downloading && status.localModel.errorMessage !== undefined && (
          <p className={css.inspSub} role="alert">{status.localModel.errorMessage}</p>
        )}

        <div className={css.actionRow}>
          {downloading ? (
            <button
              type="button"
              className={css.actionBtn}
              disabled={pending !== null && pending !== 'download'}
              onClick={() => { handleLocalModelAction('cancel') }}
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
                  disabled={busy}
                  onClick={() => { handleLocalModelAction('download') }}
                >
                  {t('memory.settings.downloadPack')}
                </button>
              )}
              {status.localModel.tier === 'tier1_local_pack' && status.localModel.state === 'ready' && (
                <>
                  <button
                    type="button"
                    className={css.actionBtn}
                    disabled={busy}
                    onClick={() => { handleLocalModelAction('unload') }}
                  >
                    {t('memory.settings.unloadPack')}
                  </button>
                  <button
                    type="button"
                    className={`${css.actionBtn} ${css.actionBtnDanger}`}
                    disabled={busy}
                    onClick={() => { handleLocalModelAction('clear-cache') }}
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
              disabled={busy}
              onClick={() => { void engine.onRunEngineDoctor() }}
            >
              {pending === 'doctor' ? t('memory.settings.doctorRunning') : t('memory.settings.doctorRun')}
            </button>
          </div>
        </div>
        {(actionError?.action === 'doctor' || actionError?.action === 'repair') && (
          <p className={css.inlineNotice} role="alert">{actionError.message}</p>
        )}
        <div className={css.doctorGrid}>
          {DOCTOR_COMPONENTS.map(([key, label]) => {
            const result = status.doctor[key]
            if (result === undefined) return null
            const state = !result.ready ? 'not_ready' : result.degraded === true ? 'degraded' : 'ready'
            const detail = key === 'models' && result.ready && status.localModel.state === 'ready'
              && status.localModel.resolvedHardwareTier === 'tier0_zero_download' && status.localModel.remediationAction === 'none'
              ? t('memory.settings.tier0Desc') : result.detail
            return (
              <div key={key} className={css.doctorCell} data-doctor-retain-flush={key === 'retainFlush' ? '' : undefined}>
                <span className={css.filterLabel}>{t(label)}</span>
                <span className={css.inspSub}>{t(DOCTOR_STATUS_KEYS[state])}</span>
                {state !== 'ready' && detail && <span className={css.inspSub}>{detail}</span>}
              </div>
            )
          })}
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
                disabled={busy}
                onClick={() => { void engine.onRepairEngine(remediation) }}
              >
                {pending === 'repair' ? t('memory.settings.doctorRepairing') : t('memory.settings.doctorRepair')}
              </button>
            </div>
          )
        })()}
      </section>

      {/* 5. Backups, Tombstone-safe Restore & Export (rendered inline in Settings -> Memory) */}
      {onExport !== undefined && (
        <>
          <MemoryBackupPanel t={t} engine={engine} idPrefix={idPrefix} inline />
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
        </>
      )}
    </>
  )
}

/**
 * Offer backup and restore only for the currently active embedded database.
 * @param props - Settings actions and the input prefix of this view.
 * @returns Backup controls with a restore receipt or an explanation of storage availability.
 */
export function MemoryBackupPanel({
  t, engine, idPrefix, inline,
}: Pick<MemoryEnginePanelsProps, 't' | 'engine' | 'idPrefix'> & { readonly inline?: boolean }): ReactElement {
  const [lastBackup, setLastBackup] = useState<MemoryExplorerBackupResult | null>(null)
  const [restorePathDraft, setRestorePathDraft] = useState('')
  const [lastRestore, setLastRestore] = useState<MemoryExplorerRestoreResult | null>(null)
  const busy = engine.pending !== null || engine.downloading

  const handleBackup = async (): Promise<void> => {
    setLastBackup(null)
    setLastRestore(null)
    const result = await engine.onCreateBackup()
    if (result !== null) {
      setLastBackup(result)
      setRestorePathDraft(result.backupPath)
    }
  }

  const handleRestore = async (): Promise<void> => {
    setLastRestore(null)
    setLastRestore(await engine.onRestoreBackup(restorePathDraft.trim()))
  }

  return (
    <section className={inline ? css.settingsCard : css.inspSection} data-settings-section={inline ? 'backup' : 'backup-restore'}>
      <h3 className={css.settingsCardTitle}>{t('memory.settings.backupHeading')}</h3>
      {!inline && <EngineNotices t={t} engine={engine} />}
      {(engine.actionError?.action === 'backup' || engine.actionError?.action === 'restore') && (
        <p className={css.inlineNotice} role="alert">{engine.actionError.message}</p>
      )}
      {engine.status?.storageMode === 'postgres' && <p className={css.inspSub}>{t('memory.settings.embeddedOnly')}</p>}
      {engine.status?.storageMode === 'embedded' && (
        <>
          <p className={css.inspSub}>{t('memory.settings.backupDesc')}</p>
          <div className={css.actionRow}>
            <button type="button" className={css.actionBtn} disabled={busy} onClick={() => { void handleBackup() }}>
              {engine.pending === 'backup' ? t('memory.settings.creatingBackup') : t('memory.settings.createBackup')}
            </button>
          </div>
          {lastBackup !== null && <p className={`${css.inspSub} ${css.propMono}`} role="status">{lastBackup.backupPath}</p>}
          <div className={css.inlineForm}>
            <label className={css.filterLabel} htmlFor={`${idPrefix}-restore-path`}>
              {t('memory.settings.restorePathLabel')}
            </label>
            <input
              id={`${idPrefix}-restore-path`}
              type="text"
              className={css.inspEditInput}
              value={restorePathDraft}
              disabled={busy}
              placeholder={t('memory.settings.restorePathPlaceholder')}
              onChange={(e) => { setLastRestore(null); setRestorePathDraft(e.target.value) }}
            />
            <div className={css.actionRow}>
              <button
                type="button"
                className={css.actionBtn}
                disabled={busy || restorePathDraft.trim().length === 0}
                onClick={() => { void handleRestore() }}
              >
                {engine.pending === 'restore' ? t('memory.settings.restoringAction') : t('memory.settings.restoreAction')}
              </button>
            </div>
            {lastRestore !== null && (
              <p className={css.inspSub} role="status">
                {t('memory.toast.backupRestored', { purged: lastRestore.factsPurgedByTombstones })}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  )
}
