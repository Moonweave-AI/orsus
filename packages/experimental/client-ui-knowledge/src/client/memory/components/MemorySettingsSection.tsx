/**
 * Standalone Settings -> Memory section registered via `settings.section` (`id: 'memory'`, `order: 26`).
 * Exposes `MM-7` local model quality packs & background reindex, `MM-8` embedded SQLite vs
 * external PostgreSQL backend switching & credential-safe connection testing, Orsus LLM binding,
 * tombstone-safe backups & export, and `doctor` health + one-click repair.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Toast } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  MemoryExplorerBackupResult,
  MemoryExplorerDoctorRemediationAction,
  MemoryExplorerDoctorReport,
  MemoryExplorerEngineStatus,
  MemoryExplorerLocalModelActionRequest,
  MemoryExplorerRestoreResult,
  MemoryExplorerTestPostgresRequest,
  MemoryExplorerTestPostgresResult,
  MemoryExplorerUpdateEngineSettingsRequest,
} from '../../../types.ts'
import { failureKey } from '../../failure.ts'
import type { KnowledgePort } from '../../port.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { DEFAULT_ENGINE_STATUS, MemoryEnginePanels } from './MemoryEnginePanels.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemorySettingsSection}. */
export interface MemorySettingsSectionProps {
  /** Authenticated Remote port to `knowledgePage`. */
  readonly port: KnowledgePort
  /** Active member access lease; aborts in-flight calls when revoked. */
  readonly lease: AbortSignal
  /** Namespace-bound translator for the knowledge locale dictionary. */
  readonly t: KnowledgeTranslate
  /** Optional handler navigating to Settings -> Models. */
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
  /** Optional handler navigating to the Memory Explorer main panel. */
  readonly onOpenWorkspace?: (() => void) | undefined
}

interface SettingsToast {
  readonly seq: number
  readonly text: string
  readonly tone?: 'success' | undefined
}

/**
 * Render the standalone Settings -> Memory section mounted inside Orsus Settings.
 * @param props - Remote port, member access lease, translator, and navigation callbacks.
 * @returns Settings section container element.
 */
