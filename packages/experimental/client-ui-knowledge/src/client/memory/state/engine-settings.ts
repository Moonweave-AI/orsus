/** Engine reads and mutations shared by the workspace dialog and Settings → Memory. */

import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type {
  MemoryExplorerBackupResult,
  MemoryExplorerDoctorRemediationAction,
  MemoryExplorerDoctorReport,
  MemoryExplorerRestoreResult,
  MemoryExplorerTestPostgresResult,
  MemoryExplorerEngineStatus,
  MemoryExplorerExportResult,
  MemoryExplorerLocalModelActionRequest,
  MemoryExplorerTestPostgresRequest,
  MemoryExplorerUpdateEngineSettingsRequest,
} from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'
import type { KnowledgePort } from '../../port.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { EngineReadsContext } from './engine-reads.ts'

type EngineAction = MemoryExplorerLocalModelActionRequest['action'] | 'doctor' | 'repair' | 'settings' | 'storage' | 'backup' | 'restore' | 'probe'

const storageListeners = new WeakMap<AbortSignal, Set<() => void>>()

function modelInProgress(model: MemoryExplorerEngineStatus['localModel']): boolean {
  return model.state === 'downloading' || model.state === 'loading' || model.reindex?.phase === 'running'
}

interface EngineSettingsOptions {
  readonly port: KnowledgePort
  readonly lease: AbortSignal
  readonly active: boolean
  readonly t: KnowledgeTranslate
  readonly showToast: (message: string, tone?: 'success') => void
  readonly onStorageChanged?: () => void
}

/** Status, request state and actions for one authorized settings view. */
export interface MemoryEngineSettings {
  readonly status: MemoryExplorerEngineStatus | null
  readonly loadError: string | null
  readonly actionError: { readonly action: EngineAction; readonly message: string } | null
  readonly pending: EngineAction | null
  readonly downloading: boolean
  readonly refresh: () => void
  readonly onUpdateEngineSettings: (patch: MemoryExplorerUpdateEngineSettingsRequest) => Promise<MemoryExplorerEngineStatus | null>
  readonly onTestPostgresConnection: (request: MemoryExplorerTestPostgresRequest) => Promise<MemoryExplorerTestPostgresResult | null>
  readonly onManageLocalModel: (request: MemoryExplorerLocalModelActionRequest) => Promise<MemoryExplorerEngineStatus | null>
  readonly onRunEngineDoctor: () => Promise<MemoryExplorerDoctorReport | null>
  readonly onRepairEngine: (action: MemoryExplorerDoctorRemediationAction) => Promise<MemoryExplorerEngineStatus | null>
  readonly onCreateBackup: () => Promise<MemoryExplorerBackupResult | null>
  readonly onRestoreBackup: (backupPath: string) => Promise<MemoryExplorerRestoreResult | null>
}

/**
 * Unmounted views ignore results shared with the next view. Cancellation supersedes a download, including
 * any late progress samples. Storage changes invalidate the workspace only after the engine confirms them.
 * @param options - Authorized port, visibility, locale and workspace callbacks.
 * @returns Current engine state, retry control and settings actions.
 */
