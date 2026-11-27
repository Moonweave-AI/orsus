/** Render the Inbox page and side peek with their pending-decision owner and shell overlay, as the registration does. */
import { createElement, Fragment, useState, type ReactNode } from 'react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { DecisionToasts } from '../src/inbox/DecisionToasts.tsx'
import { Inbox, type InboxProps } from '../src/inbox/Inbox.tsx'
import { InboxPeek, type InboxPeekProps } from '../src/inbox/InboxPeek.tsx'
import { en } from '../src/inbox/locales.ts'
import { createPendingDecisions, type InboxDecisions, type PendingDecisionsOptions } from '../src/inbox/pending-decisions.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxViewer } from '../src/inbox/types.ts'

export const VIEWER: InboxViewer = { spaceId: 'space-1', principalId: 'member-me' }

const owners: (InboxDecisions & { dispose(): void })[] = []

/** Dispose every owner a test created. Call after unmounting. */
export function disposeInboxOwners(): void {
  for (const owner of owners.splice(0)) owner.dispose()
}

/**
 * Controllable member access. `set` replaces the signed-in identity and its access signal; `refresh` replaces only the
 * access signal, as a permission refresh does.
 */
export function memberAccess(initial: AbortSignal | undefined = new AbortController().signal) {
  let snapshot: { signal: AbortSignal | undefined } = { signal: initial }
  let identity: AbortSignal | undefined = initial
  const listeners = new Set<() => void>()
  const publish = (signal: AbortSignal | undefined): void => {
    snapshot = { signal }
    for (const listener of [...listeners]) listener()
  }
  return {
    listeners,
    getSnapshot: () => snapshot,
    getIdentity: () => identity,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (signal: AbortSignal | undefined) => {
      identity = signal
      publish(signal)
    },
    refresh: publish,
  }
}

export function inboxOwner(port: InboxPort, patch: Partial<PendingDecisionsOptions> = {}) {
  const owner = createPendingDecisions({
    send: (request, signal) => port.decide(request, signal),
    memberAccess: memberAccess(),
    onSettled: () => {},
    page: window,
    ...patch,
  })
  owners.push(owner)
  return owner
}

type Owned<Props> = Omit<Props, 'decisions'> & { readonly decisions?: InboxDecisions | undefined }

function useOwner(port: InboxPort, given: InboxDecisions | undefined): InboxDecisions {
  const [owner] = useState(() => given ?? inboxOwner(port))
  return owner
}

function overlay(decisions: InboxDecisions, t: InboxProps['t']): ReactNode {
  return createElement(DecisionToasts, { decisions, memberAccess: shared, t: t ?? makeTranslate(en) })
}

const shared = memberAccess()

export function InboxUnderTest({ decisions: given, ...props }: Owned<InboxProps>): ReactNode {
  const decisions = useOwner(props.port, given)
  return createElement(Fragment, null, createElement(Inbox, { ...props, decisions }), overlay(decisions, props.t))
}

export function InboxPeekUnderTest({ decisions: given, ...props }: Owned<InboxPeekProps>): ReactNode {
  const decisions = useOwner(props.port, given)
  return createElement(Fragment, null, createElement(InboxPeek, { ...props, decisions }), overlay(decisions, props.t))
}
