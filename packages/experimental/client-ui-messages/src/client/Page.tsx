/** Revision-fenced message configuration page, shared by Web and Desktop. */
import { useState } from 'react'
import type {} from '@moonweaveai/orsus-client-ui-plugin-manager/client'
import { SettingsForm, SettingsValueField, Switch, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { CaptureSnapshot, NativeMessageEpoch } from '@moonweaveai/orsus-experimental-messages/capture-types'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { invalidSource, newSource, sourceFields, type SourceDraft } from './source-form.ts'
import { edits, fields, invalidFields, invalidPreparation, preparationFields, readDraft, type Draft, type Field } from './form.ts'
import { newQQ } from './qq-form.ts'
import { QQSection, type QQActions } from './QQSection.tsx'
import { AccountData, type DataActions } from './DataSection.tsx'

/** Shares supplied by the Plugins page and the locale registry. */
export interface CaptureView {
  readonly snapshot: CaptureSnapshot | null
  readonly connected: boolean
}
/** Host observation and management actions supplied by the registration owner. */
export interface CaptureInjected {
  hooks: { capture: HostObservable<CaptureView> }
  sync: (source: string, epoch: NativeMessageEpoch, action?: 'cancel') => Promise<void>
  authorizeCredentials: (home: string, sha256: string) => Promise<void>
  authorizeSource: (source: string, epoch: NativeMessageEpoch) => Promise<void>
  qq: QQActions
  data: DataActions
}
/** Shares and injected source health supplied by the Plugins page. */
export type PageProps = PropsRuntime<'plugins.row.config'> & PropsLocale<'settings.messages'> & InjectFace<CaptureInjected>

/**
 * Renders staged configuration; only Save writes, using the revision where editing began.
 * @param props - accepted configuration and localized copy.
 * @returns shared settings controls or the summary requested by the Plugins page.
 */
export function Page(props: PageProps) {
  const { form, t } = props
  const health = props.useCapture(value => value)
  const epoch = health.snapshot?.epoch
  const bundledDigest = health.snapshot?.bundledNativeSha256
  const bundledNative = bundledDigest !== undefined
  const [syncing, setSyncing] = useState<string>()
  const [syncError, setSyncError] = useState<string>()
  const [draft, setDraft] = useState<{ value: Draft; revision: number | undefined }>()
  const [authorizing, setAuthorizing] = useState(false)
  const [authorizationFailed, setAuthorizationFailed] = useState(false)
  const [sourceAuthorizationFailed, setSourceAuthorizationFailed] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  if (props.view === 'summary') return t('description')
  const accepted = readDraft(form?.state.value)
  const value = draft?.value ?? accepted
  const invalid = invalidFields(value, bundledNative)
  const writable = form?.state.writable === true
  const edit = (field: Field, text: string) => {
    setFailed(false)
    setDraft(previous => ({
      value: { ...(previous?.value ?? accepted), [field]: text },
      revision: previous === undefined ? form?.state.revision : previous.revision,
    }))
  }
  const editSources = (sources: readonly SourceDraft[]) => {
    setFailed(false)
    setDraft(previous => ({
      value: { ...(previous?.value ?? accepted), sources },
      revision: previous === undefined ? form?.state.revision : previous.revision,
    }))
  }
  const accounts = value.accountIds.split(',').map(id => id.trim()).filter(Boolean)
  const synchronize = async (source: string, cancel: boolean) => {
    if (syncing !== undefined || epoch === undefined) return
    setSyncing(source); setSyncError(undefined)
    try { if (cancel) await props.sync(source, epoch, 'cancel'); else await props.sync(source, epoch) }
    catch { setSyncError(source) }
    finally { setSyncing(undefined) }
  }
  const save = async () => {
    if (form === undefined || draft === undefined || invalid.length || !writable || saving) return
    setSaving(true)
    setFailed(false)
    try {
      if (await form.mutate(edits(draft.value, bundledNative), draft.revision)) setDraft(undefined)
      else setFailed(true)
    } catch { setFailed(true) }
    finally { setSaving(false) }
  }
  return <SettingsForm compact labels={{ unavailableTitle: t('unavailableTitle'), unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }} state={{ available: form?.state.status === 'ready', writable, dirty: draft !== undefined && writable, invalid: invalid.length > 0, saving, failed }} onSave={() => { void save() }} onDiscard={() => { setDraft(undefined) }}>
    <p role="status">{t('captureUnavailable')}</p>
    <p>{t('runtimeEnabled')} <Switch label={t('runtimeEnabled')} checked={value.runtimeEnabled === 'true'} disabled={!writable || saving} onChange={(enabled) => { edit('runtimeEnabled', String(enabled)) }} /></p>
    {fields.filter(field => field !== 'runtimeEnabled').map(field => <SettingsValueField key={field} id={`messages-${field}`} label={t(field)} {...(field === 'accountIds' || field === 'conversationIds' ? { hint: t('scopeHint') } : {})} text={value[field]} overridden={draft !== undefined && value[field] !== accepted[field]} invalid={invalid.includes(field)} overriddenLabel={t('overridden')} resetLabel={t('reset')} invalidLabel={t('invalid')} disabled={!writable || saving} numeric={field === 'timeoutMs' || field === 'maxInflight' || field === 'stopTimeoutMs' || field === 'supervisorCheckMs' || field === 'supervisorRetryMs'} onEdit={(text) => { edit(field, text) }} onReset={() => { edit(field, accepted[field]) }} />)}
    {bundledNative ? <p>{t('bundledNativeHint')}</p> : null}
    <p>{t('credentialHint')}</p>
    <Button size="sm" variant="outline" disabled={!writable || saving || authorizing || draft !== undefined || invalid.length > 0}
      onClick={() => {
        setAuthorizing(true); setAuthorizationFailed(false)
        void props.authorizeCredentials(value.home, value.sha256.trim() || bundledDigest || '')
          .catch(() => { setAuthorizationFailed(true) }).finally(() => { setAuthorizing(false) })
      }}>{t(authorizing ? 'credentialBusy' : 'credentialAuthorize')}</Button>
    {authorizationFailed ? <p role="status">{t('credentialFailed')}</p> : null}
    <h3>{t('sources')}</h3>
    {!health.connected || health.snapshot?.runtime === 'unavailable' ? <p role="status">{t('statusUnavailable')}</p> : null}
    {health.snapshot?.runtime === 'disabled' ? <p role="status">{t('runtimeDisabled')}</p> : null}
    <p>{t('sourceHint')}</p>
    {value.sources.map((source, index) => <section key={source.key} aria-label={`${t('sourceTitle')} ${source.id}`}>
      {health.snapshot?.sources.filter(status => status.id === source.id).map(status => <div key={status.id} role="status">
        <p>{t(`state.${status.state}`)}</p>
        {status.lastSuccessMs === null ? null : <p>{t('lastSuccess')} {new Date(Number(status.lastSuccessMs)).toLocaleString(t('localeTag'))}</p>}
        {status.observations === null ? null : <p>{t('observations')} {status.observations}</p>}
        {status.error === null ? null : <p>{t(status.error === 'source_access_denied' ? 'sourceAccessDenied' : 'sourceReadFailed')}</p>}
      </div>)}
      <p>{t('sourceEnabled')} <Switch label={t('sourceEnabled')} checked={source.enabled} disabled={!writable || saving} onChange={(enabled) => { editSources(value.sources.map((row, rowIndex) => rowIndex === index ? { ...row, enabled } : row)) }} /></p>
      <Button size="sm" variant="outline" disabled={!writable || saving || authorizing || source.enabled || epoch === undefined || draft !== undefined}
        onClick={() => {
          if (epoch === undefined) return
          setAuthorizing(true); setSourceAuthorizationFailed(undefined)
          void props.authorizeSource(source.id, epoch)
            .catch(() => { setSourceAuthorizationFailed(source.id) }).finally(() => { setAuthorizing(false) })
        }}>{t('sourceReauthorize')}</Button>
      {sourceAuthorizationFailed === source.id ? <p role="status">{t('sourceAuthorizationFailed')}</p> : null}
      {sourceFields.map(field => <SettingsValueField key={field} id={`messages-${source.key}-${field}`} label={t(`source.${field}`)} text={source[field]} overridden={draft !== undefined && accepted.sources.some(row => row.key === source.key && row[field] !== source[field])} invalid={invalidSource(source, value.sources, accounts, bundledNative).includes(field)} overriddenLabel={t('overridden')} resetLabel={t('reset')} invalidLabel={t('sourceInvalid')} disabled={!writable || saving} onEdit={(text) => { editSources(value.sources.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: text } : row)) }} onReset={() => { const original = accepted.sources.find(row => row.key === source.key); if (original !== undefined) editSources(value.sources.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: original[field] } : row)) }} />)}
      <Button size="sm" variant="outline" disabled={!writable || saving || epoch === undefined || !health.connected || health.snapshot?.runtime !== 'ready' || syncing !== undefined || draft !== undefined} onClick={() => { void synchronize(source.id, health.snapshot?.sources.some(status => status.id === source.id && status.syncPending === true) === true) }}>{t(health.snapshot?.sources.some(status => status.id === source.id && status.syncPending === true) === true ? 'cancelSync' : 'syncHistory')}</Button>
      {syncError === source.id ? <p role="status">{t('syncFailed')}</p> : null}
      <Button size="sm" variant="outline" disabled={!writable || saving} onClick={() => { editSources(value.sources.filter((_, rowIndex) => rowIndex !== index)) }}>{t('removeSource')}</Button>
    </section>)}
    <Button size="sm" variant="outline" disabled={!writable || saving || value.sources.length >= 16} onClick={() => { editSources([...value.sources, newSource(value.sources)]) }}>{t('addSource')}</Button>
    {value.bridge === undefined ? null : <section aria-label={t('localQQ')}>
      <h3>{t('localQQ')}</h3>
      <p>{t('localQQHint')}</p>
      {preparationFields.map((field) => {
        const bridge = value.bridge
        if (bridge === undefined) return null
        const saved = accepted.bridge?.preparation[field] ?? ''
        const editPreparation = (text: string) => { setDraft(previous => ({
          value: { ...(previous?.value ?? accepted), bridge: { ...bridge, preparationEdited: true,
            preparation: { ...bridge.preparation, [field]: text } } },
          revision: previous === undefined ? form?.state.revision : previous.revision,
        })) }
        return <SettingsValueField key={field} id={`messages-qq-preparation-${field}`} label={t(`qqPreparation.${field}`)}
          text={bridge.preparation[field]} overridden={bridge.preparation[field] !== saved}
          invalid={bridge.preparationEdited === true && invalidPreparation(bridge.preparation).includes(field)}
          overriddenLabel={t('overridden')} resetLabel={t('reset')} invalidLabel={t('invalid')}
          disabled={!writable || saving || bridge.enabled || syncing !== undefined}
          numeric={field === 'timeoutMs' || field === 'stopTimeoutMs'}
          onEdit={editPreparation} onReset={() => { editPreparation(saved) }} />
      })}
      {value.bridge.canPrepare && props.qq.prepareLocal !== undefined ? <Button size="sm" variant="outline"
        disabled={!writable || saving || value.bridge.enabled || epoch === undefined || draft !== undefined || syncing !== undefined}
        onClick={() => {
          const bridge = value.bridge
          if (epoch === undefined || bridge === undefined || props.qq.prepareLocal === undefined) return
          setSyncing('qq-local'); setSyncError(undefined)
          void props.qq.prepareLocal(bridge.account, epoch).then((preparedLaunch) => {
            setDraft(previous => ({
              value: { ...(previous?.value ?? accepted), bridge: { ...(previous?.value.bridge ?? bridge), preparedLaunch } },
              revision: previous === undefined ? form?.state.revision : previous.revision,
            }))
          }).catch(() => { setSyncError('qq-prepare') }).finally(() => { setSyncing(undefined) })
        }}>{t('localQQPrepare')}</Button> : null}
      {syncError === 'qq-prepare' ? <p role="status">{t('localQQPrepareFailed')}</p> : null}
      <Switch label={t('localQQ')} checked={value.bridge.enabled} disabled={!writable || saving} onChange={(enabled) => {
        const bridge = value.bridge
        if (bridge === undefined) return
        setDraft(previous => ({ value: { ...(previous?.value ?? accepted), bridge: { ...bridge, enabled },
          qq: enabled && value.qq !== undefined ? { ...value.qq, enabled: false } : value.qq },
        revision: previous === undefined ? form?.state.revision : previous.revision }))
      }} />
      <Button size="sm" variant="outline" disabled={!writable || saving || !value.bridge.enabled || epoch === undefined || draft !== undefined || syncing !== undefined}
        onClick={() => { void synchronize('qq-local', false) }}>{t('syncHistory')}</Button>
      <Button size="sm" variant="outline" disabled={!writable || saving || !value.bridge.enabled || epoch === undefined || draft !== undefined || syncing !== undefined}
        onClick={() => {
          if (epoch === undefined || value.bridge === undefined) return
          setSyncing('qq-local'); setSyncError(undefined)
          void props.qq.run(value.bridge.account, epoch, 'login').catch(() => { setSyncError('qq-local') }).finally(() => { setSyncing(undefined) })
        }}>{t('localQQLogin')}</Button>
      {syncError === 'qq-local'  ? <p role="status">{t('syncFailed')}</p> : null}
      {health.snapshot?.sources.filter(source => source.id === 'qq-local').map(source => <p key={source.id} role="status">
        {t(`state.${source.state}`)} {t('observations')} {source.observations}
        {source.error === null ? '' : t('sourceReadFailed')}
        {source.mediaDownloads === undefined ? null : <span> {t('localQQDownloads')}{' '}
          {t('localQQSubmitted')} {source.mediaDownloads.submitted}{' · '}
          {t('localQQPending')} {source.mediaDownloads.pending}{' · '}
          {t('localQQCallbackWithPath')} {source.mediaDownloads.callbackWithPath}{' · '}
          {t('localQQCallbackWithoutPath')} {source.mediaDownloads.callbackWithoutPath}{' · '}
          {t('localQQRejected')} {source.mediaDownloads.rejected}{' · '}
          {t('localQQExpired')} {source.mediaDownloads.expired}
        </span>}
      </p>)}
    </section>}
    {value.bridge === undefined ? <QQSection epoch={epoch} value={value.qq} accepted={accepted.qq ?? (draft !== undefined ? newQQ() : undefined)} accounts={accounts} disabled={!writable || saving} ready={epoch !== undefined && health.connected && health.snapshot?.runtime === 'ready' && draft === undefined} health={health.snapshot?.qq} actions={props.qq} t={t} edit={(qq) => {
      setFailed(false)
      setDraft(previous => ({
        value: { ...(previous?.value ?? accepted), qq },
        revision: previous === undefined ? form?.state.revision : previous.revision,
      }))
    }} /> : null}
    <h3>{t('dataTitle')}</h3>
    {accounts.map(account => <AccountData epoch={epoch} key={account} account={account} ready={epoch !== undefined && health.connected && health.snapshot?.runtime === 'ready' && draft === undefined} writable={writable} paused={!(value.bridge?.account === account && value.bridge.enabled) && !value.sources.some(source => source.accountId === account && source.enabled) && !(value.qq?.account === account && (value.qq.enabled || health.snapshot?.qq?.state === 'running'))} actions={props.data} t={t} />)}
  </SettingsForm>
}
