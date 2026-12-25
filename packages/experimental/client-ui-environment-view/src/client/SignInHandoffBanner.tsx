/**
 * Sign-in handoff: the card above the composer, and the tab region the reparented Electron `WebContentsView` covers.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/SignInHandoffBanner
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { KeyRound } from 'lucide-react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { DeskSignInState, DockBoundsRect } from '../types.ts'
import type { NS } from './locales.ts'
import type { EnvironmentViewState } from './model.ts'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'
import css from './environment-view.module.css'

/** Values injected per Session into {@link SignInHandoffBanner}. */
export interface SignInHandoffBannerInjected {
  /** Show the Environment tab, where the person types the credentials. */
  readonly onOpenTab: () => void
  /** Detach the sign-in view and resume the agent. */
  readonly onHandBack: () => Promise<void>
  /** Cancel the running turn. */
  readonly onStopTask: () => void
  readonly hooks: {
    readonly view: HostObservable<EnvironmentViewState>
    /** Whether the Session log records a sign-in handoff that has not returned. */
    readonly loggedSignIn: HostObservable<boolean>
  }
}

/** Props of {@link SignInHandoffBanner} in `conversation.input.dock`. */
export type SignInHandoffBannerProps = PropsLocale<typeof NS> & InjectFace<SignInHandoffBannerInjected>

/**
 * Ask the person to sign in while the agent waits.
 * @param props - Session log flag, Session view, sign-in commands and translator.
 * @returns the decision card while a sign-in handoff is active, else `null`.
 */
export function SignInHandoffBanner({
  useView, useLoggedSignIn, onOpenTab, onHandBack, onStopTask, t,
}: SignInHandoffBannerProps): ReactNode {
  const logged = useLoggedSignIn(value => value)
  const signIn = useView(state => state.signIn)
  const busy = useView(state => state.deskBusy)
  const tab = useView(state => state.browserMeta?.agentTab)
  // A connected view that reports the tab released outranks a log whose return was never written, as after a restart.
  const released = tab !== undefined && !tab.active && signIn?.active !== true
  if (signIn?.active !== true && (!logged || released)) return null
  const site = signIn === undefined ? undefined : signInSite(signIn)
  return (
    <div className={css.signInCard} data-signin-banner="">
      <kit.DecisionPanel
        icon={KeyRound}
        kindLabel={t('signIn.bannerTitle')}
        reason={site === undefined ? t('signIn.bannerDefault') : t('signIn.bannerSite', { site })}
        options={[
          { id: 'open', label: t('signIn.openTab'), recommended: true },
          { id: 'handback', label: t(busy ? 'signIn.handingBack' : 'signIn.handBack') },
          { id: 'stop', label: t('signIn.stopTask'), decline: true },
        ]}
        onChoose={(option) => {
          if (option.id === 'open') onOpenTab()
          else if (option.id === 'stop') onStopTask()
          else if (!busy) void onHandBack()
        }}
      />
    </div>
  )
}

/**
 * Name the site a sign-in handoff waits on.
 * @param signIn - active handoff state.
 * @returns the host name of the recorded origin, or `undefined` when none is recorded.
 */
export function signInSite(signIn: DeskSignInState): string | undefined {
  const origin = signIn.siteOrigin
  if (origin === undefined || origin === '') return undefined
  return URL.canParse(origin) ? new URL(origin).host : origin
}

/** Props of {@link SignInViewportSlot}. */
export interface SignInViewportSlotProps {
  /** Active sign-in handoff state. */
  readonly signIn: DeskSignInState
  /** Optional callback forwarding live dock rect bounds whenever the reparented viewport resizes. */
  readonly onDockBoundsChange?: ((bounds: DockBoundsRect) => void) | undefined
  /** Localized translator bound to the `environmentView` namespace. */
  readonly t: EnvironmentTranslate
}

/**
 * Reserve the tab region of the reparented sign-in view and report its bounds.
 * @param props - Active sign-in state, bounds reporter, and translator.
 * @returns the placeholder while `signIn.active === true`, else `null`.
 */
export function SignInViewportSlot({ signIn, onDockBoundsChange, t }: SignInViewportSlotProps): ReactNode {
  const hostRectRef = useRef<HTMLDivElement>(null)
  const boundsRef = useRef(onDockBoundsChange)
  boundsRef.current = onDockBoundsChange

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

  return (
    <div className={css.signInShell} data-signin-handoff="">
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
