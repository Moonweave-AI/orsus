/**
 * The bar above something the reader may only read, with the request that asks for edit access. Docs, Files, and
 * Sessions show the same bar; each supplies its own words and the Host call.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ShieldAlert } from 'lucide-react'
import { Button } from './Button.tsx'
import css from './ViewOnlyBar.module.css'

/** The request a view-only bar offers. */
export interface ViewOnlyRequest {
  /** Words of the button before a request was made. */
  readonly label: string
  /** Words of the disabled button while a request waits. */
  readonly pendingLabel: string
  /** Sentence added after a request that did not reach the Host. */
  readonly failedText: string
  /** Whether the Host holds a waiting request; undefined while unknown. */
  readonly pending?: boolean | undefined
  /** Ask once. Resolves false, or rejects, when nothing was filed. */
  readonly send: () => Promise<boolean>
}

/** Props of {@link ViewOnlyBar}. */
export interface ViewOnlyBarProps {
  /** Sentence saying what the reader cannot do. */
  readonly message: string
  /** Absent when no request can be made here. */
  readonly request?: ViewOnlyRequest | undefined
}

/**
 * The button that asks for edit access. A waiting request cannot be sent again.
 * @param props - the request, and a listener told after each attempt whether it was filed.
 * @returns the button.
 */
export function ViewOnlyRequestButton({ request, onSettled }: {
  readonly request: ViewOnlyRequest
  readonly onSettled: (filed: boolean) => void
}): ReactNode {
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle')
  const { pending } = request
  const wasPending = useRef(false)
  useEffect(() => {
    // The Host closed the request this button was waiting on, so it can be made again.
    if (wasPending.current && pending === false) setState('idle')
    wasPending.current = pending === true
  }, [pending])
  const waiting = pending === true || state === 'sent'
  const send = async (): Promise<void> => {
    setState('busy')
    const filed = await request.send().catch(() => false)
    setState(filed ? 'sent' : 'idle')
    onSettled(filed)
  }
  return (
    <Button variant="secondary" size="xs" disabled={state === 'busy' || waiting} onClick={() => { void send() }}>
      {waiting ? request.pendingLabel : request.label}
    </Button>
  )
}

/**
 * Say the content is view-only and let the reader ask to edit it.
 * @param props - the sentence and the optional request.
 * @returns the bar.
 */
export function ViewOnlyBar({ message, request }: ViewOnlyBarProps): ReactNode {
  const [failed, setFailed] = useState(false)
  return (
    <div className={css.bar} role="status">
      <ShieldAlert size={14} strokeWidth={1.5} aria-hidden />
      <span className={css.message}>{message}{failed && request !== undefined ? ` ${request.failedText}` : ''}</span>
      {request === undefined ? null : <ViewOnlyRequestButton request={request} onSettled={(filed) => { setFailed(!filed) }} />}
    </div>
  )
}