export function MemorySettingsSection({
  port,
  lease,
  t,
  onOpenOrsusModelSettings,
  onOpenWorkspace,
}: MemorySettingsSectionProps): ReactElement {
  const [status, setStatus] = useState<MemoryExplorerEngineStatus>(DEFAULT_ENGINE_STATUS)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<SettingsToast | null>(null)
  const toastSeqRef = useRef(0)

  const showToast = useCallback((text: string, tone?: 'success'): void => {
    toastSeqRef.current += 1
    setNotice({ seq: toastSeqRef.current, text, ...(tone === undefined ? {} : { tone }) })
  }, [])

  const loadStatus = useCallback(async (signal: AbortSignal): Promise<void> => {
    setLoading(true)
    setLoadError(null)
    try {
      const res = await port.getEngineStatus({}, signal)
      if (signal.aborted) return
      if (!res.ok) {
        setLoadError(t(failureKey(res.error)))
        return
      }
      setStatus(res.value)
    } catch (_err: unknown) {
      if (!signal.aborted) setLoadError(t('memory.loadError'))
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }, [port, t])

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    void loadStatus(signal)
    return () => { controller.abort() }
  }, [lease, loadStatus])

  const handleUpdateSettings = useCallback(async (patch: MemoryExplorerUpdateEngineSettingsRequest): Promise<void> => {
    try {
      const res = await port.updateEngineSettings(patch, lease)
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      setStatus(res.value)
      showToast(t('memory.toast.engineSaved'), 'success')
    } catch (_err: unknown) {
      showToast(t('error.generic'))
    }
  }, [port, lease, showToast, t])

  const handleTestPostgres = useCallback(async (
    request: MemoryExplorerTestPostgresRequest,
  ): Promise<MemoryExplorerTestPostgresResult | null> => {
    try {
      const res = await port.testPostgresConnection(request, lease)
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return null
      }
      return res.value
    } catch (_err: unknown) {
      showToast(t('error.generic'))
      return null
    }
  }, [port, lease, showToast, t])

  const handleManageLocalModel = useCallback(async (action: MemoryExplorerLocalModelActionRequest): Promise<void> => {
    try {
      const res = await port.manageLocalModel(action, lease)
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      setStatus(res.value)
      showToast(t('memory.toast.localModelUpdated'), 'success')
    } catch (_err: unknown) {
      showToast(t('error.generic'))
    }
  }, [port, lease, showToast, t])

  const handleRunDoctor = useCallback(async (): Promise<MemoryExplorerDoctorReport | null> => {
    try {
      const res = await port.runEngineDoctor({}, lease)
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return null
      }
      setStatus(prev => ({ ...prev, doctor: res.value }))
      showToast(t('memory.toast.doctorDone'), 'success')
      return res.value
    } catch (_err: unknown) {
      showToast(t('error.generic'))
      return null
    }
  }, [port, lease, showToast, t])

  const handleRepairEngine = useCallback(async (action: MemoryExplorerDoctorRemediationAction): Promise<void> => {
    try {
      const res = await port.repairEngine({ action }, lease)
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      setStatus(res.value)
      showToast(t('memory.toast.engineRepaired'), 'success')
    } catch (_err: unknown) {
      showToast(t('error.generic'))
    }
  }, [port, lease, showToast, t])

  const handleCreateBackup = useCallback(async (): Promise<MemoryExplorerBackupResult | null> => {
    try {
      const res = await port.createBackup({}, lease)
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return null
      }
      showToast(
        t('memory.toast.backupCreated', {
          bytes: Math.max(1, Math.round(res.value.bytes / 1024)),
          tombstones: res.value.tombstonesCount,
        }),
        'success',
      )
      return res.value
    } catch (_err: unknown) {
      showToast(t('error.generic'))
      return null
    }
  }, [port, lease, showToast, t])

  const handleRestoreBackup = useCallback(async (backupPath: string): Promise<MemoryExplorerRestoreResult | null> => {
    try {
      const res = await port.restoreBackup({ backupPath, replayTombstones: true }, lease)
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return null
      }
      showToast(
        t('memory.toast.backupRestored', { purged: res.value.factsPurgedByTombstones }),
        'success',
      )
      return res.value
    } catch (_err: unknown) {
      showToast(t('error.generic'))
      return null
    }
  }, [port, lease, showToast, t])

  const handleExport = useCallback((format: 'json' | 'markdown'): void => {
    void port.exportMemories({ format, includeArchived: true }, lease).then((res) => {
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      try {
        const mime = res.value.format === 'json' ? 'application/json' : 'text/markdown'
        const blob = new Blob([res.value.content], { type: mime })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = res.value.filename
        a.click()
        URL.revokeObjectURL(url)
      } catch (_blobErr: unknown) {
        // Blob downloads are unavailable in headless test environments; toast confirms export.
      }
      showToast(t('memory.toast.exported', { count: res.value.factCount }), 'success')
    }).catch(() => {
      showToast(t('error.generic'))
    })
  }, [port, lease, showToast, t])

  return (
    <section
      className={css.settingsSectionRoot}
      aria-label={t('memory.settings.sectionTitle')}
      aria-busy={loading}
      data-settings-memory-section=""
    >
      <div className={css.settingsSectionHeader}>
        <div>
          <h2 className={css.settingsSectionTitle}>{t('memory.settings.sectionTitle')}</h2>
          <p className={css.settingsSectionDesc}>{t('memory.settings.sectionDesc')}</p>
        </div>
        {onOpenWorkspace !== undefined && (
          <button type="button" className={css.actionBtn} onClick={onOpenWorkspace}>
            {t('memory.settings.openWorkspace')}
          </button>
        )}
      </div>

      {loadError !== null && (
        <div className={css.inlineNotice} role="alert">
          <span>{loadError}</span>
          <button
            type="button"
            className={css.actionBtn}
            onClick={() => { void loadStatus(lease) }}
          >
            {t('retry')}
          </button>
        </div>
      )}

      <MemoryEnginePanels
        t={t}
        status={status}
        idPrefix="settings-mem"
        includeMaintenanceCards
        onUpdateEngineSettings={handleUpdateSettings}
        onTestPostgresConnection={handleTestPostgres}
        onManageLocalModel={handleManageLocalModel}
        onRunEngineDoctor={handleRunDoctor}
        onRepairEngine={handleRepairEngine}
        onCreateBackup={handleCreateBackup}
        onRestoreBackup={handleRestoreBackup}
        onExport={handleExport}
        onOpenOrsusModelSettings={onOpenOrsusModelSettings}
      />

      {notice !== null && (
        <Toast
          key={notice.seq}
          text={notice.text}
          {...(notice.tone === undefined ? {} : { tone: notice.tone })}
          onDone={() => { setNotice(cur => (cur?.seq === notice.seq ? null : cur)) }}
        />
      )}
    </section>
  )
}
