/** Owner-driven activation, discovery and authorization for bundled local WeChat collection. */
import { useEffect, useRef, useState } from 'react'
import { ErrorBar, Button, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { WechatSetupCandidateId, WechatSetupState, WechatSetupUnavailableReason } from '@moonweaveai/orsus-feed-collector/types'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { FeedKey } from './locales.ts'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  discover: (signal: AbortSignal) => Promise<WechatSetupState>
  enable: (signal: AbortSignal) => Promise<WechatSetupState>
  connect: (candidate: WechatSetupCandidateId, signal: AbortSignal) => Promise<WechatSetupState>
  onChanged: () => void
}

const failureCopy: Record<WechatSetupUnavailableReason | 'cancelled', FeedKey> = {
  'unsupported-host': 'wechatSetupUnsupported', 'native-runtime-missing': 'wechatSetupRuntimeMissing',
  'permission-required': 'wechatSetupPermission', 'no-local-account': 'wechatSetupNoAccount',
  'setup-failed': 'wechatSetupFailed', 'authorization-required': 'wechatSetupAuthorization',
  'provider-disabled': 'wechatSetupDisabled', 'restart-required': 'wechatSetupRestart',
  'profile-read-only': 'wechatSetupReadOnly', 'profile-conflict': 'wechatSetupConflict',
  'configured-not-connected': 'wechatSetupConfiguredNotConnected',
  'needs-supported-authorization': 'wechatSetupNeedsAuthorization', cancelled: 'wechatSetupCancelled',
}

/** Render local account selection without filesystem, key, helper or developer configuration fields.
 * @param props - Owner-only provider activation and fixed-location discovery operations.
 * @returns Explicit local authorization actions and truthful pending or unavailable status.
 */
export function WechatFeedConnect({ discover, enable, connect, onChanged, t }: Props) {
  const [ready, setReady] = useState<Extract<WechatSetupState, { status: 'ready' }>>()
  const [failure, setFailure] = useState<WechatSetupUnavailableReason | 'cancelled'>()
  const [selected, setSelected] = useState<WechatSetupCandidateId>()
  const [busy, setBusy] = useState(false)
  const request = useRef(false)
  const generation = useRef(0)
  const active = useRef<AbortController>()
  useEffect(() => () => { generation.current++; active.current?.abort() }, [])
  function recheckConnection() {
    setReady((previous) => {
      if (!previous) return previous
      const { connected: _connected, ...discovered } = previous
      return discovered
    })
    onChanged()
  }
  function run(operation: (signal: AbortSignal) => Promise<WechatSetupState>) {
    if (request.current) return
    request.current = true
    const current = ++generation.current
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setFailure(undefined)
    void Promise.resolve().then(() => operation(controller.signal)).then((value) => {
      if (current !== generation.current) return
      if (value.status === 'unavailable') {
        setFailure(value.reason)
        if (value.reason === 'configured-not-connected' || value.reason === 'setup-failed') recheckConnection()
        return
      }
      setReady(value)
      setSelected(previous => value.candidates.some(candidate => candidate.id === previous) ? previous
        : value.connected ?? value.candidates[0]?.id)
      if (value.connected) onChanged()
    }, () => { if (current === generation.current) { setFailure('setup-failed'); recheckConnection() } })
      .finally(() => {
        if (current === generation.current) { request.current = false; active.current = undefined; setBusy(false) }
      })
  }
  const connected = ready?.candidates.find(candidate => candidate.id === ready.connected)
  return <div>
    <p>{t('wechatSetupHelp')}</p>
    {connected && <p role="status">{t(failure ? 'wechatSetupPrevious' : 'wechatSetupConnected')} {connected.label}</p>}
    <div className={css.actions}>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => { run(discover) }}>{t('wechatSetupDiscover')}</Button>
      {failure === 'provider-disabled' && <Button size="sm" disabled={busy} variant="secondary" onClick={() => { run(enable) }}>
        {t('wechatSetupEnable')}
      </Button>}
    </div>
    {ready && ready.candidates.length > 0 && <div className={css.form}>
      <div className={css.field}>{t('wechatSetupAccount')}
        <kit.SelectMenu ariaLabel={t('wechatSetupAccount')} value={selected} disabled={busy}
          options={ready.candidates.map(candidate => ({ id: candidate.id, label: candidate.label }))}
          onChange={(next) => { setSelected(ready.candidates.find(value => value.id === next)?.id) }} />
      </div>
      <Button size="sm" disabled={busy || !selected || failure === 'cancelled'} variant="secondary" onClick={() => {
        if (selected) run(signal => connect(selected, signal))
      }}>{t('wechatSetupAuthorize')}</Button>
    </div>}
    {busy && <div className={css.actions}>
      <p role="status">{t('wechatSetupPending')}</p>
      <Button size="sm" variant="ghost" onClick={() => {
        generation.current++; active.current?.abort(); active.current = undefined; request.current = false
        setBusy(false); setFailure('cancelled'); recheckConnection()
      }}>{t('closeAuthorization')}</Button>
    </div>}
    {failure && <ErrorBar>{t(failureCopy[failure])}</ErrorBar>}
  </div>
}
