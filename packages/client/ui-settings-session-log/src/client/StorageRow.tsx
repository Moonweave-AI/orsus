/** General settings row and clean-up dialog for stored Session logs. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, ConfirmDialog, Dialog, Input, fileSizeText } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import css from './StorageRow.module.css'

/** Session storage totals the Host reports. */
export interface StorageUsage {
  /** Stored Sessions, subagent children included. */
  readonly sessions: number
  /** Bytes on disk across those Sessions. */
  readonly bytes: number
}

/** Sessions a clean-up selected, and how many it removed. */
export interface StorageSelection {
  /** Selected Sessions. */
  readonly sessions: number
  /** Bytes on disk of the selected Sessions. */
  readonly bytes: number
  /** Sessions removed; zero for a preview. */
  readonly removed: number
}

/** Why a storage request failed, as far as the member can act on it. */
export type StorageFailure = 'failed' | 'changed' | 'ownerOnly'

/** Host calls the row makes. Each rejects with a {@link StorageFailureError}. */
export interface StoragePort {
  /**
   * Read the storage totals.
   * @param signal - cancels the read when the row unmounts.
   * @returns the totals.
   */
  usage(signal: AbortSignal): Promise<StorageUsage>
  /**
   * Preview or remove Sessions idle for a number of days.
   * @param request - idle days, and for a removal the previewed Session count.
   * @param signal - cancels the call when the dialog closes.
   * @returns the selection and, for a removal, the removed count.
   */
  prune(request: { readonly days: number; readonly expected?: number }, signal: AbortSignal): Promise<StorageSelection>
}

/** A storage request failure carrying the reason the row reports. */
export class StorageFailureError extends Error {
  /** @param reason - what the member is told. */
  constructor(readonly reason: StorageFailure) {
    super(`session storage request failed: ${reason}`)
  }
}

/** Accepted storage port supplied by the plugin. */
export interface StorageInjected {
  port: StoragePort
}

type Face = InjectFace<StorageInjected> & PropsLocale<'settings.sessionLog'>

type Usage = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; value: StorageUsage }

/**
 * Render stored Session totals and open the clean-up dialog.
 * @param props - the storage port and localized copy.
 * @returns the General row.
 */
export function StorageRow({ port, t }: PropsRuntime<'settings.general.item'> & Face): ReactNode {
  const [usage, setUsage] = useState<Usage>({ status: 'loading' })
  const [open, setOpen] = useState(false)
  const load = useCallback((signal: AbortSignal) => {
    port.usage(signal).then(
      (value) => { if (!signal.aborted) setUsage({ status: 'ready', value }) },
      () => { if (!signal.aborted) setUsage({ status: 'failed' }) },
    )
  }, [port])
  const reload = useRef<AbortController | undefined>(undefined)
  const refresh = useCallback(() => {
    reload.current?.abort()
    reload.current = new AbortController()
    load(reload.current.signal)
  }, [load])
  useEffect(() => {
    refresh()
    return () => { reload.current?.abort() }
  }, [refresh])
  const description = usage.status === 'ready'
    ? t(usage.value.sessions === 1 ? 'storageSummaryOne' : 'storageSummary',
      { sessions: String(usage.value.sessions), size: fileSizeText(usage.value.bytes) })
    : t(usage.status === 'loading' ? 'storageLoading' : 'storageUnavailable')
  return <div className={css.row}>
    <div>
      <div className={css.title}>{t('storageTitle')}</div>
      <div className={css.description}>{description}</div>
    </div>
    {usage.status === 'failed'
      ? <Button variant="secondary" size="sm" onClick={() => { setUsage({ status: 'loading' }); refresh() }}>{t('storageRetry')}</Button>
      : <Button variant="secondary" size="sm" disabled={usage.status !== 'ready'} onClick={() => { setOpen(true) }}>{t('storageManage')}</Button>}
    {open && <CleanUp port={port} t={t} onClose={() => { setOpen(false) }} onRemoved={refresh} />}
  </div>
}

type Phase =
  | { status: 'idle' }
  | { status: 'working' }
  | { status: 'previewed'; days: number; selection: StorageSelection }
  | { status: 'confirming'; days: number; selection: StorageSelection }
  | { status: 'removed'; removed: number }

