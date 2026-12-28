/** Account-scoped archive and deletion controls; only explicit acknowledgement admits deletion. */
import { useState } from 'react'
import { Button, RiskConfirmation } from '@moonweaveai/orsus-client-ui-primitives'
import type { NativeMessageEpoch } from '@moonweaveai/orsus-experimental-messages/capture-types'
import type { Key } from './locales.ts'
/** Account management actions provided by the browser registration owner. */
export interface DataActions {
  /** Import an explicitly chosen version-one text archive into a paused account. */
  import: (account: string, epoch: NativeMessageEpoch, file: File) => Promise<void>
  /** Download a complete authorized JSONL snapshot, or reject without creating a download. */
  export: (account: string, epoch: NativeMessageEpoch) => Promise<void>
  /** Delete authorized local records after acknowledgement; native capture guards are authoritative. */
  delete: (account: string, epoch: NativeMessageEpoch) => Promise<void>
}
/**
 * Render one account's explicit data actions with persistent operation feedback.
 * @param props - account, accepted source state, localized copy, and owned actions.
 * @returns export and confirmed deletion controls.
 */
export function AccountData(props: {
  account: string
  epoch: NativeMessageEpoch | undefined
  ready: boolean
  paused: boolean
  writable: boolean
  actions: DataActions
  t: (key: Key) => string
}) {
  const { t } = props
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [result, setResult] = useState<'exported' | 'deleted' | 'imported' | 'failed'>()
  const run = async (action: 'export' | 'delete') => {
    if (props.epoch === undefined || busy || !props.ready || (action === 'delete' && (!props.paused || !props.writable || !acknowledged))) return
    setBusy(true); setResult(undefined)
    try { await props.actions[action](props.account, props.epoch); setResult(action === 'export' ? 'exported' : 'deleted'); setConfirm(false); setAcknowledged(false) }
    catch { setResult('failed') }
    finally { setBusy(false) }
  }
  const importFile = async (file: File) => {
    if (props.epoch === undefined || busy || !props.ready || !props.paused || !props.writable) return
    setBusy(true); setResult(undefined)
    try { await props.actions.import(props.account, props.epoch, file); setResult('imported') }
    catch { setResult('failed') }
    finally { setBusy(false) }
  }
  return <section aria-label={`${t('dataAccount')} ${props.account}`}>
    <h4>{props.account}</h4>
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--dsw-space-2)' }}>
      <Button size="sm" variant="outline" disabled={!props.ready || busy} onClick={() => { void run('export') }}>{t('dataExport')}</Button>
      <Button size="sm" variant="outline" disabled={!props.ready || !props.paused || !props.writable || busy} onClick={() => { setAcknowledged(false); setConfirm(true) }}>{t('dataDelete')}</Button>
    </div>
    <label style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--dsw-space-2)', minWidth: 0 }}>{t('dataImport')}<input type="file" style={{ maxWidth: '100%', minWidth: 0 }} accept=".jsonl,application/x-ndjson" aria-label={t('dataImport')} disabled={!props.ready || !props.paused || !props.writable || busy} onChange={(event) => {
      const file = event.currentTarget.files?.[0]
      if (file !== undefined) void importFile(file)
      event.currentTarget.value = ''
    }} /></label>
    <p>{t('dataImportDescription')}</p>
    {!props.paused ? <p>{t('dataPauseFirst')}</p> : null}
    {busy ? <p role="status">{t('dataBusy')}</p> : null}
    {result === undefined ? null : <p role="status">{t(`dataResult.${result}`)}</p>}
    <RiskConfirmation open={confirm} title={`${t('dataDelete')} ${props.account}`} description={t('dataDeleteDescription')} acknowledgeLabel={t('dataAcknowledge')} cancelLabel={t('dataCancel')} closeLabel={t('dataCancel')} confirmLabel={t('dataConfirmDelete')} acknowledged={acknowledged} disabled={busy || !props.ready || !props.paused || !props.writable} onAcknowledgedChange={setAcknowledged} onCancel={() => { if (!busy) { setConfirm(false); setAcknowledged(false) } }} onConfirm={() => { void run('delete') }} />
  </section>
}
