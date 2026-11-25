/** Sidebar count for the active member's Workforce decisions. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { WorkforcePort } from './port.ts'

interface WorkforceAttentionProps {
  readonly port: WorkforcePort
  readonly access: Context['uiSpaceMemberAccess']
  readonly subscribe: (listener: () => void) => () => void
  readonly getRevision: () => number
}

/**
 * Show a count only after both lists were read under the current member lease.
 * @param props - verified access, authorized Remote port, and local mutation notifications.
 * @returns the positive number of decisions addressed to the member, or no badge.
 */
export function WorkforceAttention({ port, access, subscribe, getRevision }: WorkforceAttentionProps): ReactNode {
  const member = useSyncExternalStore(access.subscribe, access.getSnapshot)
  const revision = useSyncExternalStore(subscribe, getRevision)
  const [result, setResult] = useState<{ readonly memberRevision: number; readonly revision: number; readonly count: number }>()
  useEffect(() => {
    if (member.signal === undefined || member.signal.aborted) return
    const controller = new AbortController()
    const signal = AbortSignal.any([member.signal, controller.signal])
    void Promise.all([port.listRequisitions({ state: 'requisition' }, signal), port.listResidents(signal)])
      .then(([requests, residents]) => {
        if (signal.aborted || !requests.ok || !residents.ok) return
        const count = requests.value.filter(row => row.canDecide).length
          + residents.value.filter(row => row.offboarding?.canDecide === true).length
        setResult({ memberRevision: member.revision, revision, count })
      }, (_error: unknown) => {
        // A failed read leaves the count unavailable for this request.
      })
    return () => { controller.abort() }
  }, [member.revision, member.signal, port, revision])
  if (member.signal?.aborted !== false || result?.memberRevision !== member.revision
    || result.revision !== revision || result.count === 0) return null
  return <span>{result.count}</span>
}
