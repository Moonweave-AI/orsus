/** Complete provider consent while the authorization link's attempt is displayed. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ErrorBar, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { FeedAccountFailureCode, FeedAccountResult } from '@moonweaveai/orsus-feed-collector/types'
import { webLink } from './FeedItems.tsx'
import css from './FeedPage.module.css'

const pollIntervalMs = 2000
type AuthorizationPoll = { timer?: ReturnType<typeof setTimeout> }

type AuthorizationLinkProps<T> = PropsLocale<'feed'> & {
  url: string
  qrImage?: string
  expiresAt: string
  finish: () => Promise<FeedAccountResult<T>>
  onConnected: (connection: T) => void
  onFailure: (code: FeedAccountFailureCode) => void
  onClose: () => void
}

/**
 * Show provider consent and check for completion until the attempt expires.
 * @param props - one authorization attempt and its settlement callbacks.
 * @returns A provider link or scan code with consent status.
 */
export function FeedAuthorizationLink<T>({
  url, qrImage, expiresAt, finish, onConnected, onFailure, onClose, t,
}: AuthorizationLinkProps<T>) {
  const [state, setState] = useState<'ready' | 'waiting' | 'retry'>('ready')
  const polling = useRef<AuthorizationPoll>()
  const stop = useCallback(() => {
    clearTimeout(polling.current?.timer)
    polling.current = undefined
  }, [])
  useEffect(() => stop, [stop])
  const href = webLink(url)
  const scanUrl = href
    && /^https:\/\/h5\.kugou\.com\/apps\/loginQRCode\/html\/index\.html\?appid=1005&qrcode=[A-Za-z0-9_-]{16,128}$/.test(href)
  const qr = scanUrl && qrImage && /^data:image\/gif;base64,[A-Za-z0-9+/]{1,16384}={0,2}$/.test(qrImage) ? qrImage : undefined

  function start() {
    if (polling.current) return
    const deadline = Date.parse(expiresAt)
    const poll: AuthorizationPoll = {}
    polling.current = poll
    setState('waiting')

    function schedule() {
      const remaining = deadline - Date.now()
      if (!Number.isFinite(remaining) || remaining <= 0) {
        stop()
        onFailure('expired')
        return
      }
      poll.timer = setTimeout(() => {
        if (Date.now() >= deadline) {
          stop()
          onFailure('expired')
          return
        }
        void finish().then(
          (result) => {
            if (polling.current !== poll) return
            if (!result.ok && result.code === 'pending') {
              schedule()
              return
            }
            stop()
            if (result.ok) onConnected(result.value)
            else onFailure(result.code)
          },
          () => {
            if (polling.current !== poll) return
            stop()
            setState('retry')
          },
        )
      }, Math.min(pollIntervalMs, remaining))
    }

    schedule()
  }

  return <div className={css.actions}>
    {qrImage !== undefined ? qr ? <div>
      <p>{t('authorizationScanKugou')}</p>
      <img className={css.authorizationQr} src={qr} alt={t('authorizationScanKugou')} onLoad={start} onError={() => { onFailure('protocol') }} />
    </div> : <ErrorBar>{t('accountProtocol')}</ErrorBar>
      : href ? <a href={href} target="_blank" rel="noreferrer" data-external-link onClick={start}>{t('authorize')}</a>
        : <ErrorBar>{t('accountProtocol')}</ErrorBar>}
    {state === 'waiting' && <p role="status">{t(qr ? 'authorizationWaitingKugou' : 'authorizationWaiting')}</p>}
    {state === 'retry' && <>
      <ErrorBar>{t('authorizationCheckFailed')}</ErrorBar>
      <Button size="sm" variant="secondary" onClick={start}>{t('retry')}</Button>
    </>}
    <Button size="sm" variant="ghost" onClick={() => { stop(); onClose() }}>{t('closeAuthorization')}</Button>
  </div>
}