function CleanUp({ port, t, onClose, onRemoved }: {
  port: StoragePort
  t: Face['t']
  onClose: () => void
  onRemoved: () => void
}): ReactNode {
  const [days, setDays] = useState('90')
  const [phase, setPhase] = useState<Phase>({ status: 'idle' })
  const [failure, setFailure] = useState<StorageFailure | undefined>(undefined)
  const call = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { call.current?.abort() }, [])
  const count = Number(days)
  const valid = Number.isSafeInteger(count) && count >= 1
  const run = async <T,>(work: (signal: AbortSignal) => Promise<T>, done: (value: T) => Phase, back: Phase): Promise<void> => {
    call.current?.abort()
    const controller = new AbortController()
    call.current = controller
    setFailure(undefined)
    setPhase({ status: 'working' })
    try {
      const value = await work(controller.signal)
      if (!controller.signal.aborted) setPhase(done(value))
    } catch (error: unknown) {
      if (controller.signal.aborted) return
      setFailure(error instanceof StorageFailureError ? error.reason : 'failed')
      setPhase(back)
    }
  }
  const preview = (): Promise<void> => run(
    signal => port.prune({ days: count }, signal),
    selection => ({ status: 'previewed', days: count, selection }),
    { status: 'idle' },
  )
  const remove = (selection: StorageSelection, previewedDays: number): Promise<void> => run(
    signal => port.prune({ days: previewedDays, expected: selection.sessions }, signal),
    (result) => { onRemoved(); return { status: 'removed', removed: result.removed } },
    { status: 'idle' },
  )
  const working = phase.status === 'working'
  const previewed = phase.status === 'previewed' || phase.status === 'confirming' ? phase : undefined
  const failureKey = { failed: 'storageFailed', changed: 'storageChanged', ownerOnly: 'storageOwnerOnly' } as const
  return <>
    <Dialog soft title={t('storageDialogTitle')} description={t('storageDialogDescription')} size="md"
      closeLabel={t('storageClose')} onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{t('storageClose')}</Button>
        {previewed !== undefined && previewed.selection.sessions > 0 && <Button variant="danger-solid" disabled={working}
          onClick={() => { setPhase({ status: 'confirming', days: previewed.days, selection: previewed.selection }) }}>
          {t(previewed.selection.sessions === 1 ? 'storageRemoveOne' : 'storageRemove',
            { sessions: String(previewed.selection.sessions) })}
        </Button>}
      </>}>
      <div className={css.form}>
        <label className={css.field}>
          {t('storageDaysLabel')}
          <Input className={css.days as string} type="number" min={1} step={1} inputMode="numeric" value={days} data-autofocus
            onChange={(event) => { setDays(event.target.value); setPhase({ status: 'idle' }); setFailure(undefined) }} />
        </label>
        <div>
          <Button variant="secondary" size="sm" disabled={!valid || working} onClick={() => { void preview() }}>
            {t(working ? 'storagePreviewing' : 'storagePreview')}
          </Button>
        </div>
        {previewed !== undefined && <p className={css.result} role="status">
          {previewed.selection.sessions === 0
            ? t('storagePreviewNone', { days: String(previewed.days) })
            : t(previewed.selection.sessions === 1 ? 'storagePreviewResultOne' : 'storagePreviewResult', {
              sessions: String(previewed.selection.sessions), size: fileSizeText(previewed.selection.bytes), days: String(previewed.days),
            })}
        </p>}
        {phase.status === 'removed' && <p className={css.result} role="status">{t(phase.removed === 1 ? 'storageRemovedOne' : 'storageRemoved', { sessions: String(phase.removed) })}</p>}
        {failure !== undefined && <p className={css.error} role="alert">{t(failureKey[failure])}</p>}
      </div>
    </Dialog>
    {phase.status === 'confirming' && <ConfirmDialog
      soft
      title={t(phase.selection.sessions === 1 ? 'storageConfirmTitleOne' : 'storageConfirmTitle',
        { sessions: String(phase.selection.sessions) })}
      confirmLabel={t('storageConfirm')} cancelLabel={t('storageCancel')} closeLabel={t('storageClose')}
      onClose={() => { setPhase({ status: 'previewed', days: phase.days, selection: phase.selection }) }}
      onConfirm={() => { void remove(phase.selection, phase.days) }}>
      {t('storageConfirmBody', { size: fileSizeText(phase.selection.bytes) })}
    </ConfirmDialog>}
  </>
}
