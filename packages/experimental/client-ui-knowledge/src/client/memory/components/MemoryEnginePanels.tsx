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

import { ErrorBar, ErrorState, Button, Input, SkeletonRows, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  MemoryExplorerBackupResult,
  MemoryExplorerDoctorRemediationAction,
  MemoryExplorerDoctorReport,
  MemoryExplorerEngineStatus,
  MemoryExplorerLlmRoleOverrides,
  MemoryExplorerLocalModelActionRequest,
  MemoryExplorerPipelineTuning,
  MemoryExplorerPostgresSslMode,
  MemoryExplorerRestoreResult,
  MemoryExplorerTestPostgresResult,
} from '../../../types.ts'
import type { RecallSize } from '@moonweaveai/orsus-experimental-memory'

const RECALL_SIZE_MIN_TOKENS = 64
const RECALL_SIZE_MAX_TOKENS = 128_000
import type { MemoryEngineSettings } from '../state/engine-settings.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import {
  PresetOrCustomModelField,
  PresetOrCustomNumberField,
  PresetOrCustomTextField,
} from './PresetOrCustomFields.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemoryEnginePanels}. */
export interface MemoryEnginePanelsProps {
  /** The panels are a whole settings page rather than a dialog body. */
  readonly page?: boolean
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

function EngineNotices({ t, engine, page = false }: Pick<MemoryEnginePanelsProps, 't' | 'engine' | 'page'>): ReactElement {
  if (engine.loadError !== null && engine.status === null) {
    return (
      <ErrorState
        compact={!page}
        title={t('memory.settings.loadErrorTitle')}
        desc={engine.loadError}
        retryLabel={t('retry')}
        onRetry={engine.refresh}
      />
    )
  }
  return (
    <>
      {engine.loadError !== null ? (
        <div className={css.inlineNotice} role="alert">
          <span>{engine.loadError}</span>
          <Button size="sm" variant="secondary" onClick={engine.refresh}>{t('retry')}</Button>
        </div>
      ) : engine.status === null ? <SkeletonRows label={t('memory.loading')} /> : null}
    </>
  )
}

/** Use by finished model calls; a figure of zero is left out, and no finished call reads as one sentence. */
function UsagePanel({ t, usage, requests }: {
  readonly t: KnowledgeTranslate
  readonly usage: NonNullable<MemoryExplorerEngineStatus['tokenUsage']>
  /** Calls started in the last hour, unfinished ones included. */
  readonly requests: number
}): ReactElement {
  const tokens = usage.totalPromptTokens + usage.totalCompletionTokens
  const callsKey = usage.totalCalls === 1 ? 'memory.settings.usageCallsOne' : 'memory.settings.usageCallsCount'
  const rows: (readonly [KnowledgeKey, string])[] = []
  if (usage.totalCalls > 0) rows.push(['memory.settings.usageCalls', t(callsKey, { count: usage.totalCalls.toLocaleString() })])
  if (tokens > 0) rows.push(['memory.settings.usageTokens', t('memory.settings.usageTokensCount', { count: tokens.toLocaleString() })])
  if (usage.estimatedCostUsd > 0) {
    const cents = usage.estimatedCostUsd.toFixed(2)
    const amount = cents === '0.00' ? '<0.01' : cents
    rows.push(['memory.settings.usageCost', t('memory.settings.costUsd', { amount })])
  }
  return (
    <div className={css.inspSection} data-settings-section="token-usage">
      <span className={css.filterLabel}>{t('memory.settings.usageHeading')}</span>
      {rows.length === 0 ? <p className={css.inspSub}>{t(requests === 0 ? 'memory.settings.usageNone' : 'memory.settings.usageUnfinished')}</p> : (
        <dl className={css.propList}>
          {rows.map(([label, value]) => (
            <div key={label} className={css.propRow}>
              <dt className={css.propKey}>{t(label)}</dt>
              <dd className={css.propVal}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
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
      <EngineNotices t={t} engine={engine} page={props.page === true} />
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
  const modelRoutes = useMemo(() => {
    const routes = new Map<string, string>()
    for (const option of llm.availableModels) {
      routes.set(`${option.provider}/${option.model}`, `${option.provider} / ${option.label ?? option.model}`)
    }
    return routes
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
          <ModelNotConfiguredBanner
            t={t}
            notice={t('memory.settings.llmNotConfiguredDesc')}
            marker={{ 'data-llm-not-configured': '' }}
            onOpenOrsusModelSettings={onOpenOrsusModelSettings}
          />
        )}
        {actionError?.action === 'settings' && <ErrorBar>{actionError.message}</ErrorBar>}
        <p className={css.inspSub}>{t('memory.settings.llmNoKeysNote')}</p>
        <MemoryUseControls
          t={t} idPrefix={idPrefix} status={status} busy={busy}
          modelRoutes={modelRoutes} onUpdate={onUpdateEngineSettings}
        />
        {useFirst && <p className={css.inspSub}>{t('memory.settings.llmFirstUsed', { model: defaultModelDisplay })}</p>}
        <details className={css.modelSteps} open={new Set(LLM_ROLE_ITEMS.map(({ key }) => llm.roleOverrides[key] ?? '')).size > 1}>
          <summary>{t('memory.settings.modelSteps')}</summary>
          <div className={css.formRow2}>
            {LLM_ROLE_ITEMS.map(({ key, labelKey }) => {
              const currentValue = llm.roleOverrides[key] ?? ''
              const defaultOptionLabel = key === 'judge' && llm.roleOverrides.resolver !== undefined
                ? t('memory.settings.llmUseResolver', { model: llm.roleOverrides.resolver })
                : t(useFirst ? 'memory.settings.llmCatalogFallback' : 'memory.settings.llmUseDefault')
              return (
                <PresetOrCustomModelField
                  key={key}
                  id={`${idPrefix}-role-${key}`}
                  label={t(labelKey)}
                  value={currentValue}
                  defaultOptionLabel={defaultOptionLabel}
                  outsideCatalogLabel={model => t('memory.settings.llmOutsideCatalog', { model })}
                  modelRoutes={modelRoutes}
                  customPlaceholder={t('memory.settings.customModelPlaceholder')}
                  applyLabel={t('memory.settings.applyCustom')}
                  disabled={busy}
                  onChange={(value) => { void handleRoleOverrideChange(key, value) }}
                />
              )
            })}
          </div>
        </details>
        <AdvancedTuningSection t={t} idPrefix={idPrefix} status={status} busy={busy} onUpdate={onUpdateEngineSettings} />
        {status.llm.configured && onOpenOrsusModelSettings !== undefined && (
          <div className={css.actionRow}>
            <Button size="sm" variant="secondary"
              onClick={onOpenOrsusModelSettings}
            >
              {t('memory.settings.openOrsusModels')}
            </Button>
          </div>
        )}
        {status.tokenUsage !== undefined && <UsagePanel t={t} usage={status.tokenUsage} requests={status.modelUse?.requests ?? 0} />}
      </section>

      {/* 2. Storage Engine Selector (Embedded SQLite Default vs External PostgreSQL pgvector + BM25) */}
      <section className={css.settingsCard} data-settings-section="storage">
        <div className={css.settingsCardHead}>
          <h3 className={css.settingsCardTitle}>{t('memory.settings.storageHeading')}</h3>
        </div>
        {status.storageChoiceKept === false && <p className={css.inspSub}>{t('memory.settings.runtimeScope')}</p>}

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
            <Input
              id={`${idPrefix}-pg-url`}
              type="password"
              autoComplete="off"
              className={css.fieldFull}
              value={pgUrlDraft}
              placeholder={t('memory.settings.storagePostgresPlaceholder')}
              disabled={pending === 'storage'}
              onChange={(e) => { clearProbe(); setPgUrlDraft(e.target.value) }}
            />
            <div className={css.formRow2}>
              <div className={css.formField}>
                <span className={css.filterLabel}>{t('memory.settings.storagePostgresSsl')}</span>
                <kit.SelectMenu
                  size="sm"
                  triggerWidth="full"
                  ariaLabel={t('memory.settings.storagePostgresSsl')}
                  value={pgSslDraft}
                  options={[
                    { id: '', label: t('memory.settings.sslMode.fromUrl') },
                    ...SSL_MODE_OPTIONS.map(opt => ({ id: opt.value, label: t(opt.key) })),
                  ].map(option => ({ ...option, disabled: pending === 'storage' }))}
                  onChange={(value) => { clearProbe(); setSslOverride(parseSslMode(value)) }}
                />
              </div>
              <div className={css.formField}>
                <label className={css.filterLabel} htmlFor={`${idPrefix}-pg-pool`}>
                  {t('memory.settings.storagePostgresPool')}
                </label>
                <Input
                  id={`${idPrefix}-pg-pool`}
                  type="number"
                  min={1}
                  max={128}
                  placeholder="20"
                  className={css.fieldFull}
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
              <Button size="sm" variant="secondary"
                disabled={busy || !url || invalidPool}
                onClick={() => { void handleTestPg() }}
              >
                {testingPg ? t('memory.settings.testingConnection') : t('memory.settings.testConnection')}
              </Button>
              <Button size="sm" variant="primary"
                disabled={busy || invalidPool || needsUrl}
                onClick={() => { void handleSaveStorage() }}
              >
                {t('memory.settings.saveStorage')}
              </Button>
            </div>
          </div>
        )}

        {storageDraft === 'embedded' && status.storageMode !== 'embedded' && (
          <div className={css.actionRow}>
            <Button size="sm" variant="primary"
              disabled={busy}
              onClick={() => { void handleSaveStorage() }}
            >
              {t('memory.settings.saveStorage')}
            </Button>
          </div>
        )}

        {(actionError?.action === 'storage' || actionError?.action === 'probe') && (
          <ErrorBar>{actionError.message}</ErrorBar>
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
                        <Button size="sm" variant="secondary"
                          disabled={busy || !entry.eligible}
                          onClick={() => { handleLocalModelAction('download', tierId) }}
                        >
                          {isEco ? t('memory.settings.downloadTierEco') : t('memory.settings.downloadTierBalanced')}
                        </Button>
                      )}
                      {entry.installed && !downloading && (
                        <>
                          {!active && (
                            <Button size="sm" variant="secondary"
                              disabled={busy || !entry.eligible}
                              onClick={() => { handleLocalModelAction('download', tierId) }}
                            >
                              {t('memory.settings.activateTier')}
                            </Button>
                          )}
                          <Button size="sm" variant="secondary"
                            disabled={busy}
                            onClick={() => { handleLocalModelAction('verify', tierId) }}
                          >
                            {t('memory.settings.verifyPack')}
                          </Button>
                          <Button size="sm" variant="danger"
                            disabled={busy}
                            onClick={() => { handleLocalModelAction('remove-pack', tierId) }}
                          >
                            {t('memory.settings.removePack')}
                          </Button>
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
                <Button size="sm" variant="secondary"
                  disabled={busy}
                  onClick={() => { handleLocalModelAction('cancel-reindex') }}
                >
                  {t('memory.settings.cancelReindex')}
                </Button>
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
                    processed: reindex.processedItems.toLocaleString(),
                    total: reindex.totalItems.toLocaleString(),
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
          <ErrorBar>{actionError.message}</ErrorBar>
        )}
        {!downloading && status.localModel.errorMessage !== undefined && (
          <ErrorBar>{status.localModel.errorMessage}</ErrorBar>
        )}

        <div className={css.actionRow}>
          {downloading ? (
            <Button size="sm" variant="secondary"
              disabled={pending !== null && pending !== 'download'}
              onClick={() => { handleLocalModelAction('cancel') }}
            >
              {t('memory.settings.cancelDownload')}
            </Button>
          ) : (
            <>
              {!(status.localModel.tiers !== undefined && status.localModel.tiers.some(entry => entry.tier !== 'tier0_zero_download'))
                && (status.localModel.tier === 'tier0_bm25' || status.localModel.state === 'not_downloaded' || status.localModel.state === 'error') && (
                <Button size="sm" variant="secondary"
                  disabled={busy}
                  onClick={() => { handleLocalModelAction('download') }}
                >
                  {t('memory.settings.downloadPack')}
                </Button>
              )}
              {status.localModel.tier === 'tier1_local_pack' && status.localModel.state === 'ready' && (
                <>
                  <Button size="sm" variant="secondary"
                    disabled={busy}
                    onClick={() => { handleLocalModelAction('unload') }}
                  >
                    {t('memory.settings.unloadPack')}
                  </Button>
                  <Button size="sm" variant="danger"
                    disabled={busy}
                    onClick={() => { handleLocalModelAction('clear-cache') }}
                  >
                    {t('memory.settings.clearPackCache')}
                  </Button>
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
            <Button size="sm" variant="secondary"
              disabled={busy}
              onClick={() => { void engine.onRunEngineDoctor() }}
            >
              {pending === 'doctor' ? t('memory.settings.doctorRunning') : t('memory.settings.doctorRun')}
            </Button>
          </div>
        </div>
        {(actionError?.action === 'doctor' || actionError?.action === 'repair') && (
          <ErrorBar>{actionError.message}</ErrorBar>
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
                {result.latencyMs !== undefined && (
                  <span className={css.inspSub}>{t('memory.page.latencyMs', { ms: Math.round(result.latencyMs) })}</span>
                )}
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
              <Button size="sm" variant="secondary"
                disabled={busy}
                onClick={() => { void engine.onRepairEngine(remediation) }}
              >
                {pending === 'repair' ? t('memory.settings.doctorRepairing') : t('memory.settings.doctorRepair')}
              </Button>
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
            <MemoryExportActions t={t} onExport={onExport} />
          </section>
        </>
      )}
    </>
  )
}

/**
 * Render the JSON and Markdown export buttons.
 * @param props - translator and the export command.
 * @returns the button row.
 */
export function MemoryExportActions({ t, onExport }: {
  readonly t: KnowledgeTranslate
  readonly onExport: (format: 'json' | 'markdown') => void
}): ReactElement {
  return (
    <div className={css.actionRow}>
      <Button size="sm" variant="secondary" onClick={() => { onExport('json') }}>
        {t('memory.toolbar.exportJson')}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => { onExport('markdown') }}>
        {t('memory.toolbar.exportMarkdown')}
      </Button>
    </div>
  )
}

/**
 * Render the warning that no language model is configured, with the way to the model settings.
 * @param props - translator, what the missing model disables, a test marker attribute and the settings command.
 * @returns the warning banner.
 */
export function ModelNotConfiguredBanner({ t, notice, marker, onOpenOrsusModelSettings }: {
  readonly t: KnowledgeTranslate
  readonly notice: string
  readonly marker: Readonly<Record<`data-${string}`, string>>
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
}): ReactElement {
  return (
    <div className={css.llmNoticeBanner} role="alert" {...marker}>
      <span className={css.storageOptionTitle}>{t('memory.settings.llmNotConfiguredBanner')}</span>
      <p className={css.inspSub}>{notice}</p>
      {onOpenOrsusModelSettings !== undefined && (
        <div className={css.actionRow}>
          <Button size="sm" variant="secondary"
            onClick={onOpenOrsusModelSettings}
          >
            {t('memory.settings.openOrsusModels')}
          </Button>
        </div>
      )}
    </div>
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
        <ErrorBar>{engine.actionError.message}</ErrorBar>
      )}
      {engine.status?.storageMode === 'postgres' && <p className={css.inspSub}>{t('memory.settings.embeddedOnly')}</p>}
      {engine.status?.storageMode === 'embedded' && (
        <>
          <p className={css.inspSub}>{t('memory.settings.backupDesc')}</p>
          <div className={css.actionRow}>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void handleBackup() }}>
              {engine.pending === 'backup' ? t('memory.settings.creatingBackup') : t('memory.settings.createBackup')}
            </Button>
          </div>
          {lastBackup !== null && <p className={`${css.inspSub} ${css.propMono}`} role="status">{lastBackup.backupPath}</p>}
          <div className={css.inlineForm}>
            <label className={css.filterLabel} htmlFor={`${idPrefix}-restore-path`}>
              {t('memory.settings.restorePathLabel')}
            </label>
            <Input
              id={`${idPrefix}-restore-path`}
              type="text"
              className={css.fieldFull}
              value={restorePathDraft}
              disabled={busy}
              placeholder={t('memory.settings.restorePathPlaceholder')}
              onChange={(e) => { setLastRestore(null); setRestorePathDraft(e.target.value) }}
            />
            <div className={css.actionRow}>
              <Button size="sm" variant="secondary"
                disabled={busy || restorePathDraft.trim().length === 0}
                onClick={() => { void handleRestore() }}
              >
                {engine.pending === 'restore' ? t('memory.settings.restoringAction') : t('memory.settings.restoreAction')}
              </Button>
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

const HOURLY_PRESETS = [0, 15, 60, 240] as const
const RECALL_SIZE_PRESETS = ['auto', 'small', 'medium', 'large'] as const
const MEMORY_ROLES = ['router', 'writer', 'resolver', 'judge', 'answer'] as const
const USE_GROUPS = {
  organise: ['extract_window', 'reconcile_state'],
  summarise: ['synthesize_community'],
  understand: ['resolve_query_time', 'assess_evidence_gap'],
  check: ['answer_citations'],
} as const

/** The three choices that decide what memory costs: how often it asks a model, which model, and how much it recalls. */
function MemoryUseControls({ t, idPrefix, status, busy, modelRoutes, onUpdate }: {
  readonly t: KnowledgeTranslate
  readonly idPrefix: string
  readonly status: MemoryExplorerEngineStatus
  readonly busy: boolean
  readonly modelRoutes: ReadonlyMap<string, string>
  readonly onUpdate: MemoryEngineSettings['onUpdateEngineSettings']
}): ReactElement {
  const { modelUse } = status
  const limit = modelUse?.limit
  const chosen = new Set(MEMORY_ROLES.map(role => status.llm.roleOverrides[role] ?? ''))
  const [only] = chosen
  const model = chosen.size === 1 ? only ?? '' : 'mixed'
  const used = modelUse === undefined ? [] : Object.entries(USE_GROUPS).flatMap(([group, tasks]) => {
    const count = tasks.reduce((sum, task) => sum + (modelUse.byTask[task] ?? 0), 0)
    return count === 0 ? [] : [t(`memory.settings.use.${group as keyof typeof USE_GROUPS}`, { count })]
  })
  return (
    <div data-memory-use="">
      <p className={css.inspSub}>{t('memory.settings.costNote')}</p>
      <div className={css.formRow2}>
        {limit !== undefined && (
          <PresetOrCustomNumberField
            id={`${idPrefix}-hourly-limit`}
            label={t('memory.settings.hourlyLimit')}
            value={limit}
            presets={HOURLY_PRESETS.map(count => ({
              value: count,
              label: count === 0 ? t('memory.settings.noLimit') : t('memory.settings.perHour', { count }),
            }))}
            min={0}
            unit={t('memory.settings.unitPerHour')}
            applyLabel={t('memory.settings.applyCustom')}
            disabled={busy}
            onChange={(next) => {
              if (typeof next === 'number') void onUpdate({ modelCallsPerHour: next })
            }}
          />
        )}
        <PresetOrCustomModelField
          id={`${idPrefix}-memory-model`}
          label={t('memory.settings.memoryModel')}
          value={model}
          defaultOptionLabel={t('memory.settings.llmUseDefault')}
          extraOptions={model === 'mixed' ? [{ id: 'mixed', label: t('memory.settings.modelPerTask') }] : []}
          outsideCatalogLabel={value => t('memory.settings.llmOutsideCatalog', { model: value })}
          modelRoutes={modelRoutes}
          customPlaceholder={t('memory.settings.customModelPlaceholder')}
          applyLabel={t('memory.settings.applyCustom')}
          disabled={busy}
          onChange={(value) => {
            if (value === 'mixed') return
            void onUpdate({
              llmRoleOverrides: value === '' ? {} : Object.fromEntries(MEMORY_ROLES.map(role => [role, value])),
            })
          }}
        />
        {status.recallSize !== undefined && (
          <PresetOrCustomNumberField<RecallSize>
            id={`${idPrefix}-recall-size`}
            label={t('memory.settings.recallSize')}
            hint={t('memory.settings.recallSize.autoHint')}
            value={status.recallSize}
            presets={RECALL_SIZE_PRESETS.map(size => ({
              value: size,
              label: t(`memory.settings.recallSize.${size}`),
            }))}
            min={RECALL_SIZE_MIN_TOKENS}
            max={RECALL_SIZE_MAX_TOKENS}
            unit={t('memory.settings.unitTokens')}
            placeholder="1500"
            applyLabel={t('memory.settings.applyCustom')}
            disabled={busy}
            onChange={(next) => { void onUpdate({ recallSize: next }) }}
          />
        )}
      </div>
      {modelUse !== undefined && (
        <p className={css.inspSub}>
          {t('memory.settings.lastHour', { count: modelUse.requests })}
          {used.length === 0 ? '' : ` ${used.join(' · ')}`}
        </p>
      )}
    </div>
  )
}

/** Collapsible advanced pipeline tuning controls with presets and free custom entry. */
function AdvancedTuningSection({ t, idPrefix, status, busy, onUpdate }: {
  readonly t: KnowledgeTranslate
  readonly idPrefix: string
  readonly status: MemoryExplorerEngineStatus
  readonly busy: boolean
  readonly onUpdate: MemoryEngineSettings['onUpdateEngineSettings']
}): ReactElement {
  const tuning = status.pipelineTuning
  const applyTuning = (patch: MemoryExplorerPipelineTuning): void => {
    void onUpdate({ pipelineTuning: patch })
  }
  const applyLabel = t('memory.settings.applyCustom')
  const offLabel = t('memory.settings.tuning.off')
  const defaultLabel = t('memory.settings.tuning.default')

  return (
    <details className={css.modelSteps} data-advanced-tuning="">
      <summary>{t('memory.settings.advancedTuning')}</summary>
      <div className={css.advancedTuningGrid}>
        <PresetOrCustomNumberField
          id={`${idPrefix}-tuning-idle-flush`}
          label={t('memory.settings.tuning.idleFlushMs')}
          value={tuning?.idleFlushMs ?? 30_000}
          presets={[
            { value: 0, label: offLabel },
            { value: 10_000, label: '10000' },
            { value: 30_000, label: '30000' },
            { value: 60_000, label: '60000' },
          ]}
          min={0}
          unit={t('memory.settings.unitMs')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { if (typeof next === 'number') applyTuning({ idleFlushMs: next }) }}
        />
        <PresetOrCustomNumberField
          id={`${idPrefix}-tuning-consolidate-tokens`}
          label={t('memory.settings.tuning.consolidateTriggerTokens')}
          value={tuning?.consolidateTriggerTokens ?? 24_000}
          presets={[
            { value: 8_000, label: '8000' },
            { value: 16_000, label: '16000' },
            { value: 24_000, label: '24000' },
            { value: 48_000, label: '48000' },
          ]}
          min={1}
          unit={t('memory.settings.unitTokens')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { if (typeof next === 'number') applyTuning({ consolidateTriggerTokens: next }) }}
        />
        <PresetOrCustomNumberField
          id={`${idPrefix}-tuning-max-context`}
          label={t('memory.settings.tuning.maxContextTokens')}
          value={tuning?.maxContextTokens ?? 48_000}
          presets={[
            { value: 16_000, label: '16000' },
            { value: 32_000, label: '32000' },
            { value: 48_000, label: '48000' },
            { value: 96_000, label: '96000' },
          ]}
          min={128}
          unit={t('memory.settings.unitTokens')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { if (typeof next === 'number') applyTuning({ maxContextTokens: next }) }}
        />
        <PresetOrCustomNumberField
          id={`${idPrefix}-tuning-rerank-candidates`}
          label={t('memory.settings.tuning.rerankCandidates')}
          value={tuning?.rerankCandidates ?? 96}
          presets={[
            { value: 32, label: '32' },
            { value: 64, label: '64' },
            { value: 96, label: '96' },
            { value: 160, label: '160' },
          ]}
          min={1}
          unit={t('memory.settings.unitCount')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { if (typeof next === 'number') applyTuning({ rerankCandidates: next }) }}
        />
        <PresetOrCustomNumberField
          id={`${idPrefix}-tuning-gap-rounds`}
          label={t('memory.settings.tuning.maxGapRounds')}
          value={tuning?.maxGapRounds ?? 3}
          presets={[
            { value: 0, label: offLabel },
            { value: 1, label: '1' },
            { value: 3, label: '3' },
            { value: 5, label: '5' },
          ]}
          min={0}
          unit={t('memory.settings.unitRounds')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { if (typeof next === 'number') applyTuning({ maxGapRounds: next }) }}
        />
        <PresetOrCustomNumberField
          id={`${idPrefix}-tuning-llm-deadline`}
          label={t('memory.settings.tuning.llmDeadlineMs')}
          value={tuning?.llmDeadlineMs ?? 180_000}
          presets={[
            { value: 30_000, label: '30000' },
            { value: 60_000, label: '60000' },
            { value: 180_000, label: '180000' },
            { value: 300_000, label: '300000' },
          ]}
          min={100}
          unit={t('memory.settings.unitMs')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { if (typeof next === 'number') applyTuning({ llmDeadlineMs: next }) }}
        />
        <PresetOrCustomNumberField
          id={`${idPrefix}-tuning-rerank-deadline`}
          label={t('memory.settings.tuning.rerankDeadlineMs')}
          value={tuning?.rerankDeadlineMs ?? 15_000}
          presets={[
            { value: 5_000, label: '5000' },
            { value: 15_000, label: '15000' },
            { value: 30_000, label: '30000' },
            { value: 60_000, label: '60000' },
          ]}
          min={100}
          unit={t('memory.settings.unitMs')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { if (typeof next === 'number') applyTuning({ rerankDeadlineMs: next }) }}
        />
        <PresetOrCustomNumberField
          id={`${idPrefix}-tuning-pg-pool`}
          label={t('memory.settings.tuning.pgMaxConnections')}
          value={tuning?.pgMaxConnections ?? status.postgresMaxPoolSize ?? 20}
          presets={[
            { value: 5, label: '5' },
            { value: 10, label: '10' },
            { value: 20, label: '20' },
            { value: 50, label: '50' },
          ]}
          min={1}
          max={128}
          unit={t('memory.settings.unitConnections')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { if (typeof next === 'number') applyTuning({ pgMaxConnections: next }) }}
        />
        <PresetOrCustomTextField
          id={`${idPrefix}-tuning-local-mirror`}
          label={t('memory.settings.tuning.localModelMirror')}
          value={tuning?.localModelMirror ?? ''}
          presets={[
            { value: '', label: defaultLabel },
            { value: 'https://hf-mirror.com', label: 'hf-mirror.com' },
          ]}
          placeholder={t('memory.settings.tuning.localModelMirrorPlaceholder')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { applyTuning({ localModelMirror: next }) }}
        />
        <PresetOrCustomTextField
          id={`${idPrefix}-tuning-local-dir`}
          label={t('memory.settings.tuning.localModelDir')}
          value={tuning?.localModelDir ?? ''}
          presets={[
            { value: '', label: defaultLabel },
          ]}
          placeholder={t('memory.settings.tuning.localModelDirPlaceholder')}
          applyLabel={applyLabel}
          disabled={busy}
          onChange={(next) => { applyTuning({ localModelDir: next }) }}
        />
      </div>
    </details>
  )
}
