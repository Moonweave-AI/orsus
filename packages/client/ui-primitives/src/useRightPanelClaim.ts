/** Admission of one trailing-edge sheet into the frame's single right-panel slot. */
import { useLayoutEffect, useRef, useState } from 'react'
import type { RightPanelHost } from './RightPanelContext.ts'

/**
 * Hold the right panel while a sheet is open. A free slot renders the sheet in the
 * opening commit, so effects keyed on `open` find its content, and is claimed
 * before paint. An occupied slot is claimed in a microtask, where the holder can
 * dismiss synchronously; the sheet renders after that, and a refusal runs `abort`
 * and leaves it unrendered.
 * @param host - frame coordinator, or undefined when this sheet does not take part.
 * @param open - whether the owner wants the sheet shown.
 * @param requestClose - dismisses this sheet and reports whether it closed.
 * @param abort - the owner's close command, run when the holder refuses.
 * @returns whether the sheet may render.
 */
export function useRightPanelClaim(
  host: RightPanelHost | undefined, open: boolean, requestClose: () => boolean, abort: () => void,
): boolean {
  // `idle` has made no claim; `waiting` covers both a queued and a refused one.
  const [claimState, setClaimState] = useState<'idle' | 'waiting' | 'held'>('idle')
  const commands = useRef({ requestClose, abort })
  commands.current = { requestClose, abort }
  useLayoutEffect(() => {
    if (!open || host === undefined) return
    let live = true
    let release: (() => void) | undefined
    const claim = (): void => {
      release = host.claim(() => commands.current.requestClose())
      if (release === undefined) {
        setClaimState('waiting')
        commands.current.abort()
      } else setClaimState('held')
    }
    if (host.occupied()) {
      setClaimState('waiting')
      queueMicrotask(() => { if (live) claim() })
    } else claim()
    return () => {
      live = false
      release?.()
      setClaimState('idle')
    }
  }, [host, open])
  return open && (host === undefined || claimState === 'held' || (claimState === 'idle' && !host.occupied()))
}
