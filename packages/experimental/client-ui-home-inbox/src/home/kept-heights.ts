/**
 * Section heights kept from the last visit, so Home opens at its final layout while the content is loading.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/kept-heights
 */

import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { z } from 'zod'

const STORAGE_KEY = 'orsus.home.heights'

const keptSchema = z.object({
  width: z.number(),
  heights: z.record(z.string(), z.number().nonnegative()),
})

type Kept = z.infer<typeof keptSchema>

function readKept(): Kept | undefined {
  try {
    return keptSchema.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')).data
  } catch (error) {
    // Blocked storage or damaged JSON only costs the reserved space.
    void error
    return undefined
  }
}

/** Kept heights and the element whose sections are measured. */
export interface KeptHeights {
  /** Attach to the element that holds the section slots. */
  readonly ref: RefObject<HTMLDivElement>
  /** Height to reserve for one slot while loading; undefined when nothing suitable is known. */
  readonly heightOf: (slot: string) => number | undefined
}

/**
 * Remember how high each Home section was and reserve that height during the next load.
 * Heights of another window width are ignored, because the sections wrap differently there.
 * @param loading - whether the sections still show placeholders.
 * @returns the container ref and the height to reserve per slot.
 */
export function useKeptHeights(loading: boolean): KeptHeights {
  const ref = useRef<HTMLDivElement>(null)
  const [kept] = useState(readKept)
  const [width, setWidth] = useState<number>()
  useLayoutEffect(() => {
    const box = ref.current
    if (box === null) return
    if (loading) {
      setWidth(box.clientWidth)
      return
    }
    // The size observer also reports content that settles after the first paint.
    const observer = new ResizeObserver(() => {
      const heights: Record<string, number> = {}
      for (const slot of box.querySelectorAll<HTMLElement>('[data-home-slot]')) {
        heights[slot.dataset['homeSlot'] ?? ''] = Math.round(slot.getBoundingClientRect().height)
      }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ width: box.clientWidth, heights } satisfies Kept))
      } catch (error) {
        // Blocked or full storage only costs the reserved space.
        void error
      }
    })
    observer.observe(box)
    return () => { observer.disconnect() }
  }, [loading])
  return {
    ref,
    heightOf: slot => loading && kept !== undefined && width === kept.width ? kept.heights[slot] : undefined,
  }
}
