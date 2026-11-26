/** Admission of one trailing-edge sheet into the frame's single right-panel slot. */
import { useLayoutEffect, useRef, useState } from 'react'
import type { RightPanelHost } from './RightPanelContext.ts'

/**
 * Hold the right panel while a sheet is open. A free slot is taken before paint.
 * An occupied slot is claimed in a microtask, where the holder can dismiss
 * synchronously; a refusal runs `abort` and the sheet stays unrendered.
 * @param host - frame coordinator, or undefined when this sheet does not take part.
 * @param open - whether the owner wants the sheet shown.
 * @param requestClose - dismisses this sheet and reports whether it closed.
 * @param abort - the owner's close command, run when the holder refuses.
 * @returns whether the sheet may render.
 */
export function useRightPanelClaim(
  host: RightPanelHost | undefined, open: boolean, requestClose: () => boolean, abort: () => void,
): boolean {
  const [admitted, setAdmitted] = useState(false)
  const commands = useRef({ requestClose, abort })
  commands.current = { requestClose, abort }
  useLayoutEffect(() => {
    if (!open || host === undefined) return
    let live = true
    let release: (() => void) | undefined
    const claim = (): void => {
      release = host.claim(() => commands.current.requestClose())
      if (release === undefined) commands.current.abort()
      else setAdmitted(true)
    }
    if (host.occupied()) queueMicrotask(() => { if (live) claim() })
    else claim()
    return () => {
      live = false
      release?.()
      setAdmitted(false)
    }
  }, [host, open])
  return open && (host === undefined || admitted)
}
