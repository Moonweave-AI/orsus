/** The trigger-anchored popover and fallback data the Activity and agent presence triggers share. */
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { ProactiveSnapshot } from './types.ts'

/** Position of a popover below its trigger. */
export interface PopoverAnchor {
  readonly top: number
  readonly right: number
  readonly maxHeight: number
}

/** Shown while the snapshot is not ready. */
export const FALLBACK_SNAPSHOT: ProactiveSnapshot = {
  now: 0,
  phase: 'idle',
  paused: false,
  presence: {
    state: 'unknown',
    idleSeconds: 0,
    windowVisible: true,
    windowFocused: true,
    typing: false,
    withinActiveHours: true,
    environmentBusy: false,
    busyReasons: [],
    canInterrupt: true,
    gateReason: 'ready',
    idleOnly: false,
  },
  silentTickCount: 0,
  foldedTicks: [],
  digests: [],
  thoughts: [],
  dreamStatus: { dreaming: false, totalCycles: 0, unconsumedNotes: 0 },
  dreamNotes: [],
  asyncTasks: [],
  environments: [],
  circuitBreakers: [],
  agents: [],
  devices: [],
  deliverables: [],
}

function measure(trigger: HTMLElement | null, minHeight: number): PopoverAnchor {
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  if (trigger === null) return { top: 48, right: 12, maxHeight: Math.max(minHeight + 20, viewportHeight - 64) }
  const rect = trigger.getBoundingClientRect()
  const top = Math.min(Math.max(12, Math.round(rect.bottom + 8)), Math.max(12, viewportHeight - 180))
  const right = Math.max(12, Math.round(viewportWidth - rect.right))
  return { top, right, maxHeight: Math.max(minHeight, viewportHeight - top - 16) }
}

/**
 * Open state of a popover below a trigger button: it follows window resizes, and Escape or a press outside closes it.
 * @param minHeight - smallest height the popover keeps below its trigger.
 * @returns the state, its anchor, and the refs for the trigger and the popover host.
 */
export function useTriggerPopover(minHeight: number): {
  readonly open: boolean
  readonly setOpen: Dispatch<SetStateAction<boolean>>
  readonly anchor: PopoverAnchor
  readonly triggerRef: RefObject<HTMLButtonElement>
  readonly popoverHostRef: RefObject<HTMLDivElement>
} {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverHostRef = useRef<HTMLDivElement | null>(null)
  const [anchor, setAnchor] = useState<PopoverAnchor>(() => measure(null, minHeight))

  useLayoutEffect(() => {
    if (!open) return undefined
    const update = (): void => { setAnchor(measure(triggerRef.current, minHeight)) }
    update()
    window.addEventListener('resize', update)
    return () => { window.removeEventListener('resize', update) }
  }, [open, minHeight])

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !isComposingKey(event)) {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) === true) return
      if (popoverHostRef.current?.contains(target) === true) return
      setOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  return { open, setOpen, anchor, triggerRef, popoverHostRef }
}

/**
 * Wrap an optional navigation callback so that using it also closes the popover.
 * @param close - closes the popover.
 * @param callback - navigation to run, absent when the composition offers none.
 * @returns the wrapped callback, or undefined without one.
 */
export function closing<T>(close: () => void, callback: ((target: T) => void) | undefined): ((target: T) => void) | undefined {
  return callback === undefined ? undefined : (target) => {
    close()
    callback(target)
  }
}
