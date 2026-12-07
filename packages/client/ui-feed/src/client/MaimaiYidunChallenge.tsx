/** Isolate the official Yidun widget and accept verification only from the active attempt's iframe. */
import { useEffect, useRef } from 'react'
import type { PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type { MaimaiNativeAuthorizationState } from '@moonweaveai/cantilune-feed-collector/types'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  state: MaimaiNativeAuthorizationState
  captchaId: string
  onVerified: (validation: string) => void
  onFailure: () => void
}

function widgetDocument(state: MaimaiNativeAuthorizationState, captchaId: string): string {
  const args = JSON.stringify({ state, captchaId }).replaceAll('<', '\\u003c')
  const markup = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="captcha"></div><script>
const request = ${args};
const report = (kind, validation) => parent.postMessage({ type: 'maimai-yidun', state: request.state, kind, validation }, '*');
const script = document.createElement('script');
script.src = 'https://cstaticdun.126.net/load.min.js';
script.onerror = () => report('failed');
script.onload = () => {
  if (typeof window.initNECaptcha !== 'function') return report('failed');
  window.initNECaptcha({ captchaId: request.captchaId, element: '#captcha', mode: 'embed', apiVersion: 2,
    protocol: 'https', runEnv: 10, width: '100%', defaultFallback: false,
    onVerify: (error, result) => {
      if (error || result?.isFallback || typeof result?.validate !== 'string' || !result.validate) return report('failed');
      report('verified', result.validate);
    }
  }, () => {}, () => report('failed'));
};
document.head.appendChild(script);
</script></body></html>`
  return markup
}

/** Render the official interactive verification widget in an opaque-origin sandbox.
 * @param props - Provider captcha identifier and active attempt callbacks. No phone or grant enters the frame.
 * @returns Sandboxed widget whose successful callback is submitted to the provider for verification.
 */
export function MaimaiYidunChallenge({ state, captchaId, onVerified, onFailure, t }: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const completed = useRef(false)
  useEffect(() => { completed.current = false }, [state, captchaId])
  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      if (event.source !== frame.current?.contentWindow || completed.current) return
      const value = event.data
      if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'maimai-yidun'
        || !('state' in value) || value.state !== state || !('kind' in value)) return
      if (value.kind === 'verified' && 'validation' in value && typeof value.validation === 'string'
        && value.validation.length > 0 && value.validation.length <= 16_384) {
        completed.current = true
        onVerified(value.validation)
      } else if (value.kind === 'failed') onFailure()
    }
    window.addEventListener('message', receive)
    return () => { window.removeEventListener('message', receive) }
  }, [state, onVerified, onFailure])
  return <iframe ref={frame} sandbox="allow-scripts" className={css.nativeVerification} title={t('maimaiWidget')}
    srcDoc={widgetDocument(state, captchaId)} />
}
