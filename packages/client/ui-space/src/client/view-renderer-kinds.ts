/** Active saved-view renderer kinds from the client slot registry. */

import type { HostObservable, PropsHooks, SlotCore } from '@moonweaveai/cantilune-client-ui-slots'

/** Hook injected into the Space page for its saved-view routing. */
export type ViewRendererKindsInjected = PropsHooks<{ viewRendererKinds: HostObservable<readonly string[]> }>

const SLOT = 'space.view'

/**
 * Publish registered view kinds to the database page, including changes while it is open.
 * @param slots - the client slot registry.
 * @returns an observable with a stable snapshot between slot mutations.
 */
export function viewRendererKindsSource(
  slots: Pick<SlotCore, 'entriesOfSlot' | 'getVersion' | 'subscribe'>,
): HostObservable<readonly string[]> {
  let version = -1
  let kinds: readonly string[] = []
  return {
    getSnapshot: () => {
      const current = slots.getVersion(SLOT)
      if (current !== version) {
        version = current
        kinds = slots.entriesOfSlot(SLOT)
          .map(({ options }) => options.key)
          .filter(key => key !== undefined)
      }
      return kinds
    },
    subscribe: listener => slots.subscribe(SLOT, listener),
  }
}
