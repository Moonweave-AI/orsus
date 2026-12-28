/** Managed QQ provider controls. Credentials are write-only and never enter the settings draft. */
import { useState } from 'react'
import { Button, SettingsSecretField, SettingsValueField, Switch } from '@moonweaveai/orsus-client-ui-primitives'
import type { QQHealth, NativeMessageEpoch } from '@moonweaveai/orsus-experimental-messages/capture-types'
import { invalidQQ, newQQ, qqFields, type QQDraft } from './qq-form.ts'
import type { Key } from './locales.ts'

/** Fixed management actions offered by the Host, with no QQ send operation. */
export interface QQActions {
  /** Prepare or control the configured provider, without accepting URLs or command lines. */
  run: (account: string, epoch: NativeMessageEpoch, action: 'prepare' | 'start' | 'stop' | 'login') => Promise<void>
  /** Prepare the configured local copy and return its launch settings for staging. */
  prepareLocal?: (account: string, epoch: NativeMessageEpoch) => Promise<Record<string, string | number>>
  /** Store a masked authorization input through native OS credentials. */
  authorize: (account: string, epoch: NativeMessageEpoch, secret: string) => Promise<void>
}
/**
 * Render provider configuration and login without embedding the upstream administration WebUI.
 * @param props - staged configuration, accepted health, and owned management actions.
 * @returns localized provider fields, status, and ephemeral login QR.
 */
export function QQSection(props: {
  epoch: NativeMessageEpoch | undefined
  value: QQDraft | undefined
  accepted?: QQDraft | undefined
  accounts: readonly string[]
  disabled: boolean
  ready: boolean
  health: QQHealth | undefined
  edit: (value: QQDraft) => void
  actions: QQActions
  t: (key: Key) => string
}) {
  const { value, t } = props
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [stored, setStored] = useState(false)
  const run = async (action: 'prepare' | 'start' | 'stop' | 'authorize') => {
    if (busy || !props.ready || value === undefined || props.epoch === undefined) return
    setBusy(true); setFailed(false); setStored(false)
    try {
      if (action === 'authorize') { await props.actions.authorize(value.account, props.epoch, secret); setStored(true) }
      else await props.actions.run(value.account, props.epoch, action)
    } catch { setFailed(true) }
    finally { setSecret(''); setBusy(false) }
  }
  return <section aria-label={t('qqTitle')}>
    <h3>{t('qqTitle')}</h3>
    <p>{t('qqHint')}</p>
    {value === undefined ? <Button size="sm" variant="outline" disabled={props.disabled} onClick={() => { props.edit(newQQ()) }}>{t('qqAdd')}</Button> : <>
      <p>{t('qqEnabled')} <Switch label={t('qqEnabled')} checked={value.enabled} disabled={props.disabled || busy} onChange={(enabled) => { props.edit({ ...value, enabled }) }} /></p>
      {qqFields.map(field => <SettingsValueField key={field} id={`messages-qq-${field}`} label={t(`qq.${field}`)} text={value[field]} overridden={props.accepted !== undefined && value[field] !== props.accepted[field]} invalid={invalidQQ(value, props.accounts).includes(field)} overriddenLabel={t('overridden')} resetLabel={t('reset')} invalidLabel={t('sourceInvalid')} disabled={props.disabled || busy} onEdit={(text) => { props.edit({ ...value, [field]: text }) }} onReset={() => { if (props.accepted !== undefined) props.edit({ ...value, [field]: props.accepted[field] }) }} />)}
      {props.health === undefined ? null : <p role="status">{t(`qqState.${props.health.state}`)} {t(props.health.online ? 'qqOnline' : 'qqOffline')} {props.health.authorization === undefined ? '' : t(`qqAuth.${props.health.authorization}`)}</p>}
      {props.health?.qrPngBase64 === undefined ? null : <img src={`data:image/png;base64,${props.health.qrPngBase64}`} alt={t('qqQr')} width={192} height={192} />}
      <p><a data-external-link href="https://auth.luckylillia.com" target="_blank" rel="noopener noreferrer">{t('qqAuthLink')}</a></p>
      <SettingsSecretField id="messages-qq-authorization" label={t('qqToken')} hint={t('qqTokenHint')} text={secret} disabled={!props.ready || busy || props.disabled} configured={stored} stateLabel={t(stored ? 'qqTokenStored' : 'qqTokenWriteOnly')} onEdit={setSecret} />
      <Button size="sm" variant="outline" disabled={!props.ready || props.disabled || busy || !secret.trim()} onClick={() => { void run('authorize') }}>{t('qqAuthorize')}</Button>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--dsw-space-2)' }}>
        {(['prepare', 'start', 'stop'] as const).map(action => <Button key={action} size="sm" variant="outline" disabled={!props.ready || props.disabled || busy} onClick={() => { void run(action) }}>{t(`qqAction.${action}`)}</Button>)}
      </div>
      {busy ? <p role="status">{t('qqBusy')}</p> : null}
      {failed ? <p role="status">{t('qqFailed')}</p> : null}
      {stored ? <p role="status">{t('qqTokenStored')}</p> : null}
    </>}
  </section>
}
