/**
 * Four-tab Memory Settings Dialog:
 * 1. Engine & models (delegates to shared {@link MemoryEnginePanels})
 * 2. Sync & maintenance (workspace backfill, consolidation, JSON/Markdown export, Backup & tombstone-safe restore)
 * 3. Graph & physics (color mode, node sizing, relation labels, opacity, repulsion/link/collision sliders)
 * 4. Client access (per-client ACL read/write/pause controls)
 */

import { useState } from 'react'
import type { ReactElement } from 'react'
import { Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerBackupResult,
  MemoryExplorerClientAcl,
  MemoryExplorerClientAnalytics,
  MemoryExplorerDoctorRemediationAction,
  MemoryExplorerDoctorReport,
  MemoryExplorerEngineStatus,
  MemoryExplorerLocalModelActionRequest,
  MemoryExplorerRestoreResult,
  MemoryExplorerTestPostgresRequest,
  MemoryExplorerTestPostgresResult,
  MemoryExplorerUpdateEngineSettingsRequest,
} from '../../../types.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import {
  DEFAULT_GRAPH_PHYSICS,
  type GraphAppearancePrefs,
  type GraphColorMode,
  type GraphNodeScale,
  type GraphPhysicsPrefs,
} from '../state/model.ts'
import { DEFAULT_ENGINE_STATUS, MemoryEnginePanels } from './MemoryEnginePanels.tsx'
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
  readonly onTestPostgresConnection?: (
    (request: MemoryExplorerTestPostgresRequest) => Promise<MemoryExplorerTestPostgresResult | null>
  ) | undefined
  readonly onManageLocalModel?: ((action: MemoryExplorerLocalModelActionRequest) => Promise<void>) | undefined
  readonly onRunEngineDoctor?: (() => Promise<MemoryExplorerDoctorReport | null>) | undefined
  readonly onRepairEngine?: ((action: MemoryExplorerDoctorRemediationAction) => Promise<void>) | undefined
  readonly onCreateBackup?: (() => Promise<MemoryExplorerBackupResult | null>) | undefined
  readonly onRestoreBackup?: ((backupPath: string) => Promise<MemoryExplorerRestoreResult | null>) | undefined
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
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
  const status = engineStatus ?? DEFAULT_ENGINE_STATUS

  const [creatingBackup, setCreatingBackup] = useState(false)
  const [lastBackup, setLastBackup] = useState<MemoryExplorerBackupResult | null>(null)
  const [restorePathDraft, setRestorePathDraft] = useState('')
  const [restoringBackup, setRestoringBackup] = useState(false)
  const [lastRestore, setLastRestore] = useState<MemoryExplorerRestoreResult | null>(null)

  const clientIds = [...new Set([
    ...clientAcls.map(c => c.clientId),
    ...clientAnalytics.map(c => c.clientId),
  ])]
  const aclById = new Map(clientAcls.map(c => [c.clientId, c]))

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
          <MemoryEnginePanels
            t={t}
            status={status}
            idPrefix="mem"
            onUpdateEngineSettings={onUpdateEngineSettings}
            onTestPostgresConnection={onTestPostgresConnection}
            onManageLocalModel={onManageLocalModel}
            onRunEngineDoctor={onRunEngineDoctor}
            onRepairEngine={onRepairEngine}
            onOpenOrsusModelSettings={onOpenOrsusModelSettings === undefined
              ? undefined
              : () => {
                onClose()
                onOpenOrsusModelSettings()
              }}
          />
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
