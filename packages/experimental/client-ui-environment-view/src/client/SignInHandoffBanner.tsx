/**
 * Calm BT-2 sign-in handoff banner (`"Sign in — Orsus paused"`) with `"Hand back"` button
 * and `ResizeObserver` dock-rect synchronization for the reparented Electron `WebContentsView`.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/SignInHandoffBanner
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Lock } from 'lucide-react'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { BrowserSignInKind, DeskSignInState, DockBoundsRect } from '../types.ts'
import type { EnvironmentViewKey } from './locales.ts'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'
import css from './environment-view.module.css'

/** Props of {@link SignInHandoffBanner}. */
export interface SignInHandoffBannerProps {
  /** Active BT-2 sign-in handoff state. */
  readonly signIn: DeskSignInState
  /** Whether hand-back is currently in flight. */
  readonly busy: boolean
  /** Calls Host `browserTabSignIn('handback')` to detach offscreen, unlock CDP, and resume the agent. */
  readonly onHandBack: () => Promise<void>
  /** Optional callback forwarding live dock rect bounds whenever the reparented viewport resizes. */
  readonly onDockBoundsChange?: ((bounds: DockBoundsRect) => void) | undefined
  /** Localized translator bound to the `environmentView` namespace. */
  readonly t: EnvironmentTranslate
}

function signInKindKey(kind: BrowserSignInKind | undefined): EnvironmentViewKey | undefined {
  switch (kind) {
    case 'password': return 'signIn.bannerKind.password'
    case 'otp': return 'signIn.bannerKind.otp'
    case 'webauthn': return 'signIn.bannerKind.webauthn'
    case 'sso': return 'signIn.bannerKind.sso'
    default: return undefined
  }
}

/**
 * Render the calm `"Sign in — Orsus paused"` banner and dock reparent host region during BT-2 handoff.
 * @param props - Active sign-in state, busy flag, hand-back callback, bounds reporter, and translator.
 * @returns Banner and reparented viewport placeholder when `signIn.active === true`, else `null`.
 */
export function SignInHandoffBanner(props: SignInHandoffBannerProps): ReactNode {
  const { signIn, busy, onHandBack, onDockBoundsChange, t } = props
  const [elapsedSec, setElapsedSec] = useState(0)
  const hostRectRef = useRef<HTMLDivElement>(null)
  const boundsRef = useRef(onDockBoundsChange)
  boundsRef.current = onDockBoundsChange

  useEffect(() => {
    if (!signIn.active || signIn.startedAt === undefined) {
      setElapsedSec(0)
      return undefined
    }
    const startedAt = signIn.startedAt
    const tick = (): void => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => { clearInterval(timer) }
  }, [signIn.active, signIn.startedAt])

  useEffect(() => {
    if (!signIn.active) return undefined
    const node = hostRectRef.current
    if (node === null) return undefined
    const report = (): void => {
      const rect = node.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      boundsRef.current?.({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      })
    }
    report()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(report)
    observer?.observe(node)
    window.addEventListener('resize', report)
    window.addEventListener('scroll', report, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', report)
      window.removeEventListener('scroll', report, true)
    }
  }, [signIn.active, signIn.reparentedToDock])

  if (!signIn.active) return null

  const kindKey = signInKindKey(signIn.kind)

  return (
    <div className={css.signInShell} data-signin-handoff="">
      <div className={css.signInBanner} role="status" aria-live="polite" data-signin-banner="">
        <div className={css.signInHead}>
          <span className={css.signInIcon} aria-hidden="true">
            <Lock size={14} />
          </span>
          <div className={css.signInCopy}>
            <div className={css.signInTitleRow}>
              <span className={css.signInTitle}>{t('signIn.bannerTitle')}</span>
              {kindKey !== undefined && (
                <span className={css.signInKindBadge}>{t(kindKey)}</span>
              )}
              {signIn.startedAt !== undefined && (
                <span className={css.signInElapsed}>{t('signIn.elapsed', { seconds: elapsedSec })}</span>
              )}
            </div>
            <p className={css.signInBody}>
              {signIn.siteOrigin !== undefined && signIn.siteOrigin !== ''
                ? t('signIn.bannerSite', { site: signIn.siteOrigin })
                : t('signIn.bannerDefault')}
            </p>
          </div>
        </div>
        <Button
          size="sm"
          disabled={busy}
          data-signin-handback=""
          onClick={() => { void onHandBack() }}
        >
          {t(busy ? 'signIn.handingBack' : 'signIn.handBack')}
        </Button>
      </div>
      <div
        ref={hostRectRef}
        className={css.signInReparentSlot}
        data-signin-reparent-rect=""
      >
        <span className={css.signInReparentNote}>{t('signIn.reparentedNote')}</span>
      </div>
    </div>
  )
}
