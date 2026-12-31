/** Member sign-in that opens by itself when a window starts without a Space member. */
import type { LocalOwnerSwitch } from './member-access.ts'
import type { SpaceScreen } from './store-types.ts'

/** A Host that provisions its owner answers "no owner" for a moment, so a local window waits before it asks. */
const LOCAL_SETTLE_MS = 1500

/** Opens and closes the member sign-in dialog; no page of Orsus offers a sign-in of its own. */
export interface MemberStart {
  /** Ask once more for the current Space if this window still has no member. */
  again(): void
  /** Stop following the screen. */
  dispose(): void
}

/**
 * Ask for a member once per Space while the Host binds none to this window: a browser on another computer, or a local
 * window whose owner the Host cannot tell apart from other members. The dialog closes when the Space opens.
 * @param store - screen of the selected Space.
 * @param localOwner - Host binding of a local window.
 * @param show - opens or closes the sign-in dialog.
 * @returns the controls of the watch.
 */
export function watchMemberStart(
  store: { getSnapshot(): SpaceScreen; subscribe(listener: () => void): () => void },
  localOwner: Pick<LocalOwnerSwitch, 'isAttached' | 'isUnbound' | 'isPending'>,
  show: (open: boolean) => void,
): MemberStart {
  let asked: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = (): void => {
    clearTimeout(timer)
    timer = undefined
  }
  const localNeed = ({ snapshot, actorId }: SpaceScreen): boolean => snapshot !== null && actorId === null
    && localOwner.isAttached() && localOwner.isUnbound?.() === true
    && snapshot.credentials.some(item => snapshot.members.some(member =>
      member.principalId === item.principalId && member.status === 'active'))
  const ask = (spaceId: string | null): void => {
    cancel()
    asked = spaceId
    show(true)
  }
  const follow = (): void => {
    const screen = store.getSnapshot()
    if (screen.signInNeeded === true) {
      if (screen.spaceId !== asked) ask(screen.spaceId)
      return
    }
    // A lookup without an answer yet neither opens nor closes the dialog.
    if (screen.snapshot === null || (screen.actorId === null && localOwner.isPending?.() === true)) return
    if (localNeed(screen)) {
      if (screen.spaceId === asked || timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        const settled = store.getSnapshot()
        if (localOwner.isPending?.() !== true && localNeed(settled) && settled.spaceId !== asked) ask(settled.spaceId)
      }, LOCAL_SETTLE_MS)
      return
    }
    cancel()
    if (asked === null) return
    asked = null
    show(false)
  }
  const stop = store.subscribe(follow)
  follow()
  return {
    again: () => {
      asked = null
      follow()
    },
    dispose: () => {
      stop()
      cancel()
    },
  }
}
