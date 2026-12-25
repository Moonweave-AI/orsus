/** Browser signals are submitted only after the owner explicitly requests an SMS from the active attempt. */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { BeRealNativeAuthorizationState } from '@moonweaveai/orsus-feed-collector/types'

interface Props extends PropsLocale<'feed'> {
  state: BeRealNativeAuthorizationState
  sdkKey: string
  disabled: boolean
  onVerified: (validation: string) => void
  onFailure: () => void
}

const ORIGIN = 'orsus-app://bereal-widget'

function ActiveChallenge({ state, sdkKey, disabled, onVerified, onFailure, t }: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const accepted = useRef(false)
  const submitted = useRef(false)
  const validation = useRef<string>()
  const callbacks = useRef({ onVerified, onFailure })
  callbacks.current = { onVerified, onFailure }
  const [ready, setReady] = useState(false)
  const [active, setActive] = useState(true)
  const [sending, setSending] = useState(false)
  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      const child = frame.current?.contentWindow
      if (!child || event.origin !== ORIGIN || event.source !== child || accepted.current) return
      const value = event.data
      if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'bereal-prelude'
        || !('state' in value) || value.state !== state || !('kind' in value)) return
      if (value.kind === 'ready') {
        child.postMessage({ type: 'bereal-prelude-config', state, sdkKey }, ORIGIN)
      } else if (value.kind === 'signals' && 'validation' in value && typeof value.validation === 'string'
        && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value.validation)) {
        accepted.current = true
        validation.current = value.validation
        setActive(false)
        setReady(true)
      } else if (value.kind === 'failed') {
        accepted.current = true
        setActive(false)
        callbacks.current.onFailure()
      }
    }
    window.addEventListener('message', receive)
    return () => { window.removeEventListener('message', receive) }
  }, [state, sdkKey])
  if (location.protocol !== 'orsus-app:' || location.hostname !== 'app') return <p role="alert">{t('beRealWidgetUnavailable')}</p>
  return <div>
    {active && <iframe ref={frame} hidden sandbox="allow-scripts allow-same-origin" title={t('beRealWidget')}
      src={`${ORIGIN}/challenge?state=${encodeURIComponent(state)}`} onError={() => { accepted.current = true; setActive(false); callbacks.current.onFailure() }} />}
    {(ready || active) && <p role="status">{t(ready ? 'beRealSignalsReady' : 'beRealPreparing')}</p>}
    {ready && <Button size="sm" variant="secondary" disabled={disabled || sending} onClick={() => {
      if (!validation.current || submitted.current) return
      submitted.current = true
      setSending(true)
      callbacks.current.onVerified(validation.current)
    }}>{t('maimaiSendCode')}</Button>}
  </div>
}

/** Keep SDK workers in an owned separate-origin document; unmounting removes the document and its workers.
 * @param props - Fixed consumer SDK key, opaque attempt and callbacks; no phone, SMS code or grant enters the frame.
 * @returns Device-signal preparation and a separate owner gesture to request SMS; SDK success alone never connects an account.
 */
export function BeRealPreludeChallenge(props: Props) {
  return <ActiveChallenge key={`${props.state}:${props.sdkKey}`} {...props} />
}