export function useMemoryEngineSettings(options: EngineSettingsOptions): MemoryEngineSettings {
  const { port, lease, active, t, showToast, onStorageChanged } = options
  const reads = useContext(EngineReadsContext)
  const [status, setStatus] = useState<MemoryExplorerEngineStatus | null>(() =>
    active ? reads?.peek(port, lease) ?? null : null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ action: EngineAction; message: string } | null>(null)
  const [pending, setPending] = useState<EngineAction | null>(null)
  const [refreshId, setRefreshId] = useState(0)
  const refresh = useCallback(() => { setRefreshId(id => id + 1) }, [])
  const currentAction = useRef<AbortController | null>(null)
  const readVersion = useRef(0)

  // Settings and the explorer can stay mounted together under the same membership lease.
  useEffect(() => {
    const listeners = storageListeners.get(lease) ?? new Set<() => void>()
    const listener = (): void => {
      onStorageChanged?.()
      if (active && currentAction.current === null) refresh()
    }
    listeners.add(listener)
    storageListeners.set(lease, listeners)
    return () => { listeners.delete(listener) }
  }, [lease, onStorageChanged, active, refresh])

  function storageChanged(): void {
    storageListeners.get(lease)?.forEach((listener) => { listener() })
  }

  useEffect(() => () => {
    currentAction.current?.abort()
    currentAction.current = null
  }, [lease, port])

  const read = useCallback(async (signal: AbortSignal): Promise<void> => {
    const version = ++readVersion.current
    try {
      signal.throwIfAborted()
      const result = await (reads?.load(port, lease) ?? port.getEngineStatus({}, signal))
      if (signal.aborted || readVersion.current !== version) return
      if (!result.ok) {
        setStatus(null)
        setLoadError(t('memory.settings.statusError'))
        return
      }
      setStatus(result.value)
      setLoadError(null)
    } catch (_error) {
      if (!signal.aborted && readVersion.current === version) setLoadError(t('memory.settings.statusError'))
    }
  }, [port, lease, reads, t])

  useEffect(() => {
    setLoadError(null)
    if (currentAction.current === null) setPending(null)
    if (!active) {
      setStatus(null)
      setActionError(null)
      return
    }
    const retained = reads?.peek(port, lease)
    if (retained !== undefined) setStatus(retained)
    const controller = new AbortController()
    void read(AbortSignal.any([controller.signal, lease]))
    return () => { controller.abort() }
  }, [active, read, lease, refreshId, reads, port])

  const downloading = pending === 'download' || status?.localModel.state === 'downloading'
  const monitor = !active || loadError !== null
    ? null
    : pending === 'download' ? 'install'
      : pending === null && status !== null && modelInProgress(status.localModel) ? 'background' : null
  useEffect(() => {
    if (monitor === null) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, lease])
    // Only refresh diagnostics and usage when the background operation finishes.
    const poll = async (): Promise<void> => {
      const version = ++readVersion.current
      try {
        signal.throwIfAborted()
        const result = await port.getLocalModelStatus({}, signal)
        if (signal.aborted || readVersion.current !== version) return
        if (!result.ok) {
          setLoadError(t('memory.settings.statusError'))
          return
        }
        if (monitor === 'background' && !modelInProgress(result.value)) {
          await read(signal)
          return
        }
        setStatus(previous => previous === null ? null : { ...previous, localModel: result.value })
      } catch (_error) {
        if (!signal.aborted && readVersion.current === version) setLoadError(t('memory.settings.statusError'))
        return
      }
      timer = setTimeout(() => { void poll() }, 1000)
    }
    let timer = setTimeout(() => { void poll() }, 1000)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [monitor, lease, port, read, refreshId, t])

  async function run<T>(
    action: EngineAction,
    work: (signal: AbortSignal) => Promise<RemoteResult<T>>,
    failure: KnowledgeKey,
    accept: (value: T) => boolean,
  ): Promise<T | null> {
    if (lease.aborted || (currentAction.current !== null && action !== 'cancel')) return null
    const controller = new AbortController()
    currentAction.current?.abort()
    currentAction.current = controller
    const signal = AbortSignal.any([controller.signal, lease])
    readVersion.current++
    setPending(action)
    setActionError(null)
    try {
      const result = await work(signal)
      if (signal.aborted) return null
      if (result.ok && accept(result.value)) return result.value
      setActionError({ action, message: t(failure) })
    } catch (_error) {
      if (!signal.aborted) setActionError({ action, message: t(failure) })
    } finally {
      if (currentAction.current === controller) {
        currentAction.current = null
        readVersion.current++
        setPending(null)
      }
    }
    if (action === 'cancel' && !signal.aborted) refresh()
    return null
  }

  function publish(next: MemoryExplorerEngineStatus): void {
    reads?.publish(port, lease, next)
    setStatus(next)
    setLoadError(null)
  }

  function acceptModel(
    next: MemoryExplorerEngineStatus,
    request?: MemoryExplorerLocalModelActionRequest,
    repair?: MemoryExplorerDoctorRemediationAction,
  ): boolean {
    publish(next)
    if (repair === 'retry_rejected_pieces') {
      if ((next.doctor.rejectedPieces ?? 0) > 0) return false
      showToast(t('memory.toast.piecesOrganised'), 'success')
      return true
    }
    const model = next.localModel
    if (repair === 'reindex_storage' ? !next.doctor.indexes.ready : model.state === 'error') return false
    if (repair === 'provision_runtime' && !model.runtimeInstalled) return false
    if (request?.action === 'download' || repair === 'install_tier1_eco' || repair === 'install_tier1_balanced') {
      if (model.state === 'downloading' || model.state === 'loading') return true
      const tier = repair === 'install_tier1_eco' ? 'tier1_eco' : repair === 'install_tier1_balanced' ? 'tier1_balanced' : request?.tier
      if (model.tier !== 'tier1_local_pack' || (tier !== undefined && tier !== model.resolvedHardwareTier)) {
        return false
      }
    }
    if (request?.action === 'verify') {
      const tier = model.tiers?.find(entry => entry.tier === request.tier)
      if (tier?.verified !== true) return false
    }
    showToast(t(request === undefined ? 'memory.toast.engineRepaired' : 'memory.toast.localModelUpdated'), 'success')
    return true
  }

  return {
    status, loadError, actionError, pending, downloading, refresh,
    onUpdateEngineSettings: (patch: MemoryExplorerUpdateEngineSettingsRequest) =>
      run(patch.storageMode === undefined ? 'settings' : 'storage', signal => port.updateEngineSettings(patch, signal), 'memory.settings.saveError', (next) => {
        publish(next)
        if (patch.storageMode !== undefined) {
          if (patch.storageMode !== next.storageMode) return false
          storageChanged()
        }
        showToast(t('memory.toast.engineSaved'), 'success')
        return true
      }),
    onTestPostgresConnection: (request: MemoryExplorerTestPostgresRequest) =>
      run('probe', signal => port.testPostgresConnection(request, signal), 'memory.settings.probeError', () => true),
    onManageLocalModel: (request: MemoryExplorerLocalModelActionRequest) =>
      run(request.action, signal => port.manageLocalModel(request, signal), 'memory.settings.packError', next => acceptModel(next, request)),
    onRunEngineDoctor: () =>
      run('doctor', signal => port.runEngineDoctor({}, signal), 'memory.settings.statusError', (doctor) => {
        setStatus(previous => previous === null ? null : { ...previous, doctor })
        showToast(t('memory.toast.doctorDone'), 'success')
        return true
      }),
    onRepairEngine: (action: MemoryExplorerDoctorRemediationAction) =>
      run(
        action === 'install_tier1_eco' || action === 'install_tier1_balanced' || action === 'provision_runtime' ? 'download' : 'repair',
        signal => port.repairEngine({ action }, signal),
        action === 'retry_rejected_pieces' ? 'memory.page.retryPiecesFailed' : 'memory.settings.repairError',
        next => acceptModel(next, undefined, action),
      ),
    onCreateBackup: () =>
      run('backup', signal => port.createBackup({}, signal), 'memory.settings.backupError', (receipt) => {
        if (!receipt.ok) return false
        showToast(t('memory.toast.backupCreated', {
          bytes: Math.max(1, Math.round(receipt.bytes / 1024)),
          tombstones: receipt.tombstonesCount,
        }), 'success')
        return true
      }),
    onRestoreBackup: (backupPath: string) =>
      run('restore', signal => port.restoreBackup({ backupPath, replayTombstones: true }, signal), 'memory.settings.restoreError', (receipt) => {
        if (!receipt.ok || !receipt.readBarrierLifted) return false
        showToast(t('memory.toast.backupRestored', { purged: receipt.factsPurgedByTombstones }), 'success')
        reads?.reset()
        storageChanged()
        refresh()
        return true
      }),
  }
}

/**
 * Start the browser download and release its URL even if dispatch fails.
 * @param data - Authorized, host-generated export.
 * @throws When this browser cannot initiate a download.
 */
export function downloadMemoryExport(data: MemoryExplorerExportResult): void {
  const type = data.format === 'json' ? 'application/json' : 'text/markdown'
  const url = URL.createObjectURL(new Blob([data.content], { type }))
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = data.filename
    link.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}
