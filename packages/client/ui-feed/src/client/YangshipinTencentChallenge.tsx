/** The publisher's Tencent SDK runs interactively without a fabricated publisher origin or native bridge. */
import { useEffect, useRef } from 'react'
import type { PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type { YangshipinNativeAuthorizationState, YangshipinNativeChallengeAnswer } from '@moonweaveai/cantilune-feed-collector/types'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  state: YangshipinNativeAuthorizationState
  onVerified: (answer: YangshipinNativeChallengeAnswer) => void
  onFailure: () => void
}

/** Accept one active-frame result; the native issuer must still validate it before requesting SMS.
 * @param props - Opaque local attempt and callback-only verification controls.
 * @returns An isolated official SDK frame with no phone, OTP or credential access, or an unavailable notice outside Desktop.
 */
export function YangshipinTencentChallenge({ state, onVerified, onFailure, t }: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const accepted = useRef(false)
  useEffect(() => { accepted.current = false }, [state])
  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      if (event.origin !== 'cantilune-app://yangshipin-widget' || event.source !== frame.current?.contentWindow || accepted.current) return
      const value = event.data
      if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'yangshipin-tencent'
        || !('state' in value) || value.state !== state || !('kind' in value)) return
      if (value.kind === 'failed') { accepted.current = true; onFailure(); return }
      if (value.kind !== 'verified' || !('ticket' in value) || typeof value.ticket !== 'string' || !value.ticket
        || value.ticket.length > 16_384 || value.ticket.startsWith('trerror_')
        || !('randStr' in value) || typeof value.randStr !== 'string' || !value.randStr || value.randStr.length > 4096) return
      accepted.current = true
      onVerified({ kind: 'tencent', ticket: value.ticket, randStr: value.randStr })
    }
    window.addEventListener('message', receive)
    return () => { window.removeEventListener('message', receive) }
  }, [state, onVerified, onFailure])
  if (location.protocol !== 'cantilune-app:' || location.hostname !== 'app') {
    return <p role="alert">{t('desktopOnly')}</p>
  }
  return <iframe ref={frame} title={t('yangshipinWidget')} sandbox="allow-scripts allow-same-origin"
    className={`${css.nativeVerification} ${css.yangshipinVerification}`}
    src={`cantilune-app://yangshipin-widget/challenge?state=${encodeURIComponent(state)}`} onError={onFailure} />
}
