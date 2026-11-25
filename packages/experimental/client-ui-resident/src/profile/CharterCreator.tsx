/** Resident charter editor embedded in the native Conversation opened for that resident. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { ResidentCharterOwnerProps } from '../client/slots.ts'
import type { ResidentProfilePort } from '../client/port.ts'
import type { LoadCapabilityOptions } from '../client/capability-options.ts'
import { CharterDraft } from './CharterDraft.tsx'
import { Failure } from './Failure.tsx'
import { failureMessage, type FailureMessage, type ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: FailureMessage }
  | { readonly status: 'ready'; readonly profile: ResidentProfileView }

/**
 * Read and update the same charter proposal shown in the resident profile.
 * @param props - resident and Space lease supplied by the Session opener, plus the authorized Resident Remote port.
 * @returns a draft editor or a reread of the pending proposal and its approval.
 */
export function CharterCreator(props: ResidentCharterOwnerProps & {
  readonly port: ResidentProfilePort
  readonly t: ProfileTranslate
  readonly loadCapabilities?: LoadCapabilityOptions | undefined
}): ReactNode {
  return <Creator key={props.residentId} {...props} />
}

function Creator({ residentId, accessSignal, port, t, loadCapabilities }: Parameters<typeof CharterCreator>[0]): ReactNode {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const reload = (): void => {
    setLoad({ status: 'loading' })
    setAttempt(value => value + 1)
  }
  useEffect(() => {
    const cleanup = new AbortController()
    const signal = AbortSignal.any([accessSignal, cleanup.signal])
    if (signal.aborted) return
    void port.getProfile({ residentId }, signal).then((result) => {
      if (!signal.aborted) setLoad(result.ok
        ? { status: 'ready', profile: result.value }
        : { status: 'failed', message: failureMessage(result.error) })
    }, () => {
      if (!signal.aborted) setLoad({ status: 'failed', message: { key: 'error.transport' } })
    })
    return () => { cleanup.abort() }
  }, [accessSignal, attempt, port, residentId])
  if (accessSignal.aborted) return null
  if (load.status === 'loading') return <p className={css.creatorReview} role="status">{t('profile.loading')}</p>
  if (load.status === 'failed') return <div className={css.creatorReview}>
    <Failure t={t} message={load.message} />
    <Button size="sm" variant="outline" onClick={reload}>{t('profile.retry')}</Button>
  </div>
  return <CharterDraft profile={load.profile} port={port} t={t} presentation="conversation" accessSignal={accessSignal}
    loadCapabilities={loadCapabilities} onStaged={reload} onApplied={reload} />
}
