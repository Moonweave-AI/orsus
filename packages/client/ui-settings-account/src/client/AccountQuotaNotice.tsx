/** Account-owned take-over of the frame-wide quota notice. */
import { useEffect, useRef } from 'react'
import { Toast, IconWarningOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { InjectFace, HostObservable, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { QuotaNoticeOwnerProps } from '@moonweaveai/cantilune-client-ui-chat/client'
import type { AccountSnapshot } from './AccountSection.tsx'
import type { PlatformPageClaim, PlatformPages } from './platform-pages.ts'

/** Injected share of the account route's frame-wide quota notice entry. */
export interface AccountQuotaNoticeInjected {
  /** Desktop-only page host. The notice no longer opens a Platform document. */
  openPlatformPage?: PlatformPages['open']
  hooks: {
    account: HostObservable<AccountSnapshot>
    /** Retained so the settings shell can still publish the shared page claim. */
    platformPage: HostObservable<PlatformPageClaim | null>
  }
}

type AccountQuotaNoticeProps = PropsRuntime<'shell.quota-notice'>
  & { matched: QuotaNoticeOwnerProps }
  & PropsLocale<'settings.account'>
  & InjectFace<AccountQuotaNoticeInjected>

/**
 * @param props - the claimed notice and account state.
 * @returns a toast. Signing out dismisses it. The notice does not open a billing page.
 */
export function AccountQuotaNotice({ matched, useAccount }: AccountQuotaNoticeProps) {
  const { dismiss, message } = matched
  const signedIn = useAccount(snapshot => snapshot.view?.status === 'credential-stored')
  const previousSignedIn = useRef(signedIn)
  useEffect(() => {
    if (previousSignedIn.current && !signedIn) dismiss()
    previousSignedIn.current = signedIn
  }, [dismiss, signedIn])
  return <Toast text={message} icon={<IconWarningOutlineRegular size={18} />} onDone={dismiss} />
}
